import { requireNativeModule } from "expo";
import { File } from "expo-file-system";
import { msg } from "gt-react-native";

import { translatableMessage } from "@t3tools/client-runtime/errors";
import { VoiceTranscriptionError } from "@t3tools/client-runtime/voice-input";

type OggOpusModule = { encodeOggOpus(uri: string): Promise<string> };

/** Hands `upload` the recording as Ogg Opus, encoded into a temporary file from iOS's FLAC. */
export async function withUploadRecording<T>(
  uri: string,
  upload: (uri: string) => Promise<T>,
): Promise<T> {
  // Resolved on use, so importing this never loads native code in tests.
  const native = requireNativeModule<OggOpusModule>("T3VoiceTranscription");
  const ogg = await native.encodeOggOpus(uri).catch((cause: unknown) => {
    throw new VoiceTranscriptionError({
      code: "transcription-failed",
      ...translatableMessage(msg("This recording couldn’t be read. Try recording again.")),
      cause,
    });
  });
  try {
    return await upload(ogg);
  } finally {
    // iOS purges temporary files, so a failed delete must not replace the upload's outcome.
    try {
      new File(ogg).delete();
    } catch {}
  }
}
