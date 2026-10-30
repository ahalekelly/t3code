import { useIsFocused } from "@react-navigation/native";
import type { ThreadRunSummary } from "@t3tools/client-runtime/state/models";
import { renderAssistantCitationsAsText } from "@t3tools/shared/assistantCitations";
import { truncate } from "@t3tools/shared/String";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";

import { autoReadResponse } from "../../lib/autoReadResponse";
import { announce, responseSpeech } from "../../lib/responseSpeech";
import type {
  PendingApproval,
  PendingUserInput,
  ThreadFeedEntry,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { useVoiceSettings } from "../../state/voiceSettings";

const KEEP_AWAKE_TAG = "voice-reply";

/** Keeps the screen awake while reading, so a locked phone does not drop the connection mid-turn. */
export function useAutoReadResponse(
  scope: string,
  title: string,
  feed: readonly ThreadFeedEntry[],
  run: ThreadRunSummary | null,
  approval: PendingApproval | null,
  userInput: PendingUserInput | null,
) {
  const focused = useIsFocused();
  const voice = useVoiceSettings();
  const pending = useSyncExternalStore(autoReadResponse.subscribe, () =>
    autoReadResponse.getSnapshot(scope),
  );
  const speaking = useSyncExternalStore(
    responseSpeech.subscribe,
    () => responseSpeech.getSnapshot()?.response ?? null,
  );

  const handsFree = Platform.OS === "ios" && focused && (pending !== null || speaking !== null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the native keep-awake lock while this focused thread waits for or reads a reply
  useEffect(() => {
    if (!handsFree) return;
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG);
    return () => {
      void deactivateKeepAwake(KEEP_AWAKE_TAG);
    };
  }, [handsFree]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- feeds the native speech player the streamed text of the reply it reads, and starts the next reply or announcement
  useEffect(() => {
    if (Platform.OS !== "ios" || !focused || !voice.loaded) return;
    const messages = feed.flatMap((entry) => (entry.type === "message" ? [entry.message] : []));
    if (speaking) {
      if (speaking.scope !== scope) return;
      const message = messages.find((candidate) => candidate.id === speaking.messageId);
      if (message) {
        responseSpeech.update(
          speaking,
          renderAssistantCitationsAsText(message.text),
          message.streaming,
        );
      }
      return;
    }
    if (!pending) return;
    if (!voice.readRepliesAloud) {
      autoReadResponse.cancel(scope);
      return;
    }
    if (approval && autoReadResponse.takeAnnouncement(scope, approval.requestId)) {
      const subject = approval.appName ?? approval.requestKind;
      const detail = approval.detail ? `: ${truncate(approval.detail, 160)}` : "";
      announce(`Approval needed for ${subject}${detail}`, "attention");
      return;
    }
    if (userInput && autoReadResponse.takeAnnouncement(scope, userInput.requestId)) {
      const question = userInput.questions[0]?.question ?? "";
      announce(`The agent has a question. ${truncate(question, 200)}`, "attention");
      return;
    }
    const reply = autoReadResponse.takeReply(scope, messages, run, voice.readThinkingUpdates);
    if (reply) {
      void responseSpeech.read(
        { scope, messageId: reply.id },
        renderAssistantCitationsAsText(reply.text),
        reply.streaming,
        voice.speech,
        title,
      );
    }
  }, [approval, feed, focused, pending, run, scope, speaking, title, userInput, voice]);
}
