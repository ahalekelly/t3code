import { requireNativeModule } from "expo";
import { File } from "expo-file-system";

type OggOpusModule = { encodeOggOpus(uri: string): Promise<string> };

/** Hands `upload` the recording as Ogg Opus, encoded into a temporary file from iOS's FLAC. */
export async function withUploadRecording<T>(
  uri: string,
  upload: (uri: string) => Promise<T>,
): Promise<T> {
  // Resolved on use, so importing this never loads native code in tests.
  const native = requireNativeModule<OggOpusModule>("T3VoiceTranscription");
  const ogg = await native.encodeOggOpus(uri);
  try {
    return await upload(ogg);
  } finally {
    new File(ogg).delete();
  }
}
