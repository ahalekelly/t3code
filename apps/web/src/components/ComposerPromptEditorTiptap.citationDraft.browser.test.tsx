import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { createRef, useState } from "react";
import { expect, it } from "vite-plus/test";

import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import {
  ComposerPromptEditorTiptap as ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "./ComposerPromptEditorTiptap";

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
const promptBefore = `See ${serializeAssistantCitation(citation)} `;

function Composer({
  question,
  editorRef,
  disabled = false,
  send = "clears",
}: {
  question: boolean;
  editorRef: React.RefObject<ComposerPromptEditorHandle | null>;
  disabled?: boolean;
  send?: "clears" | "blocked" | "refusedLater";
}) {
  const [prompt, setPrompt] = useState(promptBefore);
  const [cursor, setCursor] = useState(0);
  const [answer, setAnswer] = useState("");
  return (
    <>
      <div data-assistant-citation-viewport="">
        <p
          data-assistant-citation-source={citation.messageId}
          data-assistant-citation-environment={citation.environmentId}
          data-assistant-citation-thread={citation.threadId}
        >
          hello world
        </p>
      </div>
      <output data-prompt={prompt} data-answer={answer} />
      <ComposerPromptEditor
        editorRef={editorRef}
        value={question ? answer : prompt}
        cursor={question ? 0 : cursor}
        contextRecords={new Map()}
        skills={[]}
        disabled={disabled}
        placeholder=""
        onChange={(next, nextCursor) => {
          if (question) {
            setAnswer(next);
          } else {
            setPrompt(next);
            setCursor(nextCursor);
          }
        }}
        onCitationDraftSave={(replacedValue, savedValue) => {
          if (replacedValue === prompt) setPrompt(savedValue);
        }}
        onCitationSubmitAndSend={() => {
          if (send === "blocked") return false;
          if (send === "clears") setPrompt("");
          return true;
        }}
        onPaste={() => {}}
      />
    </>
  );
}

it("clears the sent prompt when an empty citation comment sends it", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(<Composer question={false} editorRef={editorRef} />);

  await page.getByLabelText("Add comment to citation").click();
  const comment = page.getByLabelText("Comment on selected text");
  await expect.element(comment).toBeVisible();
  await comment.click();
  await userEvent.keyboard("{Control>}{Enter}{/Control}");

  await expect.element(comment).not.toBeInTheDocument();
  await expect.element(page.getByTestId("composer-editor")).toHaveFocus();
  await expect.element(screen.getByRole("status")).toHaveAttribute("data-prompt", "");
});

it("keeps the citation comment open and draft intact when undoing past the comment's own edits", async () => {
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(<Composer question={false} editorRef={editorRef} />);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("{ControlOrMeta>}{End}{/ControlOrMeta}my draft message");
  const draft = `${promptBefore}my draft message`;
  await expect.element(screen.getByRole("status")).toHaveAttribute("data-prompt", draft);

  await page.getByLabelText("Add comment to citation").click();
  const comment = page.getByLabelText("Comment on selected text");
  await expect.element(comment).toHaveFocus();
  await expect.element(screen.getByRole("status")).toHaveAttribute("data-prompt", draft);

  await userEvent.keyboard("ab");
  await expect.element(comment).toHaveValue("ab");

  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.element(comment).toHaveValue("");
  await expect.element(comment).toHaveFocus();

  // Undoing past the comment field's own history must not undo the unfocused composer.
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.element(comment).toBeInTheDocument();
  await expect.element(comment).toHaveFocus();
  await expect.element(screen.getByRole("status")).toHaveAttribute("data-prompt", draft);

  // Redo in the comment field still restores the undone comment text.
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
  await expect.element(comment).toHaveValue("ab");
});
