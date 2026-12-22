import { describe, expect, it } from "@effect/vitest";

import {
  detectModelFamily,
  matchModel,
  pickEffort,
  rankAccounts,
  remainingQuotaFor,
  resolveTier,
  resolveTierPool,
  selectedTier,
  versionOf,
  type ProviderSnapshot,
} from "./router.ts";
import { BUILTIN_TIERS } from "./tiers.ts";

const reasoning = (id: string) => ({ id, choices: ["low", "medium", "high", "xhigh"] });

const claude: ProviderSnapshot = {
  instanceId: "claudeAgent",
  driver: "claudeAgent",
  enabled: true,
  models: [
    { slug: "claude-opus-4-6", name: "Claude Opus 4.6", reasoning: reasoning("effort") },
    { slug: "claude-opus-5-5", name: "Claude Opus 5.5", reasoning: reasoning("effort") },
    { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoning: reasoning("effort") },
  ],
};
const claudeWork: ProviderSnapshot = { ...claude, instanceId: "claude-work" };
const codex: ProviderSnapshot = {
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  models: [
    { slug: "gpt-6.2-astra", name: "GPT-6.2 Astra", reasoning: reasoning("reasoningEffort") },
    { slug: "gpt-6.3-astra", name: "GPT-6.3 Astra", reasoning: reasoning("reasoningEffort") },
    { slug: "gpt-6.1-sol", name: "GPT-6.1 Sol", reasoning: reasoning("reasoningEffort") },
    { slug: "gpt-6.2-sol", name: "GPT-6.2 Sol", reasoning: reasoning("reasoningEffort") },
  ],
};
const antigravity: ProviderSnapshot = {
  instanceId: "antigravity",
  driver: "antigravity",
  enabled: true,
  models: [
    { slug: "gemini-helium", name: "Gemini Helium", reasoning: reasoning("thinkingLevel") },
    { slug: "gemini-4-neon", name: "Gemini 4 Neon", reasoning: reasoning("thinkingLevel") },
  ],
};

const tiers = BUILTIN_TIERS;
const all = [claude, codex, antigravity];
const later = "2026-12-25T03:00:00Z";

describe("matchModel", () => {
  it("prefers an exact id, else the newest version containing the words", () => {
    expect(matchModel(claude.models, "claude-opus-4-6")?.slug).toBe("claude-opus-4-6");
    expect(matchModel(claude.models, "opus")?.slug).toBe("claude-opus-5-5");
    expect(matchModel(codex.models, "astra")?.slug).toBe("gpt-6.3-astra");
    expect(matchModel(codex.models, "gpt 6.1 sol")?.slug).toBe("gpt-6.1-sol");
    expect(matchModel(codex.models, "haiku")).toBeUndefined();
  });

  it("reads versions from ids", () => {
    expect(versionOf("claude-opus-5-5")).toEqual([5, 5]);
    expect(versionOf("gpt-6.2-astra")).toEqual([6, 2]);
  });
});

describe("pickEffort", () => {
  it("takes the wanted level, else the nearest, lower first", () => {
    expect(pickEffort(["low", "medium", "high"], "high")).toBe("high");
    expect(pickEffort(["low", "medium"], "high")).toBe("medium");
    expect(pickEffort(["high", "max"], "low")).toBe("high");
    expect(pickEffort([], "high")).toBeUndefined();
  });
});

describe("resolveTier", () => {
  it("runs light work on Sol, Helium or Sonnet, normal work on Helium or Opus, heavy work on Astra, Neon or Opus high", () => {
    const pick = (tier: "small" | "mid" | "frontier", providers = all) => {
      const result = resolveTier({ tiers, tier, providers });
      return result.ok ? [result.selection.model, result.selection.options[0]?.value] : null;
    };
    expect(pick("small")).toEqual(["gpt-6.2-sol", "medium"]);
    expect(pick("small", [antigravity])).toEqual(["gemini-helium", "high"]);
    expect(pick("small", [claude])).toEqual(["claude-sonnet-5-5", "medium"]);
    expect(pick("mid")).toEqual(["gemini-helium", "xhigh"]);
    expect(pick("mid", [claude])).toEqual(["claude-opus-5-5", "medium"]);
    expect(pick("frontier")).toEqual(["gpt-6.3-astra", "medium"]);
    expect(pick("frontier", [antigravity])).toEqual(["gemini-4-neon", "high"]);
    expect(pick("frontier", [claude])).toEqual(["claude-opus-5-5", "high"]);
  });

  it("falls over to another vendor in the tier when an account is at its usage limit", () => {
    const limited = new Map([["codex", later]]);
    const result = resolveTier({ tiers, tier: "small", providers: all, limited });
    expect(result.ok && result.selection.model).toBe("gemini-helium");
    expect(result.ok && result.notes.join(" ")).toContain("usage limit");
  });

  it("prefers the account with the most remaining usage in the same tier", () => {
    const result = resolveTier({
      tiers,
      tier: "frontier",
      providers: [
        { ...claude, usageRemainingPercent: 85 },
        { ...codex, usageRemainingPercent: 25 },
        { ...antigravity, usageRemainingPercent: 64 },
      ],
    });
    expect(result.ok && result.selection.model).toBe("claude-opus-5-5");
    expect(result.ok && result.notes.join(" ")).toContain("remaining percent");
  });

  it("ranks by remainingUsd when every option in the pool has one, else falls back to percent", () => {
    const withUsd = resolveTierPool({
      tiers,
      tier: "frontier",
      providers: [
        {
          ...claude,
          usageWindows: [
            { id: "session", label: "5h", remainingPercent: 90, remainingUsd: 12 },
            { id: "weekly", label: "7d", remainingPercent: 80, remainingUsd: 40 },
          ],
        },
        {
          ...codex,
          usageWindows: [
            { id: "primary", label: "Weekly", remainingPercent: 40, remainingUsd: 80 },
          ],
        },
      ],
    });
    expect(withUsd.ok).toBe(true);
    if (!withUsd.ok) return;
    expect(withUsd.options.map((o) => [o.selection.instanceId, o.remainingUsd])).toEqual([
      ["codex", 80],
      ["claudeAgent", 12],
    ]);
    expect(withUsd.notes.join(" ")).toContain("remaining USD");

    const partialUsd = resolveTierPool({
      tiers,
      tier: "frontier",
      providers: [
        {
          ...claude,
          usageWindows: [{ id: "session", label: "5h", remainingPercent: 90 }],
        },
        {
          ...codex,
          usageWindows: [
            { id: "primary", label: "Weekly", remainingPercent: 40, remainingUsd: 80 },
          ],
        },
      ],
    });
    expect(partialUsd.ok).toBe(true);
    if (!partialUsd.ok) return;
    expect(partialUsd.options.map((o) => o.selection.instanceId)).toEqual(["claudeAgent", "codex"]);
    expect(partialUsd.notes.join(" ")).toContain("remaining percent");
  });

  it("keeps the estimated weekly USD when a fresh session window has no estimate yet", () => {
    const quota = remainingQuotaFor(
      {
        ...claude,
        usageWindows: [
          { id: "five_hour", label: "5h", remainingPercent: 98 },
          { id: "seven_day", label: "7d", remainingPercent: 55, remainingUsd: 42 },
        ],
      },
      "claude-opus-5-5",
    );
    expect(quota.remainingPercent).toBe(55);
    expect(quota.remainingUsd).toBe(42);
    expect(quota.exhaustedResetAt).toBeUndefined();
  });

  it.each(["claude-gpt-weekly", "3p-weekly", "weekly"])(
    "keeps Gemini available when Antigravity's Claude and GPT bucket exhausts %s",
    (id) => {
      const agMixed: ProviderSnapshot = {
        ...antigravity,
        usageWindows: [
          { id: "gemini-weekly", label: "Gemini · Weekly", remainingPercent: 90 },
          {
            id,
            label: id === "weekly" ? "Claude and GPT models · Weekly" : "Weekly",
            remainingPercent: 0,
            resetsAt: later,
          },
        ],
      };
      const result = resolveTier({
        tiers,
        tier: "mid",
        providers: [{ ...claude, usageRemainingPercent: 20 }, agMixed],
      });
      expect(result.ok && result.selection.model).toBe("gemini-helium");
    },
  );

  it("tries a second account of the same vendor before another vendor", () => {
    const result = resolveTier({
      tiers,
      tier: "mid",
      providers: [claude, claudeWork],
      limited: new Map([["claudeAgent", later]]),
    });
    expect(result.ok && result.selection.instanceId).toBe("claude-work");
  });

  it("prefers another model family for a second opinion, even through the same vendor", () => {
    const agWithClaude: ProviderSnapshot = {
      ...antigravity,
      models: [{ slug: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" }],
    };
    const other = resolveTier({
      tiers,
      tier: "frontier",
      providers: all,
      avoidFamilies: ["codex"],
    });
    expect(other.ok && other.selection.model).toBe("gemini-4-neon");

    const onlyClaude = resolveTier({
      tiers,
      tier: "mid",
      providers: [claude, agWithClaude],
      avoidDrivers: ["claudeAgent"],
      avoidFamilies: ["claude"],
    });
    expect(onlyClaude.ok && onlyClaude.selection.model).toBe("claude-opus-5-5");
    expect(onlyClaude.ok && onlyClaude.notes.join(" ")).toContain("Same model family");
  });

  it("escalates one tier on request, capped at frontier", () => {
    const up = resolveTier({ tiers, tier: "small", providers: all, escalate: 1 });
    expect(up.ok && up.tier).toBe("mid");
    const capped = resolveTier({ tiers, tier: "mid", providers: all, escalate: 5 });
    expect(capped.ok && capped.tier).toBe("frontier");
  });

  it("climbs a tier when its own tier has nothing, and says so", () => {
    const neonOnly = { ...antigravity, models: antigravity.models.slice(1) };
    const result = resolveTier({ tiers, tier: "small", providers: [neonOnly] });
    expect(result.ok && result.selection.model).toBe("gemini-4-neon");
    expect(result.ok && result.notes[0]).toContain("frontier tier");
  });

  it("explains when nothing can run", () => {
    const result = resolveTier({ tiers, tier: "mid", providers: [{ ...claude, enabled: false }] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.tried.join(" ")).toContain("turned off");
  });
});

describe("selectedTier", () => {
  it("finds the tier a pinned model belongs to, preferring the fallback when it is in several", () => {
    const opus = { instanceId: "claudeAgent", model: "claude-opus-5-5" };
    expect(selectedTier(tiers, all, opus, "frontier")).toBe("frontier");
    expect(selectedTier(tiers, all, opus, "mid")).toBe("mid");
    expect(selectedTier(tiers, all, { instanceId: "codex", model: "gpt-6.2-sol" }, "mid")).toBe(
      "small",
    );
  });
});

describe("rankAccounts", () => {
  it("excludes disabled, limited and exhausted accounts and ranks by tier-model USD else percent", () => {
    const byUsd = rankAccounts(
      [
        {
          ...claude,
          usageWindows: [
            { id: "five_hour", label: "5h", remainingPercent: 90, remainingUsd: 15 },
            { id: "seven_day_opus", label: "Opus", remainingPercent: 50, remainingUsd: 2 },
          ],
        },
        {
          ...codex,
          usageWindows: [
            { id: "primary", label: "Weekly", remainingPercent: 30, remainingUsd: 60 },
          ],
        },
        { ...antigravity, enabled: false },
        { ...claudeWork, usageRemainingPercent: 0 },
      ],
      tiers,
      new Map([["other", later]]),
    );
    expect(byUsd.map((p) => p.instanceId)).toEqual(["codex", "claudeAgent"]);

    const byPercent = rankAccounts(
      [
        {
          ...claude,
          usageWindows: [{ id: "five_hour", label: "5h", remainingPercent: 80 }],
        },
        {
          ...codex,
          usageWindows: [
            { id: "primary", label: "Weekly", remainingPercent: 30, remainingUsd: 60 },
          ],
        },
        {
          ...antigravity,
          usageWindows: [{ id: "weekly", label: "Weekly", remainingPercent: 95 }],
        },
      ],
      tiers,
      new Map([["antigravity", later]]),
    );
    expect(byPercent.map((p) => p.instanceId)).toEqual(["claudeAgent", "codex"]);
  });

  it("ranks an Antigravity-style account with only gemini- and 3p- scoped windows by USD", () => {
    const agScoped: ProviderSnapshot = {
      ...antigravity,
      usageWindows: [
        { id: "gemini-weekly", label: "Gemini · Weekly", remainingPercent: 60, remainingUsd: 120 },
        { id: "3p-weekly", label: "Claude & GPT · Weekly", remainingPercent: 0, resetsAt: later },
      ],
    };
    const ranked = rankAccounts(
      [
        {
          ...claude,
          usageWindows: [
            { id: "five_hour", label: "5h", remainingPercent: 98 },
            { id: "seven_day", label: "7d", remainingPercent: 80, remainingUsd: 45 },
          ],
        },
        {
          ...codex,
          usageWindows: [
            { id: "primary", label: "5h", remainingPercent: 99 },
            { id: "secondary", label: "Weekly", remainingPercent: 50, remainingUsd: 70 },
          ],
        },
        agScoped,
      ],
      tiers,
    );
    expect(ranked.map((p) => p.instanceId)).toEqual(["antigravity", "codex", "claudeAgent"]);
  });
});

describe("detectModelFamily", () => {
  it("maps drivers, instance ids and model slugs to Big-3 families", () => {
    expect(detectModelFamily("claudeAgent")).toBe("claude");
    expect(detectModelFamily("claude-opus-5-5")).toBe("claude");
    expect(detectModelFamily("gpt-6.2-sol")).toBe("codex");
    expect(detectModelFamily("gpt-6.3-astra")).toBe("codex");
    expect(detectModelFamily("gemini-helium")).toBe("gemini");
    expect(detectModelFamily("antigravity")).toBe("gemini");
    expect(detectModelFamily("cursor")).toBeNull();
  });
});
