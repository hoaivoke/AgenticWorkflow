import type { TierMap } from "./schema.ts";

/**
 * Default tier map, December 2026 line-ups. Each tier lists one model per vendor so a worker
 * can fall over to another subscription when one hits its usage limit. Model words match
 * the newest installed version (`astra` picks `gpt-6.3-astra` over `gpt-6.2-astra`).
 */
export const BUILTIN_TIERS: TierMap = {
  // Light research and small tasks.
  small: [
    { provider: "codex", model: "sol", effort: "medium" },
    { provider: "antigravity", model: "helium", effort: "high" },
    { provider: "claude", model: "sonnet", effort: "medium" },
  ],
  // Normal work.
  mid: [
    { provider: "antigravity", model: "helium", effort: "xhigh" },
    { provider: "claude", model: "opus", effort: "medium" },
  ],
  // Heavy-duty work.
  frontier: [
    { provider: "codex", model: "astra", effort: "medium" },
    { provider: "antigravity", model: "neon", effort: "high" },
    { provider: "claude", model: "opus", effort: "high" },
  ],
};

/** Drivers kept for coordinating and code review. The only worker jobs they take are `small` ones. */
export const RESERVED_DRIVERS: ReadonlyArray<string> = ["codex"];

/** Words a candidate's `provider` may use for a driver kind. */
export const PROVIDER_ALIASES: Readonly<Record<string, ReadonlyArray<string>>> = {
  claude: ["claudeAgent", "claude", "claudeCode"],
  anthropic: ["claudeAgent", "claude", "claudeCode"],
  codex: ["codex"],
  openai: ["codex"],
  antigravity: ["antigravity"],
  gemini: ["antigravity"],
  google: ["antigravity"],
};
