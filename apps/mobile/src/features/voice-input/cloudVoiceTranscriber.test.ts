import type { UploadOptions, UploadResult } from "expo-file-system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";

import { createCloudVoiceTranscriber, type CloudTranscriptionIO } from "./cloudVoiceTranscriber";
import type { SpeechVocabulary } from "./voiceInputSession";

const mocks = {
  upload: vi.fn<(url: string, options: UploadOptions) => Promise<UploadResult>>(),
  encode: vi.fn<(uri: string) => void>(),
};

const io: CloudTranscriptionIO = {
  withUploadRecording: (uri, upload) => {
    mocks.encode(uri);
    return upload(uri);
  },
  uploadMultipart: (_uri, url, options) => mocks.upload(url, options),
  fetchJson: async () => ({
    data: [{ id: "microsoft/mai-transcribe-2.5" }, { id: "microsoft/mai-transcribe-2" }],
  }),
  log: () => {},
};

function response(status: number, body: unknown): UploadResult {
  return { status, body: JSON.stringify(body), headers: {} };
}

function hangingUpload(onStart?: (options: UploadOptions) => void) {
  return (_url: string, options: UploadOptions) =>
    new Promise<UploadResult>((_, reject) => {
      options.signal?.addEventListener("abort", () => reject(new Error("cancelled")));
      if (onStart) {
        onStart(options);
        options.onProgress?.({ bytesSent: 10, totalBytes: 10 });
      }
    });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

async function transcribe(
  signal: AbortSignal,
  source: "openai" | "azure" = "openai",
  vocabulary?: SpeechVocabulary,
) {
  const transcriber = createCloudVoiceTranscriber(source, ["sk-test"], vocabulary, io);
  const prepared = await transcriber.prepare({ signal, audio: "live" });
  return prepared.transcribe("file:///voice.ogg", { signal });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions").mockReturnValue({
    ...Intl.DateTimeFormat().resolvedOptions(),
    locale: "sv-FI",
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("createCloudVoiceTranscriber", () => {
  it("uploads the recording with the key, GPT Transcribe, and device language", async () => {
    mocks.upload.mockResolvedValue(response(200, { text: "Hej världen." }));

    await expect(transcribe(new AbortController().signal)).resolves.toBe("Hej världen.");
    expect(mocks.upload).toHaveBeenCalledWith(
      "https://api.openai.com/v1/audio/transcriptions",
      expect.objectContaining({
        httpMethod: "POST",
        fieldName: "file",
        mimeType: "audio/ogg",
        headers: { Authorization: "Bearer sk-test" },
        parameters: { model: "gpt-transcribe", language: "sv", response_format: "json" },
      }),
    );
  });

  it("sends OpenAI the vocabulary in its prompt", async () => {
    mocks.upload.mockResolvedValue(response(200, { text: "Keenable." }));
    await transcribe(new AbortController().signal, "openai", {
      speechHints: ["T3 Code"],
      speechCustomWords: [],
      speechThreadTerms: ["Keenable"],
    });
    expect(mocks.upload.mock.calls[0]![1].parameters).toHaveProperty(
      "prompt",
      "Terms that may come up: T3 Code, Keenable.",
    );
  });

  it("uploads to Azure with the newest MAI-Transcribe, project hints first, and reads the combined transcript", async () => {
    mocks.upload.mockResolvedValue(
      response(200, { combinedPhrases: [{ text: "Hej världen." }], phrases: [] }),
    );

    await expect(
      transcribe(new AbortController().signal, "azure", {
        speechHints: ["T3 Code"],
        speechCustomWords: [{ term: "Effect", aliases: ["affect"] }],
        speechThreadTerms: ["Keenable"],
      }),
    ).resolves.toBe("Hej världen.");
    const [url, options] = mocks.upload.mock.calls[0]!;
    expect(url).toBe(
      "https://westus2.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15",
    );
    expect(options).toMatchObject({
      fieldName: "audio",
      headers: { "Ocp-Apim-Subscription-Key": "sk-test" },
    });
    expect(JSON.parse(options.parameters!.definition!)).toEqual({
      enhancedMode: {
        enabled: true,
        model: "MAI-Transcribe-2.5",
        modelOptions: { transcribeStyle: "clean" },
      },
      profanityFilterMode: "None",
      phraseList: { phrases: ["T3 Code", "Effect", "Keenable"] },
    });
  });

  it("retries with the next key when Azure's free key answers 403", async () => {
    mocks.upload
      .mockResolvedValueOnce(response(403, { error: { message: "Out of call volume quota." } }))
      .mockResolvedValueOnce(response(200, { combinedPhrases: [{ text: "Hej." }] }));
    const transcriber = createCloudVoiceTranscriber("azure", ["free", "paid"], undefined, io);
    const { signal } = new AbortController();
    const prepared = await transcriber.prepare({ signal, audio: "live" });

    await expect(prepared.transcribe("file:///voice.ogg", { signal })).resolves.toBe("Hej.");
    expect(mocks.upload.mock.calls.map(([, options]) => options.headers)).toEqual([
      { "Ocp-Apim-Subscription-Key": "free" },
      { "Ocp-Apim-Subscription-Key": "paid" },
    ]);
  });

  it("resends once when the upload fails at once, as on a connection the provider closed", async () => {
    mocks.upload
      .mockRejectedValueOnce(new Error("The network connection was lost."))
      .mockResolvedValueOnce(response(200, { text: "Hej." }))
      .mockRejectedValueOnce(new Error("The network connection was lost."))
      .mockRejectedValueOnce(new Error("The network connection was lost."));

    await expect(transcribe(new AbortController().signal)).resolves.toBe("Hej.");
    await expect(transcribe(new AbortController().signal)).rejects.toThrow(
      "The recording could not be uploaded to OpenAI.",
    );
    expect(mocks.upload).toHaveBeenCalledTimes(4);
  });

  it("abandons an upload that stops progressing, then one the provider never answers", async () => {
    vi.useFakeTimers();
    try {
      const sendAll = vi.fn<(options: UploadOptions) => void>();
      mocks.upload
        .mockImplementationOnce(hangingUpload())
        .mockImplementationOnce(hangingUpload(sendAll));
      const stalled = expect(transcribe(new AbortController().signal, "azure")).rejects.toThrow(
        "stopped making progress",
      );
      await vi.advanceTimersByTimeAsync(60 * 1000);
      await stalled;

      const unanswered = expect(transcribe(new AbortController().signal, "azure")).rejects.toThrow(
        "did not answer within 3 minutes",
      );
      await vi.advanceTimersByTimeAsync(3 * 60 * 1000 - 1);
      expect(sendAll).toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      await unanswered;
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips a free key whose quota ran out until Azure says it refills", async () => {
    vi.useFakeTimers({ now: new Date("2026-10-20T12:00:00Z") });
    try {
      mocks.upload
        .mockResolvedValueOnce({ status: 403, body: "{}", headers: { "Retry-After": "3600" } })
        .mockResolvedValue(response(200, { combinedPhrases: [{ text: "Hej." }] }));
      const transcriber = createCloudVoiceTranscriber("azure", ["spent", "paid"], undefined, io);
      const { signal } = new AbortController();
      const transcribeOnce = async () =>
        (await transcriber.prepare({ signal, audio: "live" })).transcribe("file:///voice.ogg", {
          signal,
        });
      const keysUsed = () =>
        mocks.upload.mock.calls.map(
          ([, options]) => options.headers?.["Ocp-Apim-Subscription-Key"],
        );

      await transcribeOnce();
      await transcribeOnce();
      expect(keysUsed()).toEqual(["spent", "paid", "paid"]);

      vi.setSystemTime(new Date("2026-10-20T13:00:01Z"));
      await transcribeOnce();
      expect(keysUsed()).toEqual(["spent", "paid", "paid", "spent"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("without Retry-After, skips a spent free key until the next 2nd at midnight UTC", async () => {
    vi.useFakeTimers({ now: new Date("2026-10-01T12:00:00Z") });
    try {
      mocks.upload
        .mockResolvedValueOnce({ status: 403, body: "{}", headers: {} })
        .mockResolvedValue(response(200, { combinedPhrases: [{ text: "Hej." }] }));
      const transcriber = createCloudVoiceTranscriber("azure", ["early", "paid"], undefined, io);
      const { signal } = new AbortController();
      const transcribeOnce = async () =>
        (await transcriber.prepare({ signal, audio: "live" })).transcribe("file:///voice.ogg", {
          signal,
        });
      const keysUsed = () =>
        mocks.upload.mock.calls.map(
          ([, options]) => options.headers?.["Ocp-Apim-Subscription-Key"],
        );

      await transcribeOnce();
      vi.setSystemTime(new Date("2026-10-01T23:59:59Z"));
      await transcribeOnce();
      vi.setSystemTime(new Date("2026-10-02T00:00:00Z"));
      await transcribeOnce();
      expect(keysUsed()).toEqual(["early", "paid", "paid", "early"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reads silence from Azure as an empty transcript", async () => {
    mocks.upload.mockResolvedValue(response(200, { combinedPhrases: [], phrases: [] }));

    await expect(transcribe(new AbortController().signal, "azure")).resolves.toBe("");
  });

  it("reports OpenAI's own error message when the request is rejected", async () => {
    mocks.upload.mockResolvedValue(response(401, { error: { message: "Incorrect API key." } }));

    const error = await transcribe(new AbortController().signal).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(VoiceTranscriptionError);
    expect(error).toMatchObject({ code: "transcription-failed" });
    expect((error as VoiceTranscriptionError).message).toContain("401");
    expect((error as VoiceTranscriptionError).message).toContain("Incorrect API key.");
  });

  it("discards a transcript produced after cancellation", async () => {
    const enteredUpload = deferred<void>();
    const uploadResult = deferred<UploadResult>();
    mocks.upload.mockImplementation(() => {
      enteredUpload.resolve();
      return uploadResult.promise;
    });
    const controller = new AbortController();
    const result = transcribe(controller.signal).catch((error: unknown) => error);

    await enteredUpload.promise;
    controller.abort();
    uploadResult.resolve(response(200, { text: "Hej världen." }));

    expect(await result).toMatchObject({ code: "cancelled" });
  });

  it("does not encode a recording whose transcription was already cancelled", async () => {
    const controller = new AbortController();
    const prepared = await createCloudVoiceTranscriber(
      "openai",
      ["sk-test"],
      undefined,
      io,
    ).prepare({
      signal: controller.signal,
      audio: "live",
    });
    controller.abort();

    await expect(
      prepared.transcribe("file:///voice.flac", { signal: controller.signal }),
    ).rejects.toMatchObject({ code: "cancelled" });
    expect(mocks.encode).not.toHaveBeenCalled();
  });

  it("fails when a successful response carries no transcript", async () => {
    mocks.upload.mockResolvedValue(response(200, { duration: 2 }));

    const error = await transcribe(new AbortController().signal).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(VoiceTranscriptionError);
    expect(error).toMatchObject({ code: "transcription-failed" });
  });
});
