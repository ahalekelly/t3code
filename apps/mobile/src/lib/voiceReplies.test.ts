import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("./nativeSpeech", () => ({}));

import type { MicrophoneEntry } from "./microphonePriority";
import { readsVoiceReplies } from "./voiceReplies";

const civic = { id: "AA:BB:CC:DD:EE:FF", name: "Civic" };
const airPods = { id: "11:22:33:44:55:66", name: "AirPods" };
const usb = { uid: "usb", name: "Shure MV7", type: "USBAudio" };
const headset = { uid: "headset", name: "Headset", type: "MicrophoneWired" };
const iPhone = { uid: "Built-In Microphone", name: "iPhone Microphone", type: "MicrophoneBuiltIn" };
const none = { carPlay: false, devices: [] };

describe("readsVoiceReplies", () => {
  it("reads on selected devices only while one is connected", () => {
    const microphones: MicrophoneEntry[] = [
      { kind: "bluetooth", uid: "AA:BB:CC:DD:EE:FF-tsco", name: "Civic", readAloud: true },
      { kind: "bluetooth", uid: "11:22:33:44:55:66-tsco", name: "AirPods" },
      { kind: "wired", uid: "usb", name: "Shure MV7", readAloud: true },
      { kind: "carPlay", readAloud: true },
    ];
    const reads = (
      audio: typeof none | { carPlay: boolean; devices: (typeof civic)[] },
      inputs = [iPhone],
    ) => readsVoiceReplies("selectedDevices", microphones, audio, inputs);
    expect(reads({ carPlay: false, devices: [airPods, civic] })).toBe(true);
    expect(reads({ carPlay: true, devices: [] })).toBe(true);
    expect(reads(none, [iPhone, usb])).toBe(true);
    expect(reads({ carPlay: false, devices: [airPods] }, [iPhone, headset])).toBe(false);
    expect(readsVoiceReplies("always", [], none, [])).toBe(true);
    expect(readsVoiceReplies("never", microphones, { carPlay: true, devices: [civic] }, [])).toBe(
      false,
    );
  });

  it("matches kind rows to unnamed devices and built-in to nothing else connected", () => {
    const microphones: MicrophoneEntry[] = [
      { kind: "bluetooth", uid: "11:22:33:44:55:66", name: "AirPods" },
      { kind: "bluetooth", readAloud: true },
      { kind: "wired", readAloud: true },
      { kind: "builtIn", readAloud: true },
    ];
    const reads = (audio: { carPlay: boolean; devices: (typeof civic)[] }, inputs = [iPhone]) =>
      readsVoiceReplies("selectedDevices", microphones, audio, inputs);
    expect(reads(none)).toBe(true);
    expect(reads({ carPlay: false, devices: [civic] })).toBe(true);
    expect(reads(none, [iPhone, headset])).toBe(true);
    expect(reads({ carPlay: false, devices: [airPods] })).toBe(false);
  });
});
