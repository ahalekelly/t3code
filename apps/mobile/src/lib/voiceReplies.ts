import { useEffect, useState } from "react";

import {
  connectedDevices,
  type MicrophoneDevice,
  type MicrophoneEntry,
  type MicrophoneInput,
  readAloudConnected,
} from "./microphonePriority";
import { nativeSpeech, type AudioDevices } from "./nativeSpeech";
import type { VoiceReplyMode } from "./speechSettings";

export const bluetoothDevices = (audio: AudioDevices): ReadonlyArray<MicrophoneDevice> =>
  audio.devices.map(({ id, name }) => ({ kind: "bluetooth", uid: id, name }));

/** Wired devices are only seen as recording inputs, so a voice reply checks the last recording's. */
export function readsVoiceReplies(
  mode: VoiceReplyMode,
  microphones: ReadonlyArray<MicrophoneEntry>,
  audio: AudioDevices,
  recordingInputs: ReadonlyArray<MicrophoneInput>,
): boolean {
  if (mode !== "selectedDevices") return mode === "always";
  return readAloudConnected(microphones, [
    ...bluetoothDevices(audio),
    ...connectedDevices(recordingInputs),
    ...(audio.carPlay ? [{ kind: "carPlay" as const, uid: "carPlay", name: "CarPlay" }] : []),
  ]);
}

export function useAudioDevices(): AudioDevices {
  const [devices, setDevices] = useState(() => nativeSpeech().audioDevices());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows native audio route changes
  useEffect(() => {
    const subscription = nativeSpeech().addListener("onAudioDevicesChange", () =>
      setDevices(nativeSpeech().audioDevices()),
    );
    return () => subscription.remove();
  }, []);
  return devices;
}
