import * as Schema from "effect/Schema";
import { File, UploadType, type UploadResult } from "expo-file-system";

import {
  VoiceTranscriptionError,
  throwIfVoiceTranscriptionAborted,
  type PreparedVoiceTranscription,
  type VoiceTranscriber,
  type VoiceTranscriptionOptions,
} from "@t3tools/client-runtime/voice-input";

import { VOICE_API_PROVIDERS } from "../../lib/speechSettings";
import type { CloudTranscriptionSource } from "../../lib/voiceTranscriptionSources";
import { logVoiceInput } from "./voiceInputLog";
import type { SpeechVocabulary } from "./voiceInputSession";

const isVoiceTranscriptionError = Schema.is(VoiceTranscriptionError);

const RECORDING_MIME_TYPES: Readonly<Record<string, string>> = {
  flac: "audio/flac",
  ogg: "audio/ogg",
};

const PROVIDERS = {
  openai: {
    url: "https://api.openai.com/v1/audio/transcriptions",
    fieldName: "file",
    headers: (apiKey: string) => ({ Authorization: `Bearer ${apiKey}` }),
    parameters: (locale: string) => ({
      model: "gpt-transcribe",
      language: locale.split(/[-_]/)[0] ?? locale,
      response_format: "json",
    }),
    readText: (body: Record<string, unknown>) => body.text,
  },
  // MAI-Transcribe-2 detects the language itself. West US 2 serves MAI-Transcribe and the MAI
  // voices, so one key covers both.
  azure: {
    url: "https://westus2.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15",
    fieldName: "audio",
    headers: (apiKey: string) => ({ "Ocp-Apim-Subscription-Key": apiKey }),
    parameters: (_locale: string, phrases: readonly string[]) => ({
      definition: JSON.stringify({
        enhancedMode: {
          enabled: true,
          model: "MAI-Transcribe-2",
          // Drops fillers and false starts, as dictation wants.
          modelOptions: { transcribeStyle: "clean" },
        },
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

/**
 * Azure's 403 says when the quota refills in `Retry-After` seconds. Without it, wait for the
 * next 2nd at midnight UTC, a day past the month's start in any time zone, so an early retry
 * can't find the quota still spent and skip a whole month.
 */
function quotaRefill(headers: Record<string, string>, now: Date): number {
  const retryAfter = Object.entries(headers).find(([name]) => name.toLowerCase() === "retry-after");
  const seconds = Number(retryAfter?.[1]);
  if (retryAfter && Number.isFinite(seconds)) return now.getTime() + seconds * 1000;
  const thisMonth = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 2);
  return thisMonth > now.getTime()
    ? thisMonth
    : Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2);
}

export function createCloudVoiceTranscriber(
  source: CloudTranscriptionSource,
  apiKeys: readonly string[],
  vocabulary: SpeechVocabulary | undefined,
): VoiceTranscriber {
  // Hints first, so they survive the cap, as the server sends them.
  const phrases = vocabulary
    ? [...vocabulary.speechHints, ...vocabulary.speechCustomWords.map(({ term }) => term)].slice(
        0,
        100,
      )
    : [];
  return {
    prepare: async ({ signal }: VoiceTranscriptionOptions): Promise<PreparedVoiceTranscription> => {
      throwIfVoiceTranscriptionAborted(signal);
      const locale = Intl.DateTimeFormat().resolvedOptions().locale;
      return {
        locale,
        // OpenAI rejects uploads over about 23 minutes or 25 MB.
        recordingLimitSeconds: 20 * 60,
        transcribe: (uri, options) => transcribe(source, uri, locale, phrases, apiKeys, options),
      };
    },
  };
}

async function transcribe(
  source: CloudTranscriptionSource,
  uri: string,
  locale: string,
  phrases: readonly string[],
  apiKeys: readonly string[],
  { signal }: VoiceTranscriptionOptions,
): Promise<string> {
  const extension = uri.split(".").pop() ?? "";
  const mimeType = RECORDING_MIME_TYPES[extension];
  if (mimeType === undefined) throw new Error(`Unexpected recording format: ${uri}`);
  const provider = PROVIDERS[source];
  const label = VOICE_API_PROVIDERS[source].label;
  const now = new Date();
  const keys = apiKeys.filter(
    (key, index) => index === apiKeys.length - 1 || (spentKeys.get(key) ?? 0) <= now.getTime(),
  );
  let response: UploadResult | undefined;
  for (const [position, apiKey] of keys.entries()) {
    throwIfVoiceTranscriptionAborted(signal);
    const upload = new AbortController();
    const abortUpload = () => upload.abort();
    signal?.addEventListener("abort", abortUpload, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abortAfter = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(abortUpload, ms);
    };
    let sent = false;
    const started = Date.now();
    abortAfter(UPLOAD_STALL_TIMEOUT_MS);
    try {
      response = await new File(uri).upload(provider.url, {
        httpMethod: "POST",
        uploadType: UploadType.MULTIPART,
        fieldName: provider.fieldName,
        mimeType,
        headers: provider.headers(apiKey),
        parameters: provider.parameters(locale, phrases),
        signal: upload.signal,
        // iOS background sessions sometimes never start a transfer and wait silently instead of
        // failing. The controller holds background time, which keeps this upload going after a lock.
        sessionType: "foreground",
        // Native events carry Int64 counts, which expo-modules-jsi delivers as BigInt.
        onProgress: ({ bytesSent, totalBytes }) => {
          if (sent) return;
          sent = Number(bytesSent) >= Number(totalBytes);
          if (sent)
            logVoiceInput("upload-sent", { bytes: Number(totalBytes), ms: Date.now() - started });
          abortAfter(sent ? RESPONSE_TIMEOUT_MS : UPLOAD_STALL_TIMEOUT_MS);
        },
      });
      logVoiceInput("upload-response", { status: response.status, ms: Date.now() - started });
    } catch (error) {
      throwIfVoiceTranscriptionAborted(signal);
      if (isVoiceTranscriptionError(error)) throw error;
      throw new VoiceTranscriptionError({
        code: "transcription-failed",
        message: !upload.signal.aborted
          ? `The recording could not be uploaded to ${label}.`
          : sent
            ? `${label} did not answer within ${RESPONSE_TIMEOUT_MS / 60_000} minutes of receiving the recording.`
            : `The upload to ${label} stopped making progress.`,
        cause: error,
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abortUpload);
    }
    throwIfVoiceTranscriptionAborted(signal);
    if (![403, 429].includes(response.status) || position === keys.length - 1) break;
    if (response.status === 403) spentKeys.set(apiKey, quotaRefill(response.headers, now));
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
