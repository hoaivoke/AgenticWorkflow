import { PROVIDER_ALIASES, RESERVED_DRIVERS } from "./tiers.ts";
import {
  EFFORT_ORDER,
  TIER_ORDER,
  type Candidate,
  type Effort,
  type ModelFamily,
  type Tier,
  type TierMap,
} from "./schema.ts";

/** What the router needs to know about one installed model. */
export interface ProviderModelInfo {
  readonly slug: string;
  readonly name: string;
  /** The model's reasoning or effort control, when it has one. */
  readonly reasoning?: { readonly id: string; readonly choices: ReadonlyArray<string> } | undefined;
}

/** One active usage-limit window reported by a provider account. */
export interface ProviderUsageWindow {
  readonly id: string;
  readonly label: string;
  readonly remainingPercent: number;
  /** Estimated API-priced dollars left in this window, when known. */
  readonly remainingUsd?: number | undefined;
  readonly resetsAt?: string | undefined;
  readonly modelIds?: ReadonlyArray<string> | undefined;
  readonly providerIds?: ReadonlyArray<string> | undefined;
}

/** One provider instance (an account), as the server sees it right now. */
export interface ProviderSnapshot {
  readonly instanceId: string;
  readonly driver: string;
  readonly enabled: boolean;
  readonly displayName?: string | null | undefined;
  readonly models: ReadonlyArray<ProviderModelInfo>;
  /** Remaining quota (0..100) for the account's tightest active window, when known. */
  readonly usageRemainingPercent?: number | undefined;
  /** Active usage windows for model- or family-scoped quota routing. */
  readonly usageWindows?: ReadonlyArray<ProviderUsageWindow> | undefined;
}

export interface OptionSelection {
  readonly id: string;
  readonly value: string | boolean;
}

export interface ResolveInput {
  readonly tiers: TierMap;
  readonly tier: Tier;
  readonly providers: ReadonlyArray<ProviderSnapshot>;
  /** Tiers to climb above `tier`, after failed attempts. Capped at `frontier`. */
  readonly escalate?: number | undefined;
  /** Provider instances out of usage until the given time (ISO). */
  readonly limited?: ReadonlyMap<string, string> | undefined;
  /** Driver kinds to avoid for an independent second opinion (the builder's vendor, say). */
  readonly avoidDrivers?: ReadonlyArray<string> | undefined;
  /**
   * Model families (`detectModelFamily`) to avoid for an independent second opinion. Ranks above
   * `avoidDrivers`: Antigravity-hosted Claude is still Claude.
   */
  readonly avoidFamilies?: ReadonlyArray<ModelFamily> | undefined;
}

export interface ResolvedSelection {
  readonly instanceId: string;
  readonly driver: string;
  readonly model: string;
  readonly options: ReadonlyArray<OptionSelection>;
}

export interface EligibleTierOption {
  readonly tier: Tier;
  readonly candidate: Candidate;
  readonly selection: ResolvedSelection;
  readonly remainingPercent: number | undefined;
  readonly remainingUsd: number | undefined;
}

export type TierPoolResolution =
  | {
      readonly ok: true;
      readonly options: ReadonlyArray<EligibleTierOption>;
      /** Plain-language notes on any compromise the router made. */
      readonly notes: ReadonlyArray<string>;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      /** Why each candidate was passed over. */
      readonly tried: ReadonlyArray<string>;
    };

export type Resolution =
  | {
      readonly ok: true;
      readonly tier: Tier;
      readonly selection: ResolvedSelection;
      readonly candidate: Candidate;
      /** Plain-language notes on any compromise the router made. */
      readonly notes: ReadonlyArray<string>;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      /** Why each candidate was passed over. */
      readonly tried: ReadonlyArray<string>;
    };

/** Map a provider driver, instance id, or model slug to one of the Big-3 model families. */
export function detectModelFamily(driverOrModel: string | null | undefined): ModelFamily | null {
  const normalized = (driverOrModel ?? "").trim().toLowerCase();
  if (!normalized) return null;
  if (
    normalized.includes("claude") ||
    normalized.includes("anthropic") ||
    normalized.includes("opus") ||
    normalized.includes("sonnet") ||
    normalized.includes("haiku") ||
    normalized.includes("fable")
  ) {
    return "claude";
  }
  if (
    normalized.includes("codex") ||
    normalized.includes("openai") ||
    normalized.includes("chatgpt") ||
    normalized.includes("gpt") ||
    normalized.includes("astra") ||
    normalized.includes("terra") ||
    /(?:^|[-_/.\s])(sol|o1|o3|o4)(?:$|[-_/.\s])/.test(normalized)
  ) {
    return "codex";
  }
  if (
    normalized.includes("gemini") ||
    normalized.includes("antigravity") ||
    normalized.includes("google") ||
    normalized.includes("hydrogen") ||
    normalized.includes("helium") ||
    normalized.includes("neon") ||
    normalized.includes("carbon") ||
    normalized.includes("argon")
  ) {
    return "gemini";
  }
  return null;
}

const words = (text: string) =>
  text
    .toLowerCase()
    .split(/[\s_]+/)
    .filter((word) => word.length > 0);

/** Numbers in a model id, for "newest version wins": claude-opus-5-5 → [5, 5]. */
export const versionOf = (slug: string): ReadonlyArray<number> =>
  (slug.match(/\d+(?:\.\d+)?/g) ?? []).flatMap((part) => part.split(".").map(Number));

const compareVersionsDesc = (a: string, b: string) => {
  const va = versionOf(a);
  const vb = versionOf(b);
  for (let index = 0; index < Math.max(va.length, vb.length); index++) {
    const difference = (vb[index] ?? -1) - (va[index] ?? -1);
    if (difference !== 0) return difference;
  }
  return 0;
};

/**
 * The model a candidate means on one provider: an exact id first, else the newest model whose
 * id or name contains every word of `wanted`.
 */
export function matchModel(
  models: ReadonlyArray<ProviderModelInfo>,
  wanted: string,
): ProviderModelInfo | undefined {
  const exact = models.find((model) => model.slug.toLowerCase() === wanted.toLowerCase());
  if (exact !== undefined) return exact;
  const needles = words(wanted.replace(/-/g, " "));
  const matches = models.filter((model) => {
    const haystack = `${model.slug} ${model.name}`.toLowerCase();
    return needles.every((needle) => haystack.includes(needle));
  });
  return [...matches].sort((a, b) => compareVersionsDesc(a.slug, b.slug))[0];
}

/**
 * Provider instances a candidate's `provider` names. An alias word (`codex`, `claude`, ...) means
 * every account of that driver, even when the default account's instance id is the same word;
 * any other name pins the instance with that id, else matches a driver kind.
 */
export function matchProviders(
  providers: ReadonlyArray<ProviderSnapshot>,
  wanted: string,
): ReadonlyArray<ProviderSnapshot> {
  const aliasDrivers = PROVIDER_ALIASES[wanted.toLowerCase()];
  if (aliasDrivers === undefined) {
    const byInstance = providers.filter((provider) => provider.instanceId === wanted);
    if (byInstance.length > 0) return byInstance;
  }
  const drivers = new Set((aliasDrivers ?? [wanted]).map((driver) => driver.toLowerCase()));
  const byDriver = providers.filter((provider) => drivers.has(provider.driver.toLowerCase()));
  // The account named like the alias stays first, so it still wins ties on unknown usage.
  return [
    ...byDriver.filter((provider) => provider.instanceId === wanted),
    ...byDriver.filter((provider) => provider.instanceId !== wanted),
  ];
}

/** The model family an option belongs to: by model id or name, else by the account's driver. */
const familyOf = (provider: ProviderSnapshot, model: ProviderModelInfo) =>
  detectModelFamily(model.slug) ??
  detectModelFamily(model.name) ??
  detectModelFamily(provider.driver);

/** The effort choice closest to `wanted` that the model offers, preferring one step lower. */
export function pickEffort(choices: ReadonlyArray<string>, wanted: Effort): string | undefined {
  const lower = choices.map((choice) => choice.toLowerCase());
  if (lower.includes(wanted)) return choices[lower.indexOf(wanted)];
  const rank = EFFORT_ORDER.indexOf(wanted);
  for (let distance = 1; distance < EFFORT_ORDER.length; distance++) {
    for (const candidate of [EFFORT_ORDER[rank - distance], EFFORT_ORDER[rank + distance]]) {
      if (candidate !== undefined && lower.includes(candidate))
        return choices[lower.indexOf(candidate)];
    }
  }
  return undefined;
}

/** An undefined scope means the window applies to the entire account. */
export function usageWindowScope(
  window: Pick<ProviderUsageWindow, "id" | "label" | "modelIds" | "providerIds">,
): ((modelSlug: string) => boolean) | undefined {
  const { modelIds, providerIds } = window;
  if (modelIds !== undefined || providerIds !== undefined) {
    return (slug) =>
      (modelIds === undefined || modelIds.includes(slug)) &&
      (providerIds === undefined || providerIds.includes(slug.split("/")[0] ?? ""));
  }
  const id = window.id.toLowerCase();
  if (id.startsWith("gemini-") || /^gemini\b/iu.test(window.label)) {
    return (slug) => /gemini/iu.test(slug);
  }
  if (
    id.startsWith("claude-gpt") ||
    id.startsWith("3p-") ||
    /^claude\s*(?:and|&|\/)\s*gpt\b/iu.test(window.label)
  ) {
    return (slug) => /claude|gpt/iu.test(slug);
  }
  if (id.startsWith("go_")) return (slug) => slug.startsWith("opencode-go/");
  if (id.startsWith("seven_day_") && id !== "seven_day_overage_included") {
    const scope = id.slice("seven_day_".length);
    return (slug) =>
      slug
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, "_")
        .includes(scope);
  }
  return undefined;
}

// An unestimated window (e.g. <5% used right after reset) is not the constraint.
const minRemainingUsd = (windows: ReadonlyArray<ProviderUsageWindow>): number | undefined => {
  let min: number | undefined;
  for (const window of windows) {
    if (window.remainingUsd === undefined || !Number.isFinite(window.remainingUsd)) continue;
    if (min === undefined || window.remainingUsd < min) min = window.remainingUsd;
  }
  return min;
};

/**
 * Best remaining quota across the tier models Swarm can actually run on `provider`, so providers
 * with only model-scoped windows (such as Antigravity) still get an account-level USD/percent score.
 */
export function accountQuotaFor(
  provider: ProviderSnapshot,
  tiers: TierMap,
): {
  readonly remainingPercent: number | undefined;
  readonly remainingUsd: number | undefined;
  readonly exhausted: boolean;
} {
  const matchedSlugs = new Set<string>();
  for (const tier of TIER_ORDER) {
    for (const candidate of tiers[tier]) {
      if (matchProviders([provider], candidate.provider).length === 0) continue;
      const model = matchModel(provider.models, candidate.model);
      if (model !== undefined) matchedSlugs.add(model.slug);
    }
  }
  if (matchedSlugs.size > 0) {
    let bestPercent: number | undefined;
    let bestUsd: number | undefined;
    let anyAvailable = false;
    for (const slug of matchedSlugs) {
      const quota = remainingQuotaFor(provider, slug);
      if (quota.exhaustedResetAt !== undefined) continue;
      anyAvailable = true;
      if (
        quota.remainingPercent !== undefined &&
        (bestPercent === undefined || quota.remainingPercent > bestPercent)
      ) {
        bestPercent = quota.remainingPercent;
      }
      if (
        quota.remainingUsd !== undefined &&
        (bestUsd === undefined || quota.remainingUsd > bestUsd)
      ) {
        bestUsd = quota.remainingUsd;
      }
    }
    if (!anyAvailable) {
      return { remainingPercent: 0, remainingUsd: undefined, exhausted: true };
    }
    return { remainingPercent: bestPercent, remainingUsd: bestUsd, exhausted: false };
  }
  const windows = (provider.usageWindows ?? []).filter(
    (window) => usageWindowScope(window) === undefined,
  );
  if (windows.length > 0) {
    let minRemaining = Infinity;
    for (const window of windows) {
      if (window.remainingPercent < minRemaining) minRemaining = window.remainingPercent;
    }
    return {
      remainingPercent: minRemaining,
      remainingUsd: minRemaining <= 0 ? undefined : minRemainingUsd(windows),
      exhausted: minRemaining <= 0,
    };
  }
  if (provider.usageRemainingPercent !== undefined) {
    return {
      remainingPercent: provider.usageRemainingPercent,
      remainingUsd: undefined,
      exhausted: provider.usageRemainingPercent <= 0,
    };
  }
  return { remainingPercent: undefined, remainingUsd: undefined, exhausted: false };
}

/**
 * The accounts that may take a worker job on `tier`: all but the reserved ones, which join only for
 * `small`. When no other enabled account can run a tier model, reserved accounts count for every
 * tier, so a Codex-only setup still works.
 */
export function workerAccounts(
  providers: ReadonlyArray<ProviderSnapshot>,
  tiers: TierMap,
  tier?: Tier,
): ReadonlyArray<ProviderSnapshot> {
  const canRun = (provider: ProviderSnapshot, candidates: ReadonlyArray<Candidate>) =>
    provider.enabled &&
    candidates.some(
      (candidate) =>
        matchProviders([provider], candidate.provider).length > 0 &&
        matchModel(provider.models, candidate.model) !== undefined,
    );
  const workers = providers.filter(
    (provider) =>
      !RESERVED_DRIVERS.includes(provider.driver.toLowerCase()) ||
      (tier === "small" && canRun(provider, tiers.small)),
  );
  const candidates = TIER_ORDER.flatMap((name) => tiers[name]);
  return workers.some((provider) => canRun(provider, candidates)) ? workers : providers;
}

/**
 * Enabled accounts that are not limited or exhausted, best first. Scores each account by the best
 * tier model Swarm can run there, ranking by `remainingUsd` when every eligible account has one,
 * otherwise by `remainingPercent`.
 */
export function rankAccounts(
  providers: ReadonlyArray<ProviderSnapshot>,
  tiers: TierMap,
  limited?: ReadonlyMap<string, string>,
): ReadonlyArray<ProviderSnapshot> {
  const eligible = providers
    .filter((provider) => provider.enabled && !(limited?.has(provider.instanceId) ?? false))
    .map((provider) => ({ provider, quota: accountQuotaFor(provider, tiers) }))
    .filter((entry) => !entry.quota.exhausted);
  if (eligible.length <= 1) return eligible.map((entry) => entry.provider);
  const allHaveUsd = eligible.every((entry) => entry.quota.remainingUsd !== undefined);
  if (allHaveUsd) {
    return eligible
      .toSorted((a, b) => b.quota.remainingUsd! - a.quota.remainingUsd!)
      .map((entry) => entry.provider);
  }
  const hasKnownUsage = eligible.some((entry) => entry.quota.remainingPercent !== undefined);
  if (hasKnownUsage) {
    return eligible
      .toSorted((a, b) => (b.quota.remainingPercent ?? -1) - (a.quota.remainingPercent ?? -1))
      .map((entry) => entry.provider);
  }
  return eligible.map((entry) => entry.provider);
}

export function remainingQuotaFor(
  provider: ProviderSnapshot,
  modelSlug: string,
): {
  readonly remainingPercent: number | undefined;
  readonly remainingUsd: number | undefined;
  readonly exhaustedResetAt: string | undefined;
} {
  if (provider.usageWindows !== undefined && provider.usageWindows.length > 0) {
    const applicable = provider.usageWindows.filter(
      (window) => usageWindowScope(window)?.(modelSlug) ?? true,
    );
    if (applicable.length > 0) {
      let minRemaining = Infinity;
      let latestReset: string | undefined;
      for (const window of applicable) {
        if (window.remainingPercent < minRemaining) {
          minRemaining = window.remainingPercent;
        }
        if (window.remainingPercent <= 0 && window.resetsAt !== undefined) {
          if (latestReset === undefined || window.resetsAt > latestReset) {
            latestReset = window.resetsAt;
          }
        }
      }
      return {
        remainingPercent: minRemaining,
        remainingUsd: minRemaining <= 0 ? undefined : minRemainingUsd(applicable),
        exhaustedResetAt: minRemaining <= 0 ? (latestReset ?? "usage limit resets") : undefined,
      };
    }
  }
  if (provider.usageRemainingPercent !== undefined) {
    return {
      remainingPercent: provider.usageRemainingPercent,
      remainingUsd: undefined,
      exhaustedResetAt: provider.usageRemainingPercent <= 0 ? "usage limit resets" : undefined,
    };
  }
  return { remainingPercent: undefined, remainingUsd: undefined, exhaustedResetAt: undefined };
}

/** Pins can name an older installed version or a model outside the requested tier. */
export function selectedTier(
  tiers: TierMap,
  providers: ReadonlyArray<ProviderSnapshot>,
  selection: { readonly instanceId: string; readonly model: string },
  fallback: Tier,
): Tier {
  const provider = providers.find((p) => p.instanceId === selection.instanceId) ?? {
    instanceId: selection.instanceId,
    driver: selection.instanceId,
    enabled: true,
    models: [],
  };
  const model = provider.models.find((m) => m.slug === selection.model) ?? {
    slug: selection.model,
    name: selection.model,
  };
  const order = [fallback, ...TIER_ORDER.filter((tier) => tier !== fallback)];
  const matches = order.flatMap((tier) =>
    tiers[tier]
      .filter(
        (candidate) =>
          matchProviders([provider], candidate.provider).length > 0 &&
          matchModel([model], candidate.model) !== undefined,
      )
      .map((candidate) => ({
        tier,
        exact: candidate.model.toLowerCase() === model.slug.toLowerCase(),
      })),
  );
  return matches.find((match) => match.exact)?.tier ?? matches[0]?.tier ?? fallback;
}

const tierIndex = (tier: Tier) => TIER_ORDER.indexOf(tier);

/** The tier `escalate` steps above `tier`, stopping at the top one. */
export const escalateTier = (tier: Tier, escalate = 0): Tier =>
  TIER_ORDER[Math.min(tierIndex(tier) + Math.max(0, escalate), TIER_ORDER.length - 1)]!;

/** Tiers to try, in order: the target tier, higher ones, then lower ones. */
const tierWalk = (tier: Tier, escalate: number): ReadonlyArray<Tier> => {
  const cap = TIER_ORDER.length - 1;
  const start = tierIndex(escalateTier(tier, escalate));
  const walk: Array<Tier> = [];
  for (let index = start; index <= cap; index++) walk.push(TIER_ORDER[index]!);
  for (let index = start - 1; index >= 0; index--) walk.push(TIER_ORDER[index]!);
  return walk;
};

/**
 * Eligible models for a worker on `tier`, ordered best first using the same tier, usage-limit,
 * family/vendor avoidance and remaining-quota rules as `resolveTier`.
 */
export function resolveTierPool(input: ResolveInput): TierPoolResolution {
  const escalate = input.escalate ?? 0;
  const avoid = new Set((input.avoidDrivers ?? []).map((driver) => driver.toLowerCase()));
  const avoidFamilies = new Set<ModelFamily>(input.avoidFamilies ?? []);
  const tried: Array<string> = [];

  type Option = {
    tier: Tier;
    candidate: Candidate;
    provider: ProviderSnapshot;
    model: ProviderModelInfo;
    remainingPercent: number | undefined;
    remainingUsd: number | undefined;
  };
  const options: Array<Option> = [];
  const walk = tierWalk(input.tier, escalate);
  for (const tier of walk) {
    for (const candidate of input.tiers[tier]) {
      const providers = matchProviders(input.providers, candidate.provider);
      if (providers.length === 0) {
        tried.push(
          `${candidate.provider}/${candidate.model}: no ${candidate.provider} account is set up.`,
        );
        continue;
      }
      for (const provider of providers) {
        const label = `${provider.instanceId}/${candidate.model}`;
        if (!provider.enabled) {
          tried.push(`${label}: the account is turned off.`);
          continue;
        }
        const until = input.limited?.get(provider.instanceId);
        if (until !== undefined) {
          tried.push(`${label}: at its usage limit until ${until}.`);
          continue;
        }
        const model = matchModel(provider.models, candidate.model);
        if (model === undefined) {
          tried.push(`${label}: no installed model matches "${candidate.model}".`);
          continue;
        }
        const quota = remainingQuotaFor(provider, model.slug);
        if (quota.exhaustedResetAt !== undefined) {
          tried.push(`${label}: at its usage limit until ${quota.exhaustedResetAt}.`);
          continue;
        }
        options.push({
          tier,
          candidate,
          provider,
          model,
          remainingPercent: quota.remainingPercent,
          remainingUsd: quota.remainingUsd,
        });
      }
    }
  }

  if (options.length === 0) {
    return {
      ok: false,
      reason: `No signed-in account can run a ${input.tier} tier worker right now.`,
      tried,
    };
  }

  // A second family or vendor is worth having, but not at the cost of a weaker tier.
  const bestTier = options[0]!.tier;
  const bestTierOptions = options.filter((option) => option.tier === bestTier);
  const otherFamily = bestTierOptions.filter((option) => {
    const family = familyOf(option.provider, option.model);
    return family === null || !avoidFamilies.has(family);
  });
  const familyPool = otherFamily.length > 0 ? otherFamily : bestTierOptions;
  const nonAvoided = familyPool.filter(
    (option) => !avoid.has(option.provider.driver.toLowerCase()),
  );
  const pool = nonAvoided.length > 0 ? nonAvoided : familyPool;

  const allHaveUsd = pool.length > 0 && pool.every((option) => option.remainingUsd !== undefined);
  const hasKnownUsage = pool.some((option) => option.remainingPercent !== undefined);
  const ranked = allHaveUsd
    ? pool.toSorted((a, b) => b.remainingUsd! - a.remainingUsd!)
    : hasKnownUsage
      ? pool.toSorted((a, b) => (b.remainingPercent ?? -1) - (a.remainingPercent ?? -1))
      : pool;

  const seen = new Set<string>();
  const deduped: Array<Option> = [];
  for (const option of ranked) {
    const key = `${option.provider.instanceId}\0${option.model.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(option);
  }

  const chosen = deduped[0]!;
  const notes: Array<string> = [];
  const target = walk[0]!;
  if (chosen.tier !== target) {
    notes.push(
      tierIndex(chosen.tier) > tierIndex(target)
        ? `Ran on the ${chosen.tier} tier because no ${target} model was available.`
        : `Ran on the ${chosen.tier} tier, below the ${target} tier it asked for, because nothing at or above it was available.`,
    );
  }
  const chosenFamily = familyOf(chosen.provider, chosen.model);
  if (chosenFamily !== null && avoidFamilies.has(chosenFamily)) {
    notes.push(
      `Same model family as the work it checks (${chosenFamily}): no other family has quota at this tier, so it is a fresh session rather than a second family.`,
    );
  } else if (nonAvoided.length === 0 && avoid.size > 0 && avoidFamilies.size === 0) {
    notes.push(
      `Same vendor as the work it checks (${chosen.provider.driver}): no other vendor's account is available, so it is a fresh session rather than a second vendor.`,
    );
  }
  const skippedLimited = tried.filter((line) => line.includes("usage limit"));
  if (skippedLimited.length > 0) notes.push(`Skipped: ${skippedLimited.join(" ")}`);
  if (allHaveUsd) {
    notes.push("Ranked by remaining USD.");
  } else if (hasKnownUsage) {
    notes.push("Ranked by remaining percent.");
  }

  const toResolved = (option: Option): EligibleTierOption => {
    const effort = option.candidate.effort;
    const selections: Array<OptionSelection> = [];
    if (effort !== undefined && option.model.reasoning !== undefined) {
      const value = pickEffort(option.model.reasoning.choices, effort);
      if (value !== undefined) selections.push({ id: option.model.reasoning.id, value });
    }
    for (const [id, value] of Object.entries(option.candidate.options ?? {})) {
      if (!selections.some((selection) => selection.id === id)) selections.push({ id, value });
    }
    return {
      tier: option.tier,
      candidate: option.candidate,
      selection: {
        instanceId: option.provider.instanceId,
        driver: option.provider.driver,
        model: option.model.slug,
        options: selections,
      },
      remainingPercent: option.remainingPercent,
      remainingUsd: option.remainingUsd,
    };
  };

  return { ok: true, options: deduped.map(toResolved), notes };
}

/**
 * Pick the model for a worker on `tier` across every signed-in account; skips accounts at their
 * usage limit; prefers a model family other than `avoidFamilies`, then a vendor other than
 * `avoidDrivers`, but takes the same family or vendor rather than nothing.
 */
export function resolveTier(input: ResolveInput): Resolution {
  const pool = resolveTierPool(input);
  if (!pool.ok) return pool;
  const chosen = pool.options[0]!;
  return {
    ok: true,
    tier: chosen.tier,
    candidate: chosen.candidate,
    selection: chosen.selection,
    notes: pool.notes,
  };
}
