import type {
  OrchestratorMcpProviderUsageWindow,
  OrchestratorMcpTaskRole,
} from "@t3tools/contracts/orchestratorMcp";
import type { ServerProvider } from "@t3tools/contracts/server";
import { usageWindowScope, type Tier } from "@t3tools/pipelines";

import { toUsageWindows } from "../pipelines/PipelineService.ts";

const TASK_TIER: Record<OrchestratorMcpTaskRole, Tier> = {
  research: "small",
  implementation: "mid",
  review: "mid",
  test: "mid",
  general: "mid",
  design: "frontier",
};

/** The Agent Space tier an untargeted delegate runs on. */
export const tierForTaskRole = (role: OrchestratorMcpTaskRole | undefined): Tier =>
  TASK_TIER[role ?? "general"];

/** Report the tightest active window once for each group of listed models. */
export function capabilityUsage(
  provider: ServerProvider,
  listed: ReadonlyArray<string>,
  nowMs: number,
) {
  const buckets = new Map<string, OrchestratorMcpProviderUsageWindow>();
  for (const window of toUsageWindows(provider, nowMs) ?? []) {
    const scope = usageWindowScope(window);
    const models = scope && listed.filter(scope);
    if (models?.length === 0) continue;
    const key = JSON.stringify(models ?? null);
    const current = buckets.get(key);
    if (
      current &&
      (window.remainingPercent > current.remainingPercent ||
        (window.remainingPercent === current.remainingPercent &&
          (window.resetsAt ?? "") <= (current.resetsAt ?? "")))
    ) {
      continue;
    }
    buckets.set(key, {
      window: window.label,
      // Whole percents keep the payload short; a sliver left is not shown as spent.
      remainingPercent: Math.max(
        Math.round(window.remainingPercent),
        window.remainingPercent > 0 ? 1 : 0,
      ),
      ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
      ...(models === undefined ? {} : { models }),
    });
  }
  return [...buckets.values()];
}
