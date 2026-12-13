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
  test: "qa",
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
      remainingPercent: window.remainingPercent,
      ...(window.resetsAt === undefined ? {} : { resetsAt: window.resetsAt }),
      ...(models === undefined ? {} : { models }),
    });
  }
  return [...buckets.values()];
}
