// pipelines: pure API-priced remaining-dollar estimation for Swarm provider routing.
import type { UsageBucket, UsageProviderKind } from "@t3tools/contracts/usage";

const HOUR_MS = 60 * 60 * 1000;
const MIN_USED_PERCENT = 5;

/** Map a provider driver kind to its UsageService provider kind. */
export function driverToUsageProvider(driver: string): UsageProviderKind | undefined {
  switch (driver) {
    case "claudeAgent":
      return "claude";
    case "codex":
      return "codex";
    case "antigravity":
      return "antigravity";
    default:
      return undefined;
  }
}

/**
 * Estimate API-priced dollars remaining in a usage window from its current percent used and
 * tracked spend since window start. Returns undefined when the estimate is too noisy or invalid.
 */
export function estimateRemainingUsd(input: {
  readonly usedPercent: number;
  readonly spentUsd: number;
}): number | undefined {
  const { usedPercent, spentUsd } = input;
  if (!Number.isFinite(usedPercent) || !Number.isFinite(spentUsd)) return undefined;
  if (usedPercent < MIN_USED_PERCENT || usedPercent >= 100 || spentUsd <= 0) return undefined;
  const capacity = spentUsd / (usedPercent / 100);
  return capacity - spentUsd;
}

/** Compute the epoch-ms start of a usage window from `resetsAt` and `windowDurationMins`. */
export function windowStartMs(window: {
  readonly resetsAt?: string | undefined;
  readonly windowDurationMins?: number | undefined;
}): number | undefined {
  if (
    window.resetsAt === undefined ||
    window.windowDurationMins === undefined ||
    !Number.isFinite(window.windowDurationMins) ||
    window.windowDurationMins <= 0
  ) {
    return undefined;
  }
  const resetMs = Date.parse(window.resetsAt);
  if (!Number.isFinite(resetMs)) return undefined;
  return resetMs - window.windowDurationMins * 60_000;
}

/** Sum `costUsd` over hourly usage buckets for one provider since `sinceMs`, optionally scoped by model. */
export function sumWindowSpentUsd(
  buckets: ReadonlyArray<UsageBucket>,
  input: {
    readonly provider: UsageProviderKind;
    readonly sinceMs: number;
    readonly scope?: ((modelSlug: string) => boolean) | undefined;
  },
): number {
  let spent = 0;
  for (const bucket of buckets) {
    if (bucket.provider !== input.provider) continue;
    if (input.scope !== undefined && !input.scope(bucket.model)) continue;
    const bucketStartMs =
      bucket.hourStart !== undefined
        ? Date.parse(bucket.hourStart)
        : Date.parse(`${bucket.day}T00:00:00Z`);
    // Hourly buckets align to the top of the hour, so any bucket ending after `sinceMs` overlaps the window.
    if (!Number.isFinite(bucketStartMs) || bucketStartMs + HOUR_MS <= input.sinceMs) continue;
    if (Number.isFinite(bucket.costUsd) && bucket.costUsd > 0) {
      spent += bucket.costUsd;
    }
  }
  return spent;
}
