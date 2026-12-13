import type {
  OrchestratorMcpProviderUsageWindow,
  OrchestratorMcpTaskRole,
  ServerProvider,
} from "@t3tools/contracts";
import { usageWindowScope, type PipelineConfig } from "@t3tools/pipelines";

import { toUsageWindows } from "../pipelines/PipelineService.ts";

const PIPELINE_ROLE: Record<OrchestratorMcpTaskRole, string> = {
  implementation: "builder",
  research: "researcher",
  review: "reviewer",
  design: "architect",
  // Not `qa`: that role is multimodal, which pins it to one model whatever its usage.
  test: "builder",
  general: "builder",
};

export const pipelineRoleFor = (
  config: Pick<PipelineConfig, "roles">,
  role: OrchestratorMcpTaskRole | undefined,
): string | undefined => {
  const wanted = PIPELINE_ROLE[role ?? "general"];
  if (config.roles.has(wanted)) return wanted;
  return config.roles.has("builder") ? "builder" : [...config.roles.keys()][0];
};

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
