import type { HostPressureAgent, HostPressureRanking } from "@t3tools/contracts/resourceTelemetry";
import { formatBytes } from "@t3tools/shared/formatBytes";
import { msg, part, plural } from "gt-i18n";

import type { MessageResolver } from "../../i18n/messages.ts";

/** Memory, cores or disk wait, whichever the server ranked agents by. */
export function hostPressureAgentUsage(
  resolve: MessageResolver,
  agent: HostPressureAgent,
  rankedBy: HostPressureRanking,
): string {
  if (agent.ioWaitPercent !== undefined) {
    return resolve(msg`${{ percent: agent.ioWaitPercent }}% disk wait`);
  }
  return rankedBy !== "cpu" || agent.cpuCores === null
    ? formatBytes(agent.memoryBytes)
    : resolve(
        msg`${plural(
          { count: agent.cpuCores },
          {
            one: part`${{ count: agent.cpuCores }} core`,
            other: part`${{ count: agent.cpuCores }} cores`,
          },
        )}`,
      );
}
