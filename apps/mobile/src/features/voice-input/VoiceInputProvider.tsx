import { msg } from "gt-react-native";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { AudioModule, AudioQuality, type RecordingStatus } from "expo-audio";
import { File } from "expo-file-system";
import * as Haptics from "expo-haptics";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { Effect } from "effect";
import { Atom, AtomRegistry, AsyncResult } from "effect/reactivity";
import { makeMutable } from "react-native-reanimated";

import {
  type MicrophoneEntry,
  type MicrophoneInput,
  microphoneDevices,
  microphoneOrder,
  preferredMicrophoneInput,
  rememberMicrophones,
} from "../../lib/microphonePriority";
import { autoReadResponse } from "../../lib/autoReadResponse";
import { nativeSpeech, type AudioDevices } from "../../lib/nativeSpeech";
import { announce, playCue, responseSpeech } from "../../lib/responseSpeech";
import { VOICE_API_PROVIDERS } from "../../lib/speechSettings";
import { bluetoothDevices, readsVoiceReplies } from "../../lib/voiceReplies";
import type { CloudTranscriptionSource } from "../../lib/voiceTranscriptionSources";
import { getLocalVoiceTranscriber } from "../../native/voiceTranscription";
import { createVoiceRecorder } from "../../native/voiceRecorder";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { voiceInputSettingsAtom, type VoiceInputSettings } from "../../state/voiceSettings";
import { getNativeShowcaseScene } from "../showcase/nativeShowcaseScene";
import {
  VoiceTranscriptionError,
  voiceInputBlocksSubmission,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import { createCloudVoiceTranscriber } from "./cloudVoiceTranscriber";
import { withDictationDisclaimer } from "./dictationDisclaimer";
import { createLazyVoiceRecorder } from "./lazyVoiceRecorder";
import { VOICE_WAVEFORM_SAMPLE_COUNT } from "./voiceInputMetering";
import { VoiceInputSession } from "./voiceInputSession";
import { createVoiceRecordingPermission } from "./voiceRecordingPermission";
import { voiceRouteAtom } from "./voiceDestination";
import { logVoiceInput } from "./voiceInputLog";
import { m } from "../../i18n/messages";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../../lib/audioSession";

// MAI-Transcribe reads FLAC and Ogg Opus but not AAC. iOS can't write Ogg; Android can't encode
// FLAC. The native constructor expects platform-flattened options, as built by useAudioRecorder.
const VOICE_RECORDING_OPTIONS = {
  sampleRate: 16_000,
  numberOfChannels: 1,
  isMeteringEnabled: true,
  ...(Platform.OS === "ios"
    ? {
        extension: ".flac",
        outputFormat: "flac",
        audioQuality: AudioQuality.MAX,
        linearPCMBitDepth: 16,
      }
    : { extension: ".ogg", outputFormat: "ogg", audioEncoder: "opus", bitRate: 32_000 }),
};

/** Selecting a cloud source without its key is a setup mistake, not a reason to fall back. */
function missingKeyTranscriber(source: CloudTranscriptionSource): VoiceTranscriber {
  return {
    prepare: async () => {
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message: `Add your ${VOICE_API_PROVIDERS[source].label} API key in Settings → Voice.`,
      });
    },
  };
}

export function readsRepliesAloud(
  settings: VoiceInputSettings,
  audio: AudioDevices,
  recordingInputs: ReadonlyArray<MicrophoneInput>,
): boolean {
  return (
    !settings.loaded ||
    readsVoiceReplies(settings.voiceReplies, settings.microphones, audio, recordingInputs)
  );
}

/** The inputs the last recording could choose from. */
export const recordingInputsAtom = Atom.make<ReadonlyArray<MicrophoneInput>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:voice-input:recording-inputs"),
);

function keepScreenAwake(tag: string): () => void {
  const activation = activateKeepAwakeAsync(tag);
  void activation.catch(() => {});
  // Release after activation settles, even if the recording ends immediately.
  return () => void activation.then(() => deactivateKeepAwake(tag)).catch(() => {});
}

export const deviceMicrophoneOrder = (saved?: ReadonlyArray<MicrophoneEntry>) =>
  microphoneOrder(saved, Platform.OS === "android" ? "android" : "ios");

/** "checking" until the first availability probe settles; re-probed on foreground. */
export const localVoiceTranscriberAtom = makePermissionStatusAtom<
  VoiceTranscriber | null | "checking"
>({
  label: "mobile:voice-input:transcriber",
  initial: "checking",
  read: () => getLocalVoiceTranscriber().catch(() => null),
}).pipe(Atom.keepAlive);

// Each foreground re-probe yields a new transcriber; composers re-render only when availability flips.
const voiceInputAvailableAtom = Atom.make((get) => {
  const route = get(voiceRouteAtom);
  if (route) return route.transcriber !== null;
  const { transcriptionSource, transcriptionKeys } = get(voiceInputSettingsAtom);
  if (transcriptionSource !== "local") return transcriptionKeys.length > 0;
  const transcriber = get(localVoiceTranscriberAtom);
  return transcriber !== null && transcriber !== "checking";
});

/**
 * The app has one microphone and one dictation at a time, so the session
 * lives for the registry's lifetime rather than any screen's.
 */
export const voiceInputAtom = Atom.make((get) => {
  const registry = get.registry;
  // Mounted so the recorder can read known microphones synchronously.
  get.mount(mobilePreferencesAtom);
  get.mount(localVoiceTranscriberAtom);
  get.mount(voiceInputSettingsAtom);
  let sendRequested = false;
  const audioLevels = makeMutable<ReadonlyArray<number>>(
    Array<number>(VOICE_WAVEFORM_SAMPLE_COUNT).fill(0),
  );
  let keepAwakeSequence = 0;
  let audioToken: ReturnType<typeof acquireAudioSession> | null = null;
  let recordingMicrophoneOrder: ReadonlyArray<MicrophoneEntry> | null = null;
  const readsReplies = () =>
    readsRepliesAloud(
      registry.get(voiceInputSettingsAtom),
      nativeSpeech().audioDevices(),
      registry.get(recordingInputsAtom),
    );
  const remember = (devices: Parameters<typeof rememberMicrophones>[1]) =>
    void runAtomCommand(registry, saveMobilePreferences, {
      transform: (current) => ({
        microphones: rememberMicrophones(deviceMicrophoneOrder(current.microphones), devices),
      }),
    });
  // Bluetooth devices join the list on connect, so Read aloud can be turned on before dictating.
  const rememberConnected = () => {
    const current = registry.get(mobilePreferencesAtom);
    if (!AsyncResult.isSuccess(current)) return;
    const devices = bluetoothDevices(nativeSpeech().audioDevices());
    const order = deviceMicrophoneOrder(current.value.microphones);
    if (rememberMicrophones(order, devices) !== order) remember(devices);
  };
  const audioDevicesSubscription = nativeSpeech().addListener(
    "onAudioDevicesChange",
    rememberConnected,
  );
  get.subscribe(mobilePreferencesAtom, rememberConnected, { immediate: true });
  const permission = createVoiceRecordingPermission(() => {
    void session.controller.appMovedToBackground();
  });
  const recorder = createLazyVoiceRecorder({
    // Cloud sources upload a recorded file, as environments do.
    getDestination: () =>
      registry.get(voiceRouteAtom) === null &&
      registry.get(voiceInputSettingsAtom).transcriptionSource === "local"
        ? "local"
        : "environment",
    create: (destination) =>
      destination === "local"
        ? createVoiceRecorder(VOICE_RECORDING_OPTIONS)
        : new AudioModule.AudioRecorder(VOICE_RECORDING_OPTIONS),
    onStatus: (status: RecordingStatus) => {
      void session.controller.handleRecorderStatus({
        isFinished: status.isFinished,
        hasError: status.hasError || status.mediaServicesDidReset === true,
        error: status.error,
        url: status.url,
        interrupted: status.interrupted === true,
      });
    },
    selectInput: (inputs) => {
      registry.set(recordingInputsAtom, inputs);
      const known = recordingMicrophoneOrder;
      if (!known) return null;
      const devices = microphoneDevices(inputs);
      const order = rememberMicrophones(known, devices);
      if (order !== known) remember(devices);
      return preferredMicrophoneInput(inputs, order);
    },
  });
  const session: VoiceInputSession = new VoiceInputSession({
    recorder,
    getTranscriber: () => {
      const route = registry.get(voiceRouteAtom);
      const { transcriptionSource, transcriptionKeys } = registry.get(voiceInputSettingsAtom);
      logVoiceInput("source", { source: route ? "environment" : transcriptionSource });
      if (route) return route.transcriber;
      if (transcriptionSource === "local") {
        const transcriber = registry.get(localVoiceTranscriberAtom);
        return transcriber === "checking" ? null : transcriber;
      }
      if (transcriptionKeys.length === 0) return missingKeyTranscriber(transcriptionSource);
      return createCloudVoiceTranscriber(transcriptionSource, transcriptionKeys);
    },
    requestPermission: permission.requestPermission,
    configureRecording: async () => {
      autoReadResponse.cancelAll();
      await responseSpeech.stop();
      const token = acquireAudioSession("recording");
      audioToken = token;
      try {
        const current = registry.get(mobilePreferencesAtom);
        const preferences = AsyncResult.isSuccess(current)
          ? current.value
          : await Effect.runPromise(
              AtomRegistry.getResult(registry, mobilePreferencesAtom).pipe(
                Effect.orElseSucceed(() => null),
              ),
            );
        recordingMicrophoneOrder = preferences
          ? deviceMicrophoneOrder(preferences.microphones)
          : null;
        const builtInMicFirst =
          Platform.OS === "ios" && recordingMicrophoneOrder?.[0]?.kind === "builtIn";
        await activateAudioSession(token, { allowBluetoothRecording: !builtInMicFirst });
      } catch (error) {
        await releaseAudioSession(token).catch(() => {});
        throw error;
      }
    },
    releaseRecording: async () => {
      if (audioToken) await releaseAudioSession(audioToken);
      audioToken = null;
    },
    deleteRecording: (uri) => new File(uri).delete(),
    sampleRecording: () => {
      if (AppState.currentState !== "active") return null;
      const status = recorder.getStatus();
      return status?.isRecording
        ? { durationMillis: status.durationMillis, metering: status.metering }
        : null;
    },
    publishAudioLevels: (levels) => audioLevels.set(levels),
    keepAwake: () => keepScreenAwake(`voice-input:${++keepAwakeSequence}`),
    onRecordingInterrupted: () => {
      // What was captured lands in the draft for review instead of being sent.
      sendRequested = false;
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      playCue("error");
    },
    log: logVoiceInput,
    holdBackgroundTime: async () => {
      const task = await nativeSpeech().beginBackgroundTask("Voice transcription");
      return () => void nativeSpeech().endBackgroundTask(task);
    },
  });
  // Settling without a commit (cancel, empty transcript, failed transcription)
  // must not leave a later manual finish armed.
  const unsubscribeSettled = session.subscribe(() => {
    const { phase, error } = session.getSnapshot().state;
    if (phase !== "error" && phase !== "idle") return;
    if (phase === "error" && sendRequested && readsReplies()) {
      announce(m(msg("The voice message was not sent. {error}", { error: error ?? "" })), "error");
    }
    sendRequested = false;
  });
  const stopAndSend = () => {
    if (session.controller.currentState.phase !== "recording") return;
    sendRequested = true;
    return session.controller.stop();
  };
  const prepareCommit = (text: string) => {
    const send = sendRequested;
    sendRequested = false;
    const readAloud = send && readsReplies();
    return { text: withDictationDisclaimer(text, readAloud), send, readAloud };
  };
  get.subscribe(voiceRouteAtom, () => session.controller.cancel());
  get.addFinalizer(() => {
    audioDevicesSubscription.remove();
    permission.dispose();
    unsubscribeSettled();
    session.dispose();
    recorder.release();
  });
  return { session, audioLevels, stopAndSend, prepareCommit };
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:voice-input"));

export function useGlobalVoiceInput() {
  const { session, audioLevels, stopAndSend, prepareCommit } = useAtomValue(voiceInputAtom);
  const isTranscriberAvailable = useAtomValue(voiceInputAvailableAtom);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  return {
    ...snapshot,
    isAvailable: isTranscriberAvailable || getNativeShowcaseScene() !== null,
    audioLevels,
    isBusy: voiceInputBlocksSubmission(snapshot.state),
    session,
    stop: () => session.controller.stop(),
    stopAndSend,
    transcribeAgain: () => void session.retry(),
    prepareCommit,
    cancel: () => session.controller.cancel(),
  };
}
