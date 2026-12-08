import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import "~/index.css";
import { act, render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  transcribeCalls: 0,
  transcript: null as Promise<string> | null,
}));
const environment = vi.hoisted(() => ({
  environmentId: "environment",
  serverConfig: {
    environment: { capabilities: { voiceTranscription: true, cloudVoiceTranscription: false } },
  },
}));
const preparedConnection = vi.hoisted(() => ({
  environmentId: "environment",
  label: "environment",
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  usePreparedConnection: ((environmentId: string | null) =>
    environmentId === preparedConnection.environmentId
      ? Option.some(preparedConnection)
      : Option.none()) as never,
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === environment.environmentId ? environment : null) as never,
}));
vi.mock(import("../../speech/runEnvironmentSpeech"), () => ({
  runEnvironmentSpeech: Effect.runPromise as never,
}));
vi.mock(import("@t3tools/client-runtime/voice-input"), async (importOriginal) => ({
  ...(await importOriginal()),
  getEnvironmentSpeechStatus: (() =>
    Effect.succeed({
      supported: true,
      state: "ready",
      modelId: "test-model",
      model: "Test",
      size: 1,
      supportsStreaming: false,
      supportsTranslation: false,
      acceleration: "auto",
      benchmarkTier: "accelerated",
      modelUnloadTimeout: "min_15",
      gpuDevices: [],
    })) as never,
}));
vi.mock(import("../../speech/browserVoiceInput"), () => ({
  createAppleSpeechVoiceInputPlatform: vi.fn() as never,
  createBrowserVoiceInputPlatform: (() => ({
    recorder: {
      uri: "blob:recording",
      prepareToRecordAsync: async () => {},
      record() {},
      stop: async () => {},
    },
    transcriber: {
      prepare: async () => ({
        locale: "en",
        transcribe: async () => {
          mocks.transcribeCalls += 1;
          return mocks.transcript ?? "dictated comment";
        },
      }),
    },
    cancelRecording() {},
    deleteRecording() {},
  })) as never,
}));
vi.mock(import("@tanstack/react-router"), async (importOriginal) => ({
  ...(await importOriginal()),
  useNavigate: () => vi.fn(),
  Link: (({ children }: { children: ReactNode }) => <a>{children}</a>) as never,
}));

import { AssistantCitationChip } from "./AssistantCitationChip";

const citation = {
  version: 1 as const,
  environmentId: EnvironmentId.make("environment"),
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("source"),
  text: "hello",
  start: 0,
  end: 5,
  prefix: "",
  suffix: "",
};

function mount(onSave: () => boolean) {
  function Composer() {
    const [open, setOpen] = useState(true);
    return (
      <AssistantCitationChip
        citation={citation}
        commentEditor={{ open, onOpenChange: setOpen, onSave }}
      />
    );
  }
  return render(
    <>
      <Composer />
      <button type="button">Outside</button>
    </>,
  );
}

const textarea = () =>
  document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Comment on selected text"]');

async function typeComment(value: string) {
  const input = textarea()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("citation comment Enter shortcuts", () => {
  it("does not save on Alt+Enter or Ctrl+Alt+Enter", async () => {
    const onSave = vi.fn(() => true);
    await using _screen = await mount(onSave);
    await typeComment("draft");

    const press = (init: KeyboardEventInit) =>
      act(async () => {
        textarea()!.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
        );
      });
    await press({ altKey: true });
    await press({ altKey: true, ctrlKey: true });
    expect(onSave).not.toHaveBeenCalled();

    await press({});
    expect(onSave).toHaveBeenCalledExactlyOnceWith("draft");
  });
});
