import type { HostPressureAgent, HostPressureRanking } from "@t3tools/contracts/resourceTelemetry";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { part, plural, type useGT } from "gt-react-native";

/** Memory, cores or disk wait, whichever the server ranked agents by. */
export function hostPressureAgentUsage(
  gt: ReturnType<typeof useGT>,
  agent: HostPressureAgent,
  rankedBy: HostPressureRanking,
): string {
  if (agent.ioWaitPercent !== undefined) {
    return gt`${{ percent: agent.ioWaitPercent }}% disk wait`;
  }
  return rankedBy !== "cpu" || agent.cpuCores === null
    ? formatBytes(agent.memoryBytes)
    : gt`${plural(
        { count: agent.cpuCores },
        {
          one: part`${{ count: agent.cpuCores }} core`,
          other: part`${{ count: agent.cpuCores }} cores`,
        },
      )}`;
}
