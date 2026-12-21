import { requireNativeModule } from "expo";
import type { AudioPlayer, AudioStatus } from "expo-audio";

type SpeechPlayerStatus = Pick<
  AudioStatus,
  | "didJustFinish"
  | "error"
  | "playing"
  | "isLoaded"
  | "playbackState"
  | "duration"
  | "currentTime"
  | "isBuffering"
  | "timeControlStatus"
>;

/** What read aloud uses of a player: Expo Audio's, or the iOS speech stream. */
export type SpeechPlayer = Pick<
  AudioPlayer,
  | "play"
  | "pause"
  | "release"
  | "setPlaybackRate"
  | "seekTo"
  | "setActiveForLockScreen"
  | "currentTime"
  | "playbackRate"
  | "playing"
> & {
  addListener(
    event: "playbackStatusUpdate",
    listener: (status: SpeechPlayerStatus) => void,
  ): unknown;
};

/**
 * Plays speech while the environment still makes it. AVPlayer treats audio of unknown length as a
 * live broadcast, which fails or stays at 1× when asked to play faster.
 */
export function createSpeechStream(url: string): SpeechPlayer {
  const { SpeechStream } = requireNativeModule<{
    SpeechStream: new (url: string) => SpeechPlayer;
  }>("T3SpeechStream");
  return new SpeechStream(url);
}
