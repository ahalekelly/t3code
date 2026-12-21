import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { BACKGROUND_WORK_STOP_RETRY_AFTER_MS } from "@t3tools/client-runtime/state/thread-execution";
import { resolveSubagentStopTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useState, type ComponentProps } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { cn } from "~/lib/utils";
import { toastManager } from "../ui/toast";
import type { BackgroundAgentNode } from "./backgroundWorkTree";
import { backgroundWorkNowItem, StopBackgroundWorkButton } from "./ThreadActivityBanners";
import { nowActionsClassName, ThreadNowLine } from "./ThreadNow";
import { V2LifecycleRow } from "./V2LifecycleRow";

interface SharedProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly turnItems: ThreadStructure["turnItems"];
  readonly canOperate: boolean;
  /** Stops all of the thread's background work, for subagents that cannot be stopped alone. */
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
        <StopBackgroundWorkButton {...threadStop} />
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
  readonly content: BackgroundAgentNode["item"] | BackgroundAgentNode["tasks"];
}

// Flat, keyed rows: a nested card keeps its pending Stop when its parent ends and it moves up.
function treeRows(node: BackgroundAgentNode, lines: ReadonlyArray<boolean>): Array<TreeRow> {
  const hasTasks = node.tasks.length > 0;
  return [
    { key: node.item.id, lines, content: node.item },
    ...node.children.flatMap((child, index) =>
      treeRows(child, [...lines, hasTasks || index < node.children.length - 1]),
    ),
    ...(hasTasks
      ? [{ key: `${node.item.id}:tasks`, lines: [...lines, false], content: node.tasks }]
      : []),
  ];
}

function BackgroundTreeRow({ row, ...shared }: SharedProps & { readonly row: TreeRow }) {
  const messages = useMessages();
  const { content, lines } = row;
  const work =
    "type" in content
      ? null
      : backgroundWorkNowItem({ ...shared, tasks: content, stop: null }, false, messages);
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
      <div className={cn("min-w-0 flex-1", work && "pt-1.5")}>
        {"type" in content ? <BackgroundSubagentCard {...shared} item={content} /> : null}
        {work ? <ThreadNowLine item={work} /> : null}
      </div>
    </div>
  );
}

/**
 * The timeline's card for each background subagent, with its own Stop and the background work it
 * started indented below it.
 */
export function BackgroundSubagentCards({
  agents,
  ...shared
}: SharedProps & { readonly agents: ReadonlyArray<BackgroundAgentNode> }) {
  return (
    <div
      className={cn(
        "chat-content-lane pe-1 pb-2 text-xs text-muted-foreground",
        nowActionsClassName,
      )}
    >
      {agents
        .flatMap((node) => treeRows(node, []))
        .map((row) => (
          <BackgroundTreeRow key={row.key} row={row} {...shared} />
        ))}
    </div>
  );
}
