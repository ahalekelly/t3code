import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { BACKGROUND_WORK_STOP_RETRY_AFTER_MS } from "@t3tools/client-runtime/state/thread-execution";
import { resolveSubagentStopTarget } from "@t3tools/client-runtime/state/thread-subagents";
import type { EnvironmentId, OrchestrationV2TurnItem } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState, type ComponentProps } from "react";

import { useDeadlinePassed } from "../../hooks/useDeadline";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { cn } from "~/lib/utils";
import { toastManager } from "../ui/toast";
import { StopBackgroundWorkButton } from "./ThreadActivityBanners";
import { nowActionsClassName } from "./ThreadNow";
import { V2LifecycleRow } from "./V2LifecycleRow";

type SubagentItem = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;

interface SharedProps {
  readonly environmentId: EnvironmentId;
  readonly canOperate: boolean;
  /** Stops all of the thread's background work, for subagents that cannot be stopped alone. */
  readonly threadStop: ComponentProps<typeof StopBackgroundWorkButton>;
  readonly onOpenThread: ComponentProps<typeof V2LifecycleRow>["onOpenThread"];
}

function BackgroundSubagentCard(props: SharedProps & { readonly item: SubagentItem }) {
  const { environmentId, item, threadStop } = props;
  const gt = useGT();
  const agent = useAtomValue(
    environmentThreadDetails.threadAtom(scopeThreadRef(environmentId, item.threadId)),
    (thread) => thread?.projection.subagents.find((agent) => agent.id === item.subagentId),
  );
  const target = agent ? resolveSubagentStopTarget(agent) : null;
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });
  const stopWorkflow = useOrchestrationCommand(orchestrationEnvironment.stopWorkflow, {
    reportFailure: false,
  });
  // Acceptance does not end the subagent, so Stop stays pending until the card goes or this passes.
  const [stopRetryAt, setStopRetryAt] = useState<number | null>(null);
  const stopRetryPassed = useDeadlinePassed(stopRetryAt);
  const stopping = threadStop.stopping || (stopRetryAt !== null && !stopRetryPassed);

  const stopAlone = async (stopTarget: NonNullable<typeof target>) => {
    setStopRetryAt(Infinity);
    const result: AtomCommandResult<unknown, unknown> =
      stopTarget.kind === "workflow"
        ? await stopWorkflow({ environmentId, input: stopTarget.input })
        : await interruptTurn({ environmentId, input: stopTarget.input });
    if (result._tag === "Success") {
      setStopRetryAt(Date.now() + BACKGROUND_WORK_STOP_RETRY_AFTER_MS);
      return;
    }
    setStopRetryAt(null);
    if (isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title:
        stopTarget.kind === "workflow" ? gt`Could not stop workflow` : gt`Could not stop subagent`,
    });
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
      {target === null && stopRetryAt === null ? (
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

/** The timeline's card for each background subagent, with its own Stop. */
export function BackgroundSubagentCards({
  items,
  ...shared
}: SharedProps & { readonly items: ReadonlyArray<SubagentItem> }) {
  return (
    <div
      className={cn(
        "chat-content-lane pe-1 pb-2 text-xs text-muted-foreground",
        nowActionsClassName,
      )}
    >
      {items.map((item) => (
        <BackgroundSubagentCard key={item.id} item={item} {...shared} />
      ))}
    </div>
  );
}
