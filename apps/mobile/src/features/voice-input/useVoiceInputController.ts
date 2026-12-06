import { useFocusEffect } from "@react-navigation/native";
import type { MessageDictation, ProjectId, ServerSettings } from "@t3tools/contracts";
import { msg } from "gt-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "../../components/ui/Dialog";
import {
  voiceInputBlocksSubmission,
  type VoiceInputState,
} from "@t3tools/client-runtime/voice-input";

import type { ComposerEditorSelection } from "../../components/ComposerEditor";
import { autoReadResponse, type SpokenResponse } from "../../lib/autoReadResponse";
import { announce, playCue } from "../../lib/responseSpeech";
import { m } from "../../i18n/messages";
import { useGlobalVoiceInput } from "./VoiceInputProvider";
import { createVoiceInputTarget, projectSpeechVocabulary } from "./voiceInputSession";

const IDLE_STATE: VoiceInputState = { phase: "idle", error: null, errorAction: null };

export function useVoiceInputController(input: {
  readonly ownerKey: string | null;
  readonly label: string;
  /** The project the draft belongs to; its dictionary biases recognition. */
  readonly project: {
    readonly settings: ServerSettings;
    readonly id: ProjectId;
    readonly title: string;
  } | null;
  readonly readDraftMessage: () => string | null;
  readonly selection: ComposerEditorSelection;
  readonly disabled?: boolean;
  readonly hidden?: boolean;
  readonly onChangeDraftMessage: (value: string, dictation: MessageDictation) => void;
  readonly onChangeSelection: (selection: ComposerEditorSelection) => void;
  readonly onSubmit?: () => Promise<SpokenResponse | undefined>;
}) {
  const global = useGlobalVoiceInput();
  const { session, prepareCommit } = global;
  const latestInput = useRef(input);
  // oxlint-disable-next-line react/refs -- Transcription finishes asynchronously and must reach the composer's current selection setter, not the one captured at start.
  latestInput.current = input;
  const mounted = useRef(true);
  const [pendingSend, setPendingSend] = useState<{
    readonly text: string;
    readonly readAloud: boolean;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount so async transcription results skip a composer that has unmounted
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useFocusEffect(
    useCallback(() => {
      const ownerKey = input.ownerKey;
      if (!ownerKey || input.hidden) return;
      session.setOwnerFocused(ownerKey, true);
      return () => session.setOwnerFocused(ownerKey, false);
    }, [input.hidden, input.ownerKey, session]),
  );

  const start = useCallback(() => {
    const captured = latestInput.current;
    if (!captured.ownerKey || captured.disabled) return;
    void session.start({
      ...createVoiceInputTarget(
        captured.ownerKey,
        captured.readDraftMessage,
        (text, selection) => {
          const { send, readAloud } = prepareCommit();
          captured.onChangeDraftMessage(text, readAloud ? "read-aloud" : "plain");
          if (mounted.current && latestInput.current.ownerKey === captured.ownerKey) {
            latestInput.current.onChangeSelection(selection);
            if (send) setPendingSend({ text, readAloud });
          }
        },
        captured.selection,
      ),
      label: captured.label,
      ...(captured.project ? { vocabulary: projectSpeechVocabulary(captured.project) } : {}),
    });
  }, [prepareCommit, session]);
  const state = global.ownerKey === input.ownerKey ? global.state : IDLE_STATE;

  // The transcript lands and the controller goes idle in one update, so the send
  // waits for the composer to render the committed text instead of submitting a
  // stale draft.
  const draftShowsPendingSend =
    pendingSend !== null && input.readDraftMessage() === pendingSend.text;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- submits the dictated message once the composer has rendered it
  useEffect(() => {
    if (!pendingSend || !draftShowsPendingSend || state.phase !== "idle") return;
    const { readAloud } = pendingSend;
    // oxlint-disable-next-line react/set-state-in-effect -- consumes the one-shot send request as it submits
    setPendingSend(null);
    const submit = latestInput.current.onSubmit;
    if (!submit) return;
    void submit()
      .then((prompt) => {
        if (!readAloud) return;
        if (!prompt) {
          announce(m(msg("The voice message was not sent.")), "error");
          return;
        }
        playCue("sent");
        autoReadResponse.request(prompt);
      })
      .catch((error: unknown) => {
        const message = error instanceof Error ? error.message : m(msg("Please try again."));
        if (readAloud)
          announce(m(msg`The voice message was not sent. ${{ error: message }}`), "error");
        Dialog.alert(m(msg("Could not send voice message")), message);
      });
  }, [draftShowsPendingSend, pendingSend, state.phase]);

  const isBusy = voiceInputBlocksSubmission(state);
  return {
    isAvailable: global.isAvailable && (!global.isBusy || global.ownerKey === input.ownerKey),
    state,
    audioLevels: global.audioLevels,
    elapsedSeconds: global.elapsedSeconds,
    isBusy,
    freezesEditor: isBusy,
    blocksSubmission: isBusy,
    start,
    stop: global.stop,
    stopAndSend: global.stopAndSend,
    canTranscribeAgain: global.ownerKey === input.ownerKey && global.canTranscribeAgain,
    transcribeAgain: global.transcribeAgain,
    cancel: global.cancel,
  };
}
