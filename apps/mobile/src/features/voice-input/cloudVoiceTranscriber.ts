import * as Schema from "effect/Schema";
import { azureQuotaRefill } from "@t3tools/shared/azureSpeech";
import {
  latestMaiTranscribeVersion,
  OPENROUTER_TRANSCRIPTION_CATALOG_URL,
  speechRecognitionWords,
} from "@t3tools/shared/speech";
import type { UploadOptions, UploadResult } from "expo-file-system";

import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type PreparedVoiceTranscription,
  type VoiceInputLogFields,
  type VoiceTranscriber,
  type VoiceTranscriptionOptions,
} from "@t3tools/client-runtime/voice-input";

import {
  VOICE_TRANSCRIPTION_SOURCE_LABELS,
  type CloudTranscriptionSource,
} from "../../lib/voiceTranscriptionSources";
import type { SpeechVocabulary } from "./voiceInputSession";

/** The native file, upload, and log calls, passed in so tests run without native modules. */
export interface CloudTranscriptionIO {
  readonly withUploadRecording: <T>(uri: string, upload: (uri: string) => Promise<T>) => Promise<T>;
  readonly uploadMultipart: (
    uri: string,
    url: string,
    options: UploadOptions,
  ) => Promise<UploadResult>;
  readonly fetchJson: (url: string) => Promise<unknown>;
  readonly log: (event: string, fields?: VoiceInputLogFields) => void;
}

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

const decodeModelList = Schema.decodeUnknownSync(
  Schema.Struct({ data: Schema.Array(Schema.Struct({ id: Schema.String })) }),
);
const MODEL_TTL_MS = 60 * 60 * 1000;
let latestMaiModel: { readonly name: string; readonly expires: number } | undefined;

/** Azure has no "latest" name or keyless model list, but OpenRouter lists the models it serves. */
async function resolveLatestMaiModel(io: CloudTranscriptionIO): Promise<string> {
  if (latestMaiModel && latestMaiModel.expires > Date.now()) return latestMaiModel.name;
  try {
    const { data } = decodeModelList(await io.fetchJson(OPENROUTER_TRANSCRIPTION_CATALOG_URL));
    const version = latestMaiTranscribeVersion(data.map(({ id }) => id));
    if (version === undefined) throw new Error("No MAI-Transcribe model is listed.");
    latestMaiModel = { name: `MAI-Transcribe-${version}`, expires: Date.now() + MODEL_TTL_MS };
    return latestMaiModel.name;
  } catch (cause) {
    // An outage of the list must not stop dictation that already knows a model.
    if (latestMaiModel) return latestMaiModel.name;
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: `The latest MAI-Transcribe model could not be looked up: ${String(cause)}`,
    });
  }
}

const PROVIDERS = {
  openai: {
    url: "https://api.openai.com/v1/audio/transcriptions",
    fieldName: "file",
    headers: (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` }),
    resolveModel: async () => "gpt-transcribe",
    parameters: (model: string, locale: string, phrases: readonly string[]) => ({
      model,
      language: locale.split(/[-_]/)[0] ?? locale,
      response_format: "json",
      // Expo's upload takes one value per field name, so the terms can't repeat `keywords[]`.
      ...(phrases.length > 0 ? { prompt: `Terms that may come up: ${phrases.join(", ")}.` } : {}),
    }),
    readText: (body: Record<string, unknown>) => body.text,
  },
  // MAI-Transcribe detects the language itself. West US 2 serves MAI-Transcribe and the MAI
  // voices, so one key covers both.
  azure: {
    url: "https://westus2.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15",
    fieldName: "audio",
    headers: (apiKey: string) => ({ "Ocp-Apim-Subscription-Key": apiKey }),
    resolveModel: resolveLatestMaiModel,
    parameters: (model: string, _locale: string, phrases: readonly string[]) => ({
      definition: JSON.stringify({
        enhancedMode: {
          enabled: true,
          model,
          // Drops fillers and false starts, as dictation wants.
          modelOptions: { transcribeStyle: "clean" },
        },
        profanityFilterMode: "None",
        ...(phrases.length > 0 ? { phraseList: { phrases } } : {}),
      }),
    }),
    readText: (body: Record<string, unknown>) => {
      const phrases = body.combinedPhrases;
      return Array.isArray(phrases) ? (phrases[0]?.text ?? "") : undefined;
    },
  },
} satisfies Record<CloudTranscriptionSource, unknown>;

/**
 * Keys whose quota ran out, mapped to when it refills; skipped until then. Azure's free
 * tier answers 403 once its monthly quota is spent and 429 while over its rate limit.
 */
const spentKeys = new Map<string, number>();

// The upload is abandoned when it stops progressing, or when the provider sits on a finished upload.
const UPLOAD_STALL_TIMEOUT_MS = 60 * 1000;
const RESPONSE_TIMEOUT_MS = 3 * 60 * 1000;

export function createCloudVoiceTranscriber(
  source: CloudTranscriptionSource,
  apiKeys: readonly string[],
  vocabulary: SpeechVocabulary | undefined,
  io: CloudTranscriptionIO,
): VoiceTranscriber {
  const phrases = vocabulary ? speechRecognitionWords(vocabulary) : [];
  return {
    prepare: async ({ signal }: VoiceTranscriptionOptions): Promise<PreparedVoiceTranscription> => {
      throwIfVoiceTranscriptionAborted(signal);
      const { resolveModel } = PROVIDERS[source];
      // Looked up while recording, so it adds no wait; a failure is retried before the upload.
      const model = resolveModel(io);
      void model.catch(() => {});
      const locale = Intl.DateTimeFormat().resolvedOptions().locale;
      return {
        locale,
        transcribe: async (uri, options) => {
          throwIfVoiceTranscriptionAborted(options.signal);
          return io.withUploadRecording(uri, async (ogg) =>
            transcribe(
              io,
              source,
              ogg,
              await model.catch(() => resolveModel(io)),
              locale,
              phrases,
              apiKeys,
              options,
            ),
          );
        },
      };
    },
  };
}

async function transcribe(
  io: CloudTranscriptionIO,
  source: CloudTranscriptionSource,
  uri: string,
  model: string,
  locale: string,
  phrases: readonly string[],
  apiKeys: readonly string[],
  { signal }: VoiceTranscriptionOptions,
): Promise<string> {
  const provider = PROVIDERS[source];
  const label = VOICE_TRANSCRIPTION_SOURCE_LABELS[source];
  const now = new Date();
  const keys = apiKeys.filter(
    (key, index) => index === apiKeys.length - 1 || (spentKeys.get(key) ?? 0) <= now.getTime(),
  );
  let response: UploadResult | undefined;
  for (const [position, apiKey] of keys.entries()) {
    throwIfVoiceTranscriptionAborted(signal);
    const options = {
      httpMethod: "POST",
      fieldName: provider.fieldName,
      // OpenAI documents Ogg Opus; MAI-Transcribe reads it too.
      mimeType: "audio/ogg",
      headers: provider.headers(apiKey),
      parameters: provider.parameters(model, locale, phrases),
    } as const;
    // A reused connection the provider already closed fails at once, and iOS never retries a POST.
    const result =
      (await sendRecording(io, uri, provider.url, options, label, signal)) ??
      (await sendRecording(io, uri, provider.url, options, label, signal));
    if (result === null) {
      throw new VoiceTranscriptionError({
        code: "transcription-failed",
        message: `The recording could not be uploaded to ${label}.`,
      });
    }
    response = result;
    throwIfVoiceTranscriptionAborted(signal);
    if (![403, 429].includes(response.status) || position === keys.length - 1) break;
    if (response.status === 403) spentKeys.set(apiKey, azureQuotaRefill(retryAfter(response), now));
  }
  if (response === undefined) throw new Error("Cloud transcription needs at least one API key.");

  const body = readJsonBody(response.body);
  if (response.status < 200 || response.status >= 300) {
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: `${label} transcription failed (${response.status}): ${readErrorMessage(body) ?? response.body}`,
    });
  }
  const text = provider.readText(body);
  if (typeof text !== "string") {
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: `${label} returned a transcription response without any text.`,
    });
  }
  return text;
}

/** Null when the upload failed without being abandoned, as on a dropped connection. */
async function sendRecording(
  io: CloudTranscriptionIO,
  uri: string,
  url: string,
  options: Omit<UploadOptions, "signal" | "onProgress" | "sessionType">,
  label: string,
  signal: AbortSignal,
): Promise<UploadResult | null> {
  const upload = new AbortController();
  const abortUpload = () => upload.abort();
  signal.addEventListener("abort", abortUpload, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const abortAfter = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(abortUpload, ms);
  };
  let sent = false;
  const started = Date.now();
  abortAfter(UPLOAD_STALL_TIMEOUT_MS);
  try {
    const response = await io.uploadMultipart(uri, url, {
      ...options,
      signal: upload.signal,
      // iOS background sessions sometimes never start a transfer and wait silently instead of
      // failing. The controller holds background time, which keeps this upload going after a lock.
      sessionType: "foreground",
      // Native events carry Int64 counts, which expo-modules-jsi delivers as BigInt.
      onProgress: ({ bytesSent, totalBytes }) => {
        if (sent) return;
        sent = Number(bytesSent) >= Number(totalBytes);
        if (sent) io.log("upload-sent", { bytes: Number(totalBytes), ms: Date.now() - started });
        abortAfter(sent ? RESPONSE_TIMEOUT_MS : UPLOAD_STALL_TIMEOUT_MS);
      },
    });
    io.log("upload-response", { status: response.status, ms: Date.now() - started });
    return response;
  } catch (error) {
    throwIfVoiceTranscriptionAborted(signal);
    if (isVoiceTranscriptionError(error)) throw error;
    if (!upload.signal.aborted) {
      io.log("upload-failed", { error: String(error), ms: Date.now() - started });
      return null;
    }
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      message: sent
        ? `${label} did not answer within ${RESPONSE_TIMEOUT_MS / 60_000} minutes of receiving the recording.`
        : `The upload to ${label} stopped making progress.`,
      cause: error,
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", abortUpload);
  }
}

function retryAfter(response: UploadResult): string | undefined {
  return Object.entries(response.headers).find(
    ([name]) => name.toLowerCase() === "retry-after",
  )?.[1];
}

/** Both providers answer with JSON on success and on error; a proxy may not. */
function readJsonBody(body: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(body);
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function readErrorMessage(body: Record<string, unknown>): string | null {
  const error = body.error;
  const message =
    typeof error === "object" && error !== null ? Reflect.get(error, "message") : null;
  return typeof message === "string" ? message : null;
}
