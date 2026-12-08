import type { VoiceInputLogFields } from "@t3tools/client-runtime/voice-input";
import { File, Paths } from "expo-file-system";

// Kept on the device and never sent anywhere; Settings → Diagnostics copies it.
const MAX_LOG_BYTES = 256 * 1024;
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
