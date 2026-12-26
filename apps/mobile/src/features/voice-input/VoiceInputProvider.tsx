import { useMessages } from "gt-react-native";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useAtomValue } from "@effect/atom-react";
import { AudioModule, AudioQuality, type RecordingStatus } from "expo-audio";
import { File, UploadType } from "expo-file-system";
import * as Haptics from "expo-haptics";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useCallback, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { makeMutable } from "react-native-reanimated";

import {
  type MicrophoneEntry,
  microphoneKind,
  microphoneOrder,
  preferredMicrophoneInput,
  rememberMicrophones,
} from "../../lib/microphonePriority";
import {
  VOICE_TRANSCRIPTION_SOURCE_LABELS,
  type CloudTranscriptionSource,
} from "../../lib/voiceTranscriptionSources";
import { holdBackgroundTime } from "../../native/voiceBackgroundTime";
import { withUploadRecording } from "../../native/voiceUploadRecording";
import { getLocalVoiceTranscriber } from "../../native/voiceTranscription";
import { createVoiceRecorder } from "../../native/voiceRecorder";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { voiceInputSettingsAtom } from "../../state/voiceSettings";
import { getNativeShowcaseScene } from "../showcase/nativeShowcaseScene";
import {
  resolveVoiceInputState,
  VoiceTranscriptionError,
  voiceInputBlocksSubmission,
  type VoiceTranscriber,
} from "@t3tools/client-runtime/voice-input";
import { createCloudVoiceTranscriber, type CloudTranscriptionIO } from "./cloudVoiceTranscriber";
import { createLazyVoiceRecorder, type VoiceRecordingInput } from "./lazyVoiceRecorder";
import { VOICE_WAVEFORM_SAMPLE_COUNT } from "./voiceInputMetering";
import { VoiceInputSession } from "./voiceInputSession";
import { createVoiceRecordingPermission } from "./voiceRecordingPermission";
import {
  cloudVoiceKeysAtom,
  voiceGrantAtom,
  voiceRouteAtom,
  voiceSpeechStatusAtom,
} from "./voiceDestination";
import { archiveRecording, logVoiceInput } from "./voiceInputLog";
import { subscribeAppActive } from "../../lib/appState";
import { makePermissionStatusAtom } from "../../lib/permissionStatusAtom";
import { whenLaunchSettled } from "../../lib/launchSettled";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../../lib/audioSession";

// Cloud sources upload 24 kb/s Ogg Opus. Android records it directly; iOS can't write Ogg, so it
// records FLAC, which Apple Speech and environment decoding read, and encodes Ogg Opus for upload
// (voiceUploadRecording). The native constructor expects platform-flattened options, as built by
// useAudioRecorder.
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
    : { extension: ".ogg", outputFormat: "ogg", audioEncoder: "opus", bitRate: 24_000 }),
};

const cloudTranscriptionIO: CloudTranscriptionIO = {
  withUploadRecording,
  uploadMultipart: (uri, url, options) =>
    new File(uri).upload(url, { ...options, uploadType: UploadType.MULTIPART }),
  fetchJson: async (url) => {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), 10_000);
    try {
      const response = await fetch(url, { signal: timeout.signal });
      if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  },
  log: logVoiceInput,
};

/** Selecting a cloud source without its key is a setup mistake, not a reason to fall back. */
function missingKeyTranscriber(source: CloudTranscriptionSource): VoiceTranscriber {
  return {
    prepare: async () => {
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message: `Add your ${VOICE_TRANSCRIPTION_SOURCE_LABELS[source]} API key in Settings → Voice.`,
      });
    },
  };
}

function keepScreenAwake(tag: string): () => void {
  const activation = activateKeepAwakeAsync(tag);
  void activation.catch(() => {});
  // Release after activation settles, even if the recording ends immediately.
  return () => void activation.then(() => deactivateKeepAwake(tag)).catch(() => {});
}

export const deviceMicrophoneOrder = (saved?: ReadonlyArray<MicrophoneEntry>) =>
  microphoneOrder(saved, Platform.OS === "android" ? "android" : "ios");

/**
 * "checking" until the first availability probe settles; re-probed on foreground. The Android
 * probe binds Google's speech service, so it waits until the launch splash is gone.
 */
export const localVoiceTranscriberAtom = makePermissionStatusAtom<
  VoiceTranscriber | null | "checking"
>({
  label: "mobile:voice-input:transcriber",
  initial: "checking",
  read: async () => {
    if (Platform.OS === "android") await whenLaunchSettled();
    return getLocalVoiceTranscriber().catch(() => null);
  },
}).pipe(Atom.keepAlive);

export const rawAudioChoiceAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) && preferences.value.dictationEnabled !== false
    ? preferences.value.rawAudioEnabled
    : false;
});

const dictationEnabledAtom = Atom.make((get) => {
  const preferences = get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(preferences) || preferences.value.dictationEnabled === false)
    return false;
  const destination = get(voiceGrantAtom)?.destination;
  if (!destination) return true;
  if (destination.kind === "cloud") {
    const keysAtom = cloudVoiceKeysAtom(destination.environmentId);
    const keys = get(keysAtom);
    if (!AsyncResult.isSuccess(keys) || keys.value?.[destination.provider]) return true;
    if (!keys.waiting) get.addFinalizer(subscribeAppActive(() => get.refresh(keysAtom)));
    return false;
  }
  const statusAtom = voiceSpeechStatusAtom(destination.environmentId);
  const result = get(statusAtom);
  const status = AsyncResult.getOrElse(result, () => null);
  if (!status?.supported || status.state !== "missing-model") return status?.supported ?? true;
  if (!result.waiting) get.addFinalizer(subscribeAppActive(() => get.refresh(statusAtom)));
  return false;
});

export const voiceInputAvailableAtom = Atom.make((get) => {
  if (!get(dictationEnabledAtom)) return false;
  if (getNativeShowcaseScene() !== null) return true;
  const route = get(voiceRouteAtom);
  if (route) return route.createTranscriber !== null;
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
  const audioLevels = makeMutable<ReadonlyArray<number>>(
    Array<number>(VOICE_WAVEFORM_SAMPLE_COUNT).fill(0),
  );
  let keepAwakeSequence = 0;
  let audioToken: ReturnType<typeof acquireAudioSession> | null = null;
  let recordingMicrophoneOrder: ReadonlyArray<MicrophoneEntry> | null = null;
  const permission = createVoiceRecordingPermission(() => {
    void session.controller.appMovedToBackground();
  });
  const chooseMicrophone = (inputs: ReadonlyArray<VoiceRecordingInput>) => {
    const known = recordingMicrophoneOrder;
    if (!known) return null;
    const order = rememberMicrophones(known, inputs);
    if (order !== known) {
      recordingMicrophoneOrder = order;
      void runAtomCommand(registry, saveMobilePreferences, {
        transform: (current) => ({
          microphones: rememberMicrophones(deviceMicrophoneOrder(current.microphones), inputs),
        }),
      });
    }
    return preferredMicrophoneInput(inputs, order);
  };
  const recorder = createLazyVoiceRecorder({
    // Raw audio and cloud sources upload a recorded file, as environments do.
    getDestination: () =>
      !session.getSnapshot().rawAudio &&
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
      const microphone = chooseMicrophone(inputs);
      logVoiceInput("microphone-selected", { kind: microphone && microphoneKind(microphone) });
      return microphone;
    },
  });
  const allowBluetoothRecording = () => {
    const inputs = recorder.getAvailableInputs();
    const microphone = chooseMicrophone(inputs);
    const kind = microphone && microphoneKind(microphone);
    const allowed = kind === "bluetooth";
    logVoiceInput("microphone-winner", {
      kind,
      bluetoothRecording: allowed,
      connected: inputs.map((input) => microphoneKind(input) ?? input.type).join(","),
    });
    return allowed;
  };
  const session: VoiceInputSession = new VoiceInputSession({
    recorder,
    recordingDurationMillis: () => recorder.getStatus()?.durationMillis,
    canStart: (rawAudio) =>
      registry.get(rawAudio ? rawAudioChoiceAtom : dictationEnabledAtom) === true,
    getTranscriber: () => {
      const route = registry.get(voiceRouteAtom);
      const { transcriptionSource, transcriptionKeys } = registry.get(voiceInputSettingsAtom);
      logVoiceInput("source", { source: route ? "environment" : transcriptionSource });
      if (route) return route.createTranscriber?.(session.vocabulary) ?? null;
      if (transcriptionSource === "local") {
        const transcriber = registry.get(localVoiceTranscriberAtom);
        return transcriber === "checking" ? null : transcriber;
      }
      if (transcriptionKeys.length === 0) return missingKeyTranscriber(transcriptionSource);
      return createCloudVoiceTranscriber(
        transcriptionSource,
        transcriptionKeys,
        session.vocabulary,
        cloudTranscriptionIO,
      );
    },
    requestPermission: permission.requestPermission,
    configureRecording: async () => {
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
        // iOS doNotMix adds ~800 ms to AVAudioSession.setActive(true) even when idle.
        await activateAudioSession(
          token,
          Platform.OS === "ios" ? { allowBluetoothRecording, mixWithOthers: true } : {},
        );
      } catch (error) {
        await releaseAudioSession(token).catch(() => {});
        throw error;
      }
    },
    releaseRecording: async () => {
      if (audioToken) await releaseAudioSession(audioToken);
      audioToken = null;
    },
    deleteRecording: archiveRecording,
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
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    },
    log: logVoiceInput,
    holdBackgroundTime: () => holdBackgroundTime("Voice transcription"),
  });
  get.subscribe(voiceRouteAtom, () => {
    if (!session.getSnapshot().rawAudio) session.controller.cancel();
  });
  get.subscribe(rawAudioChoiceAtom, (enabled) => {
    const { rawAudio, state } = session.getSnapshot();
    if (!enabled && rawAudio && (state.phase === "preparing" || state.phase === "error")) {
      session.controller.cancel();
    }
  });
  get.subscribe(voiceInputAvailableAtom, (available) => {
    if (
      !available &&
      !session.getSnapshot().rawAudio &&
      session.controller.currentState.phase === "preparing"
    ) {
      session.controller.cancel();
    }
  });
  get.addFinalizer(() => {
    permission.dispose();
    session.dispose();
    recorder.release();
  });
  return { session, audioLevels };
}).pipe(Atom.keepAlive, Atom.withLabel("mobile:voice-input"));

export function useGlobalVoiceInput() {
  const { session, audioLevels } = useAtomValue(voiceInputAtom);
  const isTranscriberAvailable = useAtomValue(voiceInputAvailableAtom);
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const m = useMessages();
  return {
    ...snapshot,
    state: resolveVoiceInputState(snapshot.state, m),
    ownerFocused: snapshot.ownerKey !== null && snapshot.focusedOwners.has(snapshot.ownerKey),
    isAvailable: isTranscriberAvailable,
    canRetry: !snapshot.rawAudio && isTranscriberAvailable,
    audioLevels,
    isBusy: voiceInputBlocksSubmission(snapshot.state),
    session,
    stop: () => session.controller.stop(),
    transcribeAgain: () => void session.retry(),
    cancel: useCallback(() => {
      if (snapshot.state.phase === "error" && session.getSnapshot().state !== snapshot.state)
        return;
      session.cancel(snapshot.ownerKey);
    }, [session, snapshot.ownerKey, snapshot.state]),
  };
}
