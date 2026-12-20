import * as Schema from "effect/Schema";

/**
 * Model tiers. A Swarm worker names a tier, and the tier map turns it into an ordered list of
 * candidate models across every provider the user has signed in to.
 */
export const Tier = Schema.Literals(["small", "mid", "frontier"]);
export type Tier = typeof Tier.Type;

export const TIER_ORDER: ReadonlyArray<Tier> = ["small", "mid", "frontier"];

export const Effort = Schema.Literals(["low", "medium", "high", "xhigh", "max"]);
export type Effort = typeof Effort.Type;

export const EFFORT_ORDER: ReadonlyArray<Effort> = ["low", "medium", "high", "xhigh", "max"];

/** Big-3 model families, for steering a second opinion to another family. */
export const ModelFamily = Schema.Literals(["claude", "codex", "gemini"]);
export type ModelFamily = typeof ModelFamily.Type;

/**
 * One model to try. `provider` matches a provider instance id (for example a second Claude
 * account named `claude-work`) or a driver kind (`claude`, `codex`, `antigravity`, ...), so one
 * candidate can cover several accounts. `model` is an exact model id, or words that must all
 * appear in the id or name (`opus`, `gpt 6 astra`); the newest matching version wins.
 */
export interface Candidate {
  readonly provider: string;
  readonly model: string;
  readonly effort?: Effort | undefined;
  /** Raw provider options, passed through as given (ids depend on the provider). */
  readonly options?: Readonly<Record<string, string | boolean>> | undefined;
}

export interface TierMap {
  readonly small: ReadonlyArray<Candidate>;
  readonly mid: ReadonlyArray<Candidate>;
  readonly frontier: ReadonlyArray<Candidate>;
}
