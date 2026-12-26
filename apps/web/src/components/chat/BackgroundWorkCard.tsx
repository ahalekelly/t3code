import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  BACKGROUND_WORK_STOP_RETRY_AFTER_MS,
  presentPendingBackgroundWork,
} from "@t3tools/client-runtime/state/thread-execution";
import { resolveSubagentStopTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2PendingBackgroundTask } from "@t3tools/contracts/orchestrationV2";
import { T, useGT, useMessages } from "gt-react";
import { useId, useState, type ComponentProps } from "react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { cn } from "~/lib/utils";
import { toastManager } from "../ui/toast";
import { backgroundWorkTree, type BackgroundAgentNode } from "./backgroundWorkTree";
import { backgroundWorkNowItem, StopBackgroundWorkButton } from "./ThreadActivityBanners";
import { nowActionsClassName, ThreadNowLine } from "./ThreadNow";
import { V2LifecycleRow } from "./V2LifecycleRow";

/** Tasks across the whole tree, subagents aside. */
const FOLD_TASKS_FROM = 3;

interface SharedProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly canOperate: boolean;
  /** Stops all of the thread's background work. With `all`, the card's header shows it. */
  readonly threadStop: ComponentProps<typeof StopBackgroundWorkButton>;
  readonly onOpenThread: ComponentProps<typeof V2LifecycleRow>["onOpenThread"];
}

function BackgroundSubagentCard(
  props: SharedProps & { readonly item: BackgroundAgentNode["item"] },
) {
  const { environmentId, item, threadStop } = props;
  const gt = useGT();
  const agent = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(environmentId, item.threadId)),
    (thread) => thread?.projection.subagents.find((agent) => agent.id === item.subagentId),
  );
  const resolved = agent ? resolveSubagentStopTarget(agent) : null;
  // A workflow stops as a whole, so its members share the thread's Stop.
  const target = resolved?.kind === "subagent" ? resolved : null;
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  // Acceptance does not end the subagent, so Stop stays pending until the card goes or this passes.
  const [stopRetryAt, setStopRetryAt] = useState<number | null>(null);
  const stopRetryPassed = useDeadlinePassed(stopRetryAt);
  const stopping = threadStop.stopping || (stopRetryAt !== null && !stopRetryPassed);

  const stopAlone = async (stopTarget: NonNullable<typeof target>) => {
    setStopRetryAt(Infinity);
    const result = await interruptTurn({ environmentId, input: stopTarget.input });
    if (result._tag === "Success") {
      setStopRetryAt(Date.now() + BACKGROUND_WORK_STOP_RETRY_AFTER_MS);
      return;
    }
    setStopRetryAt(null);
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({ type: "error", title: gt`Could not stop subagent` });
  };

  return (
    <div className="flex min-w-0 items-center gap-1.5">
      <V2LifecycleRow
        environmentId={environmentId}
        item={item}
        runs={[]}
        onOpenThread={props.onOpenThread}
      />
      {/* A stopped subagent loses its target before its card goes; its Stop must not become
          the thread's Stop under a second click. */}
      {target === null && (stopRetryAt === null || stopRetryPassed) ? (
        threadStop.all ? null : (
          <StopBackgroundWorkButton {...threadStop} />
        )
      ) : (
        <StopBackgroundWorkButton
          disabled={!props.canOperate || stopping || target === null}
          stopping={stopping}
          all={false}
          onStop={async () => {
            if (target !== null) await stopAlone(target);
          }}
        />
      )}
    </div>
  );
}

interface TreeRow {
  readonly key: string;
  /** One entry per level above this row: whether that level's line continues below it. */
  readonly lines: ReadonlyArray<boolean>;
  readonly content:
    | BackgroundAgentNode["item"]
    | ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
}

/** With `fold`, tasks one agent started share a line. */
function taskGroups(
  owner: string,
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  fold: boolean,
) {
  if (!fold) return tasks.map((task) => ({ key: task.taskId, content: [task] }));
  return tasks.length > 0 ? [{ key: `${owner}:tasks`, content: tasks }] : [];
}

// Flat, keyed rows: a nested card keeps its pending Stop when its parent ends and it moves up.
function treeRows(
  node: BackgroundAgentNode,
  lines: ReadonlyArray<boolean>,
  fold: boolean,
): Array<TreeRow> {
  const { children, item, tasks } = node;
  const groups = taskGroups(item.id, tasks, fold);
  return [
    { key: item.id, lines, content: item },
    ...children.flatMap((child, index) =>
      treeRows(child, [...lines, groups.length > 0 || index < children.length - 1], fold),
    ),
    ...groups.map((group, index) => ({
      ...group,
      lines: [...lines, index < groups.length - 1],
    })),
  ];
}

function BackgroundTreeRow({ row, ...shared }: SharedProps & { readonly row: TreeRow }) {
  const messages = useMessages();
  const locale = useFormattingLocale();
  const { content, lines } = row;
  const line = !("type" in content)
    ? backgroundWorkNowItem({ ...shared, locale, tasks: content, stop: null }, false, messages)
    : null;
  return (
    <div className="flex min-w-0">
      {lines.map((continues, level) => (
        <span
          // oxlint-disable-next-line react/no-array-index-key -- a level is its index
          key={level}
          aria-hidden
          className="pointer-events-none relative w-6 shrink-0 text-muted-foreground/45"
        >
          {continues ? <span className="absolute inset-y-0 start-3.5 w-px bg-current" /> : null}
          {level === lines.length - 1 ? (
            <span
              className={cn(
                "absolute start-3.5 top-0 h-3.5 w-3 border-b border-current",
                !continues && "rounded-es-md border-s",
              )}
            />
          ) : null}
        </span>
      ))}
      <div className={cn("min-w-0 flex-1", line && "ps-0.5 pt-1.5")}>
        {"type" in content ? <BackgroundSubagentCard {...shared} item={content} /> : null}
        {line ? <ThreadNowLine item={line} /> : null}
      </div>
    </div>
  );
}

/**
 * Everything the thread runs in the background: a card row for each subagent, with its own Stop
 * and the work it started indented below it, then its other tasks.
 */
export function BackgroundWorkCard({
  tasks,
  subagents,
  ...shared
}: SharedProps & {
  readonly tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>;
  readonly subagents: ThreadStructure["subagents"];
}) {
  const messages = useMessages();
  const titleId = useId();
  const { agents, rest, taskCount } = backgroundWorkTree(tasks, shared.turnItems, subagents);
  const fold = taskCount >= FOLD_TASKS_FROM;
  const rows: ReadonlyArray<TreeRow> = [
    ...agents.flatMap((node) => treeRows(node, [], fold)),
    ...taskGroups("thread", rest, fold).map((group) => ({ ...group, lines: [] })),
  ];
  // A lone subagent's row has the only Stop it needs.
  const stopsInRow = agents.length === 1 && !shared.threadStop.all;
  return (
    <section aria-labelledby={titleId} className="chat-content-lane pb-2 text-xs">
      <div
        className={cn(
          "overflow-hidden rounded-xl border border-border/60 bg-card text-muted-foreground",
          nowActionsClassName,
        )}
      >
        <div className="flex items-baseline gap-2 border-b border-border/60 px-3 py-2">
          <h3 id={titleId} className="shrink-0 font-medium text-foreground">
            <T>Running in background</T>
          </h3>
          <span className="min-w-0 flex-1 truncate">
            {tasks.length > 1 ? presentPendingBackgroundWork(tasks, messages)?.groups : null}
          </span>
          {stopsInRow ? null : <StopBackgroundWorkButton {...shared.threadStop} />}
        </div>
        <div className="py-1.5 ps-1.5 pe-3">
          {rows.map((row) => (
            <BackgroundTreeRow key={row.key} row={row} {...shared} />
          ))}
        </div>
      </div>
    </section>
  );
}
