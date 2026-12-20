import { describe, expect, it } from "@effect/vitest";

import { detectModelFamily, matchSkillsForRole } from "./builtin/skills.ts";
import { loadPipelineConfig, serializeRoleYaml } from "./load.ts";
import {
  BUG_REPRO_GUIDANCE,
  renderPipeline,
  renderPipelineList,
  renderRoleBrief,
  renderRoles,
} from "./render.ts";
import { matchModel, pickEffort, resolveRole, versionOf, type ProviderSnapshot } from "./router.ts";

const reasoning = (id: string) => ({ id, choices: ["low", "medium", "high", "xhigh"] });

const claude: ProviderSnapshot = {
  instanceId: "claudeAgent",
  driver: "claudeAgent",
  enabled: true,
  models: [
    { slug: "claude-opus-4-6", name: "Claude Opus 4.6", reasoning: reasoning("effort") },
    { slug: "claude-opus-5-5", name: "Claude Opus 5.5", reasoning: reasoning("effort") },
    { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoning: reasoning("effort") },
    {
      slug: "claude-haiku-5-5",
      name: "Claude Haiku 5.5",
      reasoning: { id: "effort", choices: ["low", "medium"] },
    },
  ],
};
const claudeWork: ProviderSnapshot = { ...claude, instanceId: "claude-work" };
const codex: ProviderSnapshot = {
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  models: [
    { slug: "gpt-6.2-astra", name: "GPT-6.2 Astra", reasoning: reasoning("reasoningEffort") },
    { slug: "gpt-6.1-sol", name: "GPT-6.1 Sol", reasoning: reasoning("reasoningEffort") },
    { slug: "gpt-6.2-sol", name: "GPT-6.2 Sol", reasoning: reasoning("reasoningEffort") },
    { slug: "gpt-6.1-terra", name: "GPT-6.1 Terra" },
  ],
};
const antigravity: ProviderSnapshot = {
  instanceId: "antigravity",
  driver: "antigravity",
  enabled: true,
  models: [
    { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    { slug: "gemini-4-neon", name: "Gemini 4 Neon" },
    { slug: "gemini-4-carbon", name: "Gemini 4 Carbon" },
  ],
};

const { config } = loadPipelineConfig([]);
const all = [claude, codex, antigravity];

describe("matchModel", () => {
  it("prefers an exact id, else the newest version containing the words", () => {
    expect(matchModel(claude.models, "claude-opus-4-6")?.slug).toBe("claude-opus-4-6");
    expect(matchModel(claude.models, "opus")?.slug).toBe("claude-opus-5-5");
    expect(matchModel(codex.models, "sol")?.slug).toBe("gpt-6.2-sol");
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

describe("resolveRole", () => {
  it("runs a role on its tier's first available model, with its effort option", () => {
    const result = resolveRole({ config, role: "builder", providers: all });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tier).toBe("mid");
    expect(result.selection).toEqual({
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      model: "claude-sonnet-5-5",
      options: [{ id: "effort", value: "high" }],
    });
    expect(result.notes).toEqual([]);
  });

  it("maps effort onto each provider's own option id", () => {
    const result = resolveRole({ config, role: "builder", providers: [codex] });
    expect(result.ok && result.selection.options).toEqual([
      { id: "reasoningEffort", value: "high" },
    ]);
  });

  it("uses small models for small roles and clamps effort to what the model offers", () => {
    const result = resolveRole({ config, role: "triage", providers: all });
    expect(result.ok && result.selection.model).toBe("claude-haiku-5-5");
    expect(result.ok && result.selection.options).toEqual([{ id: "effort", value: "medium" }]);
  });

  it("falls over to another vendor when an account is at its usage limit", () => {
    const limited = new Map([["claudeAgent", "2026-11-25T03:00:00Z"]]);
    const result = resolveRole({ config, role: "builder", providers: all, limited });
    expect(result.ok && result.selection.model).toBe("gpt-6.2-sol");
    expect(result.ok && result.notes.join(" ")).toContain("usage limit");
  });

  it("falls over to antigravity across tiers when both claude and codex are out of usage", () => {
    const limited = new Map([
      ["claudeAgent", "2026-11-25T03:00:00Z"],
      ["codex", "2026-11-25T03:00:00Z"],
    ]);
    const light = resolveRole({ config, role: "triage", providers: all, limited });
    expect(light.ok && light.selection.model).toBe("gemini-4-hydrogen");
    const mid = resolveRole({ config, role: "builder", providers: all, limited });
    expect(mid.ok && mid.selection.model).toBe("gemini-4-neon");
    const heavy = resolveRole({ config, role: "architect", providers: all, limited });
    expect(heavy.ok && heavy.selection.model).toBe("gemini-4-carbon");
    const noCarbon = [
      claude,
      codex,
      { ...antigravity, models: antigravity.models.filter((m) => !m.slug.includes("carbon")) },
    ];
    const heavyNeon = resolveRole({ config, role: "architect", providers: noCarbon, limited });
    expect(heavyNeon.ok && heavyNeon.selection.model).toBe("gemini-4-neon");
    const fableClaude: ProviderSnapshot = {
      ...claude,
      models: [
        { slug: "claude-fable-5-2", name: "Claude Fable 5.2", reasoning: reasoning("effort") },
      ],
    };
    const heavyFable = resolveRole({ config, role: "architect", providers: [fableClaude] });
    expect(heavyFable.ok && heavyFable.selection.model).toBe("claude-fable-5-2");
  });

  it("falls over from direct Claude to Antigravity-hosted Sonnet and Opus before other vendors, never gpt-oss", () => {
    const agWithClaude: ProviderSnapshot = {
      ...antigravity,
      models: [
        ...antigravity.models,
        { slug: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
        { slug: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
        { slug: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" },
      ],
    };
    const claudeLimited = new Map([["claudeAgent", "2026-11-25T03:00:00Z"]]);
    const mid = resolveRole({
      config,
      role: "builder",
      providers: [claude, codex, agWithClaude],
      limited: claudeLimited,
    });
    expect(mid.ok && mid.selection.instanceId).toBe("antigravity");
    expect(mid.ok && mid.selection.model).toBe("claude-sonnet-5-5-high");

    const heavy = resolveRole({
      config,
      role: "architect",
      providers: [claude, codex, agWithClaude],
      limited: claudeLimited,
    });
    expect(heavy.ok && heavy.selection.instanceId).toBe("antigravity");
    expect(heavy.ok && heavy.selection.model).toBe("claude-opus-5-5-high");

    const onlyGptOss: ProviderSnapshot = {
      ...antigravity,
      models: [{ slug: "gpt-oss-120b-medium", name: "GPT-OSS 120B (Medium)" }],
    };
    const none = resolveRole({ config, role: "builder", providers: [onlyGptOss] });
    expect(none.ok).toBe(false);
  });

  it("prefers the provider with the most remaining usage in the same tier", () => {
    const providersWithUsage: ReadonlyArray<ProviderSnapshot> = [
      { ...claude, usageRemainingPercent: 25 },
      { ...codex, usageRemainingPercent: 85 },
      { ...antigravity, usageRemainingPercent: 64 },
    ];
    const result = resolveRole({ config, role: "builder", providers: providersWithUsage });
    expect(result.ok && result.selection.instanceId).toBe("codex");
    expect(result.ok && result.selection.model).toBe("gpt-6.2-sol");

    const geminiMostRemaining: ReadonlyArray<ProviderSnapshot> = [
      { ...claude, usageRemainingPercent: 20 },
      { ...codex, usageRemainingPercent: 40 },
      { ...antigravity, usageRemainingPercent: 90 },
    ];
    const geminiResult = resolveRole({ config, role: "builder", providers: geminiMostRemaining });
    expect(geminiResult.ok && geminiResult.selection.instanceId).toBe("antigravity");
    expect(geminiResult.ok && geminiResult.selection.model).toBe("gemini-4-neon");
  });

  it.each(["claude-gpt-weekly", "3p-weekly", "weekly"])(
    "keeps Gemini available when Antigravity Claude exhausts %s",
    (id) => {
      const agMixed: ProviderSnapshot = {
        ...antigravity,
        models: [
          ...antigravity.models,
          { slug: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
        ],
        usageWindows: [
          { id: "gemini-weekly", label: "Gemini · Weekly", remainingPercent: 90 },
          { id: "gemini-5h", label: "Gemini · 5-hour", remainingPercent: 64 },
          {
            id,
            label: id === "weekly" ? "Claude and GPT models · Weekly" : "Weekly",
            remainingPercent: 0,
            resetsAt: "2026-12-05T04:37:00.000Z",
          },
        ],
      };
      const providersMixed: ReadonlyArray<ProviderSnapshot> = [
        { ...claude, usageRemainingPercent: 20 },
        { ...codex, usageRemainingPercent: 30 },
        agMixed,
      ];
      const result = resolveRole({ config, role: "builder", providers: providersMixed });
      expect(result.ok && result.selection.instanceId).toBe("antigravity");
      expect(result.ok && result.selection.model).toBe("gemini-4-neon");
      expect(result.ok && result.notes.join(" ")).toContain("usage limit");
    },
  );

  it("keeps explicit role candidate pins unless the pinned model is exhausted", () => {
    const providersWithUsage: ReadonlyArray<ProviderSnapshot> = [
      { ...claude, usageRemainingPercent: 95 },
      { ...codex, usageRemainingPercent: 90 },
      { ...antigravity, usageRemainingPercent: 50 },
    ];
    const pinned = resolveRole({ config, role: "ui-builder", providers: providersWithUsage });
    expect(pinned.ok && pinned.selection.instanceId).toBe("antigravity");
    expect(pinned.ok && pinned.selection.model).toBe("gemini-4-neon");

    const exhaustedPin: ReadonlyArray<ProviderSnapshot> = [
      { ...claude, usageRemainingPercent: 40 },
      { ...codex, usageRemainingPercent: 80 },
      { ...antigravity, usageRemainingPercent: 0 },
    ];
    const failover = resolveRole({ config, role: "ui-builder", providers: exhaustedPin });
    expect(failover.ok && failover.selection.instanceId).toBe("codex");
    expect(failover.ok && failover.selection.model).toBe("gpt-6.2-sol");
  });

  it("tries a second account of the same vendor first", () => {
    const limited = new Map([["claudeAgent", "2026-11-25T03:00:00Z"]]);
    const result = resolveRole({
      config,
      role: "builder",
      providers: [claude, claudeWork, codex],
      limited,
    });
    expect(result.ok && result.selection.instanceId).toBe("claude-work");
  });

  it("spreads an alias over every account of its driver, but keeps a named account pinned", () => {
    const codexSecond: ProviderSnapshot = { ...codex, instanceId: "codex-work" };
    const agSecond: ProviderSnapshot = { ...antigravity, instanceId: "antigravity-2" };
    const result = resolveRole({
      config,
      role: "builder",
      providers: [
        { ...codex, usageRemainingPercent: 0 },
        { ...codexSecond, usageRemainingPercent: 90 },
      ],
    });
    expect(result.ok && result.selection.instanceId).toBe("codex-work");

    const triage = resolveRole({
      config,
      role: "triage",
      providers: [
        { ...antigravity, usageRemainingPercent: 0 },
        { ...agSecond, usageRemainingPercent: 90 },
      ],
    });
    expect(triage.ok && triage.selection.instanceId).toBe("antigravity-2");

    // A candidate naming one account stays pinned to it.
    const { config: pinned } = loadPipelineConfig([
      { path: "tiers.yaml", text: "mid:\n  - provider: codex-work\n    model: sol\n" },
      {
        path: "roles/pinned.yaml",
        text: "tier: mid\ndescription: pinned\ninstructions: Build.\ncandidates:\n  - provider: codex-work\n    model: astra\n",
      },
    ]);
    const providers = [
      { ...codex, usageRemainingPercent: 95 },
      { ...codexSecond, usageRemainingPercent: 10 },
    ];
    const tier = resolveRole({ config: pinned, role: "builder", providers });
    expect(tier.ok && tier.selection.instanceId).toBe("codex-work");
    const role = resolveRole({ config: pinned, role: "pinned", providers });
    expect(role.ok && role.selection).toMatchObject({
      instanceId: "codex-work",
      model: "gpt-6.2-astra",
    });
  });

  it("prefers a reviewer from another model family, even through the same vendor", () => {
    const agWithClaude: ProviderSnapshot = {
      ...antigravity,
      models: [
        ...antigravity.models,
        { slug: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
      ],
    };
    const result = resolveRole({
      config,
      role: "reviewer",
      providers: [claude, agWithClaude],
      avoidDrivers: ["claudeAgent"],
      avoidFamilies: ["claude"],
    });
    expect(result.ok && result.selection.model).toBe("gemini-4-neon");
    expect(result.ok && result.notes).toEqual([]);

    const onlyClaude = resolveRole({
      config,
      role: "reviewer",
      providers: [claude, { ...agWithClaude, models: [agWithClaude.models[3]!] }],
      avoidDrivers: ["claudeAgent"],
      avoidFamilies: ["claude"],
    });
    expect(onlyClaude.ok && onlyClaude.selection.model).toBe("claude-sonnet-5-5-high");
    expect(onlyClaude.ok && onlyClaude.notes.join(" ")).toContain("Same model family");
  });

  it("picks another vendor for independent review, at the same tier", () => {
    const result = resolveRole({
      config,
      role: "reviewer",
      providers: all,
      avoidDrivers: ["claudeAgent"],
    });
    expect(result.ok && result.selection.instanceId).toBe("codex");
    expect(result.ok && result.tier).toBe("mid");
  });

  it("keeps the tier rather than switching vendor when only a weaker tier differs", () => {
    const onlyClaudeMid = [claude, { ...antigravity, models: [antigravity.models[0]!] }];
    const result = resolveRole({
      config,
      role: "reviewer",
      providers: onlyClaudeMid,
      avoidDrivers: ["claudeAgent"],
    });
    expect(result.ok && result.selection.model).toBe("claude-sonnet-5-5");
    expect(result.ok && result.notes.join(" ")).toContain("Same vendor");
  });

  it("escalates one tier on request, up to the role's cap", () => {
    const up = resolveRole({ config, role: "builder", providers: all, escalate: 1 });
    expect(up.ok && up.selection.model).toBe("claude-opus-5-5");
    const capped = resolveRole({ config, role: "gatekeeper", providers: all, escalate: 2 });
    expect(capped.ok && capped.tier).toBe("small");
  });

  it("climbs a tier when its own tier has nothing, and says so", () => {
    const noMid = [
      { ...claude, models: claude.models.filter((model) => !model.slug.includes("sonnet")) },
    ];
    const result = resolveRole({ config, role: "builder", providers: noMid });
    expect(result.ok && result.selection.model).toBe("claude-opus-5-5");
    expect(result.ok && result.notes[0]).toContain("frontier tier");
  });

  it("orders image-reading models first for multimodal roles", () => {
    const result = resolveRole({ config, role: "ui-builder", providers: all });
    expect(result.ok && result.selection.model).toBe("gemini-4-neon");
  });

  it("explains when nothing can run", () => {
    const result = resolveRole({
      config,
      role: "builder",
      providers: [{ ...claude, enabled: false }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.tried.join(" ")).toContain("turned off");
    expect(resolveRole({ config, role: "nope", providers: all }).ok).toBe(false);
  });
});

describe("loadPipelineConfig", () => {
  it("ships consistent built-ins", () => {
    expect(loadPipelineConfig([]).problems.join(" | ")).toBe("");
    expect([...config.pipelines.keys()]).toContain("feature");
  });

  it("lets a project override tiers, roles and pipelines", () => {
    const { config: custom, problems } = loadPipelineConfig([
      { path: "tiers.yaml", text: "mid:\n  - { provider: codex, model: sol, effort: medium }\n" },
      {
        path: "roles/builder.yaml",
        text: "description: Builds\ntier: small\ncandidates: [{provider: claude-work, model: opus}]\ninstructions: Build it.\noutputContract: Report results in JSON.\n",
      },
      {
        path: "pipelines/tiny.yaml",
        text: "description: Tiny\nwhen: always\nstages:\n  - { id: build, role: builder, goal: Do it }\n",
      },
    ]);
    expect(problems).toEqual([]);
    expect(custom.roles.get("builder")?.tier).toBe("small");
    const pinned = resolveRole({ config: custom, providers: [claudeWork, codex], role: "builder" });
    expect(pinned.ok && pinned.tier).toBe("frontier");
    if (pinned.ok) {
      const brief = renderRoleBrief(pinned.role, pinned.tier);
      expect(brief).toContain("Build it.");
      expect(brief).toContain("Report results in JSON.");
      expect(brief).not.toContain("progress.md");
      expect(brief).not.toContain(BUG_REPRO_GUIDANCE);
    }
    expect(custom.tiers.mid).toHaveLength(1);
    expect(custom.tiers.frontier.length).toBeGreaterThan(0);
    expect(custom.pipelines.get("tiny")?.stages).toHaveLength(1);
    expect(custom.sources.get("role:builder")).toBe(".pipelines/roles/builder.yaml");
  });

  it("skips broken files and bad references without losing the built-ins", () => {
    const { config: custom, problems } = loadPipelineConfig([
      { path: "roles/builder.yaml", text: "tier: huge\n" },
      {
        path: "pipelines/feature.yaml",
        text: "description: x\nwhen: y\nstages:\n  - { id: a, role: ghost, goal: g }\n",
      },
      { path: "tiers.yaml", text: "mid: [ {" },
    ]);
    expect(problems).toHaveLength(3);
    expect(custom.roles.get("builder")?.tier).toBe("mid");
    expect(custom.pipelines.get("feature")?.stages.length).toBeGreaterThan(5);
  });
});

describe("skill database", () => {
  it("maps drivers, instance ids and model slugs to Big-3 families", () => {
    expect(detectModelFamily("claudeAgent")).toBe("claude");
    expect(detectModelFamily("claude-haiku-5-5")).toBe("claude");
    expect(detectModelFamily("codex")).toBe("codex");
    expect(detectModelFamily("gpt-6.2-sol")).toBe("codex");
    expect(detectModelFamily("antigravity")).toBe("gemini");
    expect(detectModelFamily("gemini-4-neon")).toBe("gemini");
    expect(detectModelFamily("cursor")).toBeNull();
    expect(detectModelFamily("")).toBeNull();
    expect(detectModelFamily(null)).toBeNull();
  });

  it("matches role skills first, then catalog skills for the role's family", () => {
    const uiBuilder = config.roles.get("ui-builder")!;
    const names = (family: "claude" | "codex" | "gemini" | null) =>
      matchSkillsForRole({ config, role: uiBuilder, modelFamily: family }).map((s) => s.name);

    const gemini = names("gemini");
    expect(gemini.slice(0, 2)).toEqual(["modern-web-guidance", "a11y-debugging"]);
    expect(gemini).toContain("gemini-frontend-design");
    expect(gemini).toContain("browser-e2e-qa");
    expect(names("claude")).not.toContain("gemini-frontend-design");
    expect(names("codex")).not.toContain("gemini-frontend-design");
    // Unknown family includes every family's skills.
    expect(names(null)).toContain("gemini-frontend-design");

    const [first] = matchSkillsForRole({ config, role: uiBuilder, modelFamily: "codex" });
    expect(first?.source).toBe("role");
    expect(first?.familyGuidance).toContain("1440px");

    const builder = matchSkillsForRole({
      config,
      role: config.roles.get("builder")!,
      modelFamily: "claude",
    });
    expect(builder.map((s) => s.name)).toEqual(["tdd-verification", "diff-discipline"]);
    expect(builder.every((s) => s.source === "catalog")).toBe(true);
  });

  it("lets .pipelines/skills.yaml and skills/*.yaml override and extend the catalog", () => {
    const { config: custom, problems } = loadPipelineConfig([
      {
        path: "skills.yaml",
        text: [
          "- name: tdd-verification",
          "  title: Project TDD",
          "  description: Our TDD rules",
          "  category: testing",
          "  roles: [builder]",
          "  families: [codex]",
          "  instructions: Run vp test run.",
        ].join("\n"),
      },
      {
        path: "skills/rust-safety.yaml",
        text: [
          "title: Rust safety",
          "description: Unsafe audit",
          "category: backend",
          "roles: [builder]",
          "families: [claude, gemini]",
          "familyGuidance: { claude: Check every unsafe block. }",
          "instructions: Audit unsafe code.",
        ].join("\n"),
      },
      { path: "skills/broken.yaml", text: "title: Broken\n" },
    ]);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("skills/broken.yaml");
    expect(custom.skills.get("tdd-verification")?.instructions).toBe("Run vp test run.");
    expect(custom.sources.get("skill:tdd-verification")).toBe(".pipelines/skills.yaml");
    expect(custom.sources.get("skill:rust-safety")).toBe(".pipelines/skills/rust-safety.yaml");
    expect(custom.sources.get("skill:diff-discipline")).toBe("built-in");

    const builder = custom.roles.get("builder")!;
    const forClaude = matchSkillsForRole({ config: custom, role: builder, modelFamily: "claude" });
    expect(forClaude.map((s) => s.name)).toEqual(["diff-discipline", "rust-safety"]);
    expect(forClaude[1]?.familyGuidance).toBe("Check every unsafe block.");
    const forCodex = matchSkillsForRole({ config: custom, role: builder, modelFamily: "codex" });
    expect(forCodex.map((s) => s.name)).toEqual(["tdd-verification", "diff-discipline"]);
  });
});

describe("render", () => {
  it("lists pipelines and renders a plan with the routing rules", () => {
    expect(renderPipelineList(config)).toContain("- feature:");
    const plan = renderPipeline(config, "feature") ?? "";
    expect(plan).toContain("1. spec: role product (mid tier).");
    expect(plan).toContain("use a different vendor from stage build");
    expect(plan).toContain("escalate: 1");
    expect(plan).not.toContain("pm_worker_start");
    expect(renderPipeline(config, "missing")).toBeUndefined();
  });

  it("shows each role's current model and the limits", () => {
    const text = renderRoles(config, all, new Map([["codex", "2026-11-25T03:00:00Z"]]));
    expect(text).toContain("- architect: frontier tier, read-only.");
    expect(text).toContain("Now: claudeAgent/claude-opus-5-5 (effort=high).");
    expect(text).toContain("- codex until 2026-11-25T03:00:00Z");
  });

  it("writes a role brief", () => {
    const builtin = (name: string, tier: "small" | "mid" | "frontier", pipeline = false) =>
      renderRoleBrief(config.roles.get(name)!, tier, undefined, pipeline, true);
    const brief = builtin("reviewer", "mid");
    expect(brief).toContain("## Your role: reviewer (mid tier)");
    expect(brief).toContain("read-only");
    expect(brief).not.toContain(BUG_REPRO_GUIDANCE);

    expect(builtin("builder", "mid")).toContain(BUG_REPRO_GUIDANCE);
    expect(builtin("ui-builder", "frontier")).toContain(BUG_REPRO_GUIDANCE);
    // Explicit pipelines (like bugfix) own their own reproduction stages.
    expect(builtin("builder", "mid", true)).not.toContain(BUG_REPRO_GUIDANCE);
    expect(builtin("writer", "small")).not.toContain(BUG_REPRO_GUIDANCE);

    // A copy of a built-in behaves like the built-in, whatever object it is.
    const copy = { ...config.roles.get("builder")! };
    expect(renderRoleBrief(copy, "mid", undefined, false, true)).toBe(builtin("builder", "mid"));
  });

  it("keeps ordinary built-in briefs free of anything only a pipeline run needs", () => {
    const ordinary = (name: string) =>
      renderRoleBrief(config.roles.get(name)!, "mid", undefined, false, true);
    const pipeline = (name: string) =>
      renderRoleBrief(config.roles.get(name)!, "mid", undefined, true, true);
    for (const role of config.roles.values()) {
      const brief = ordinary(role.name);
      if (role.runInstructions) expect(brief).not.toContain(role.runInstructions);
      expect(brief).not.toMatch(/\.(?:md|json)\b/);
      expect(brief).not.toMatch(/run folder/i);
      expect(brief).not.toMatch(/commit/i);
      expect(brief).not.toContain("Stop only if");
      // No input an ordinary assignment may not supply: a pipeline list, or an output file.
      expect(brief).not.toMatch(/Recommend one pipeline|Write the answer to the file/i);
      const run = pipeline(role.name);
      expect(run).toContain(role.instructions);
      if (role.runInstructions) expect(run).toContain(role.runInstructions);
      expect(run).toContain("run folder's absolute path");
    }
    // A read-only role that writes a run artifact must not be told to edit nothing at all.
    for (const role of config.roles.values()) {
      if (role.access !== "read-only" || !role.runInstructions) continue;
      expect(`${role.description} ${role.instructions}`).not.toMatch(
        /edit nothing|never edits\.|write nothing/i,
      );
    }
    expect(ordinary("qa")).toContain("Edit no project files");
    expect(ordinary("troubleshooter")).toContain("You are read-only. Do not edit project files.");
    expect(pipeline("troubleshooter")).toContain("write diagnosis.md");
    // Parallel research workers get distinct brief-assigned files, so the pipeline brief cannot fix one name.
    expect(pipeline("researcher")).toContain("the file the brief names");
    expect(pipeline("researcher")).not.toMatch(/Write research\.md/);
    expect(ordinary("researcher")).toContain("You are read-only. Do not edit project files.");
    expect(pipeline("builder")).toContain("Commit when the checks pass");
    expect(pipeline("playtester")).toContain("verdict (PASS or FAIL)");
    expect(pipeline("qa")).toContain("set only `passes` in features.json");
    expect(pipeline("scenario-generator")).toContain("surface-inventory.json");
  });

  it("renders a project role as its own contract: description, output contract and required skills", () => {
    const { config: custom } = loadPipelineConfig([
      {
        path: "roles/builder.yaml",
        text: "description: Owns the billing module only.\ntier: mid\nskills: [gemini-frontend-design]\noutputContract: Report results in JSON.\ninstructions: Build it.\n",
      },
    ]);
    const role = custom.roles.get("builder")!;
    const brief = renderRoleBrief(
      role,
      "mid",
      { skills: [{ name: "gemini-frontend-design" }] },
      true,
      custom.sources.get("role:builder") === "built-in",
    );
    // A project role is not told where to write: its own contract decides.
    expect(brief).not.toContain("run folder's absolute path");
    expect(brief).toContain("Owns the billing module only.");
    expect(brief).toContain("Build it.");
    expect(brief).toContain("Output contract: Report results in JSON.");
    expect(brief).toContain("Apply project-required skills: gemini-frontend-design.");
    expect(brief).not.toContain(BUG_REPRO_GUIDANCE);
    const missing = renderRoleBrief(role, "mid", {}, false, false);
    expect(missing).toContain("A required project skill was unavailable");
  });

  it("adds a role's runInstructions only for pipeline workers, and keeps them through a Studio save", () => {
    const builder = config.roles.get("builder")!;
    expect(builder.runInstructions).toContain("progress.md");
    const saved = loadPipelineConfig([
      { path: "roles/builder.yaml", text: serializeRoleYaml(builder) },
    ]);
    expect(saved.problems).toEqual([]);
    const copy = saved.config.roles.get("builder")!;
    expect(copy.runInstructions).toBe(builder.runInstructions);
    expect(renderRoleBrief(copy, "mid", undefined, false)).not.toContain("progress.md");
    expect(renderRoleBrief(copy, "mid", undefined, true)).toContain("progress.md");
  });

  it("loads scorched-earth cleanly with 9 stages, resolvable roles, Big-3 QA skill, and capped loops", () => {
    const { config: loaded, problems } = loadPipelineConfig([]);
    expect(problems).toEqual([]);

    const pipeline = loaded.pipelines.get("scorched-earth");
    expect(pipeline).toBeDefined();
    expect(pipeline?.escalateAfter).toBe(2);
    expect(pipeline?.replanAfter).toBe(3);
    expect(pipeline?.stages.map((stage) => stage.id)).toEqual([
      "spec",
      "plan",
      "build",
      "verify-gates",
      "scenarios",
      "playtest",
      "troubleshoot",
      "fix",
      "review",
    ]);

    for (const stage of pipeline?.stages ?? []) {
      const roleName = stage.role ?? "gatekeeper";
      const resolution = resolveRole({ config: loaded, role: roleName, providers: all });
      expect(resolution.ok).toBe(true);
    }

    const playtester = resolveRole({ config: loaded, role: "playtester", providers: all });
    expect(playtester.ok && playtester.selection.model).toBe("gemini-4-neon");
    expect(loaded.roles.get("scenario-generator")?.tier).toBe("frontier");
    expect(loaded.roles.get("troubleshooter")?.tier).toBe("frontier");

    for (const roleName of ["scenario-generator", "playtester", "troubleshooter"] as const) {
      const role = loaded.roles.get(roleName)!;
      for (const family of ["claude", "codex", "gemini"] as const) {
        const matched = matchSkillsForRole({ config: loaded, role, modelFamily: family });
        const qaSkill = matched.find((skill) => skill.name === "scorched-earth-qa");
        expect(qaSkill).toBeDefined();
        expect(qaSkill?.familyGuidance).toBeTruthy();
      }
    }

    const rendered = renderPipeline(loaded, "scorched-earth") ?? "";
    expect(rendered).toContain("after 3 failed cycles, stop looping and ask the user");
  });
});
