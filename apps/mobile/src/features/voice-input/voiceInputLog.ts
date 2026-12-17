import type { VoiceInputLogFields } from "@t3tools/client-runtime/voice-input";
import { Directory, File, Paths } from "expo-file-system";

// Kept on the device and never sent anywhere; Settings → Diagnostics copies the log. Its
// `transcript` lines name the recording, which stays in the dictations directory.
const MAX_LOG_BYTES = 1024 * 1024;
const MAX_RECORDINGS = 50;
const logFile = () => new File(Paths.document, "voice-input-log.jsonl");

// File.write is async, so appends are chained to keep lines in order.
let pending: Promise<void> = Promise.resolve();

export function logVoiceInput(event: string, fields?: VoiceInputLogFields): void {
  const line = `${JSON.stringify({ at: new Date().toISOString(), event, ...fields })}\n`;
  pending = pending
    .then(async () => {
      const file = logFile();
      if (!file.exists) file.create();
      else if (file.size > MAX_LOG_BYTES) {
        const text = await file.text();
        await file.write(text.slice(text.indexOf("\n", text.length / 2) + 1));
      }
      await file.write(line, { append: true });
    })
    .catch((error: unknown) => console.warn("[voice-input] could not write the voice log", error));
}

export async function readVoiceInputLog(): Promise<string> {
  await pending;
  const file = logFile();
  return file.exists ? file.text() : "";
}

/** Moves a finished recording into the dictations directory, keeping the newest few. */
export function archiveRecording(uri: string): void {
  const directory = new Directory(Paths.document, "dictations");
  directory.create({ idempotent: true });
  new File(uri).move(directory);
  const recordings = directory
    .list()
    .filter((entry) => entry instanceof File)
    .sort((a, b) => (b.modificationTime ?? 0) - (a.modificationTime ?? 0));
  for (const old of recordings.slice(MAX_RECORDINGS)) old.delete();
}
