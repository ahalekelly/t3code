import { describe, expect, it } from "@effect/vitest";

import {
  microphoneOrder,
  preferredMicrophoneInput,
  rememberMicrophones,
} from "./microphonePriority.ts";

describe("microphonePriority", () => {
  it("builds default orders for iOS (with CarPlay) and Android (without CarPlay)", () => {
    expect(microphoneOrder([], "ios")).toEqual([
      { kind: "carPlay" },
      { kind: "builtIn" },
      { kind: "wired" },
      { kind: "bluetooth" },
    ]);
    expect(microphoneOrder([], "android")).toEqual([
      { kind: "builtIn" },
      { kind: "wired" },
      { kind: "bluetooth" },
    ]);
  });

  it("remembers wired and Bluetooth microphones above their generic fallback row", () => {
    const initial = microphoneOrder([], "ios");
    const updated = rememberMicrophones(initial, [
      { uid: "bt-1", name: "AirPods Pro", type: "BluetoothHFP" },
      { uid: "builtin", name: "iPhone Microphone", type: "MicrophoneBuiltIn" },
    ]);
    expect(updated).toEqual([
      { kind: "carPlay" },
      { kind: "builtIn" },
      { kind: "wired" },
      { kind: "bluetooth", uid: "bt-1", name: "AirPods Pro" },
      { kind: "bluetooth" },
    ]);
  });

  it("picks the highest priority connected microphone", () => {
    const order = microphoneOrder(
      [{ kind: "builtIn" }, { kind: "bluetooth", uid: "bt-1", name: "AirPods Pro" }],
      "ios",
    );
    const chosen = preferredMicrophoneInput(
      [
        { uid: "bt-1", name: "AirPods Pro", type: "BluetoothHFP" },
        { uid: "builtin", name: "iPhone Microphone", type: "MicrophoneBuiltIn" },
      ],
      order,
    );
    expect(chosen?.uid).toBe("builtin");
  });
});
