import { requireNativeModule } from "expo";

type BackgroundTimeModule = {
  beginBackgroundTask(name: string): Promise<number>;
  endBackgroundTask(task: number): Promise<void>;
};

/** Keeps the app running while a transcription finishes after the phone locks. */
export async function holdBackgroundTime(name: string): Promise<() => void> {
  // Resolved on use, so importing this never loads native code in tests.
  const native = requireNativeModule<BackgroundTimeModule>("T3VoiceTranscription");
  const task = await native.beginBackgroundTask(name);
  return () => void native.endBackgroundTask(task);
}
