import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import type { NodeId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PendingBackgroundTask,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";

import { backgroundTaskItem } from "./BackgroundWorkDetails";

export interface BackgroundAgentNode {
  readonly item: Extract<OrchestrationV2TurnItem, { type: "subagent" }>;
  /** Commands and other tasks this subagent runs in the background. */
  readonly tasks: Array<OrchestrationV2PendingBackgroundTask>;
  readonly children: Array<BackgroundAgentNode>;
}

/**
 * Groups background work under the subagents that started it. A subagent whose parent has ended moves
 * up to the nearest one still listed. A task whose subagent has ended goes to `rest`, because no
 * listed subagent's Stop ends it.
 */
export function backgroundWorkTree(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  turnItems: ThreadStructure["turnItems"],
  subagents: ThreadStructure["subagents"],
) {
  const nodes = new Map<NodeId, BackgroundAgentNode>();
  const others = tasks.filter((task) => {
    const item = backgroundTaskItem(task, turnItems);
    if (item?.type !== "subagent") return true;
    nodes.set(item.subagentId, { item, tasks: [], children: [] });
    return false;
  });

  const agentsById = new Map(subagents.map((agent) => [agent.id, agent]));
  const nearestListed = (id: NodeId | null | undefined): BackgroundAgentNode | undefined =>
    id ? (nodes.get(id) ?? nearestListed(agentsById.get(id)?.parentNodeId)) : undefined;

  const agents: Array<BackgroundAgentNode> = [];
  for (const [id, node] of nodes) {
    const parent = nearestListed(agentsById.get(id)?.parentNodeId);
    (parent?.children ?? agents).push(node);
  }

  const idsByNativeTask = new Map(
    subagents.map((agent) => [agent.nativeTaskRef?.nativeId, agent.id]),
  );
  const rest = others.filter((task) => {
    const ownerId = task.parentTaskId && idsByNativeTask.get(task.parentTaskId);
    const owner = ownerId ? nodes.get(ownerId) : undefined;
    owner?.tasks.push(task);
    return !owner;
  });
  return { agents, rest, taskCount: others.length };
}
