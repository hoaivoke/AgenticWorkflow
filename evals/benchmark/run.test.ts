import { describe, expect, it } from "vite-plus/test";
import { resolveModel, UnsafeRunError } from "../shared/providers.ts";
import { suites } from "./cases.ts";
import { report, summarize } from "./report.ts";
import { order } from "./run.ts";
import { prepare, trial, type Trial } from "./trial.ts";

const spec = resolveModel("claude-haiku-5-5");
const test = suites.development[0]!;
const reply = (answer: string) => ({
  answer,
  usage: { input: 100, output: 20, cached: 0, total: null },
  toolAttempts: 0,
  elapsedMs: 30,
  costUsd: null,
  resolvedModel: spec.id,
});
const patch = (files: typeof test.files) =>
  JSON.stringify({ files: Object.entries(files).map(([path, content]) => ({ path, content })) });
const input = {
  test,
  spec,
  attempts: 2,
  at: "2026-01-01T00:00:00Z",
  clock: () => 0,
  harness: {
    sha: "head",
    render: async ({ brief }: { brief: string }) => "Builder role\n" + brief,
    skill: () => "Synthetic skill",
  },
};

describe("paired coding benchmark", () => {
  it("keeps holdouts separate and checks each fixture against broken, fixed and regressing edits", () => {
    const all = [...suites.development, ...suites.holdout];
    expect(suites.holdout.length).toBeGreaterThan(0);
    expect(new Set(all.map((c) => c.id)).size).toBe(all.length);
    for (const fixture of all) {
      expect(prepare(fixture).ok).toBe(false);
    }
  });
  it("keeps app guidance and intermediate edits out of stock and scores actual regressions after a retry", async () => {
    const baseline = prepare(test);
    const prompts: string[] = [];
    const app = await trial({
      ...input,
      baseline,
      side: "agent-space",
      ask: (prompt) => {
        prompts.push(prompt);
        return reply(patch(prompts.length === 1 ? test.regressingFiles : test.referenceFiles));
      },
    });
    expect(app.solved).toBe(true);
    expect(prompts[0]).toContain("Builder role");
    expect(prompts[1]).toContain("[verified] FAIL");
    const control: string[] = [];
    const stock = await trial({
      ...input,
      baseline,
      side: "stock",
      ask: (prompt) => {
        control.push(prompt);
        return reply(patch(test.regressingFiles));
      },
    });
    expect(control[0]).toContain(JSON.stringify(test.files));
    expect(control[1]).toContain(JSON.stringify(test.regressingFiles));
    expect(control.join(" ")).not.toMatch(/Builder role|\[verified\]|swarm/);
    expect(stock).toMatchObject({ solved: false, regression: true });
    expect(stock.calls).toHaveLength(2);
    expect(order(0, 0)).toEqual(order(0, 1).toReversed());
    expect(order(1, 0)).toEqual(order(0, 1));
  });
  it("charges an on-demand skill to the app's turn budget and stops on an isolation violation", async () => {
    const baseline = prepare(test);
    const app = await trial({
      ...input,
      baseline,
      side: "agent-space",
      ask: (prompt) =>
        reply(
          prompt.includes("Synthetic skill")
            ? patch(test.referenceFiles)
            : '{"tool":"swarm","action":"skill","name":"precision"}',
        ),
    });
    expect(app.calls.map((c) => c.action)).toEqual(["swarm skill", "edit"]);
    expect(app.solved).toBe(true);
    await expect(
      trial({
        ...input,
        baseline,
        side: "stock",
        ask: () => {
          throw new UnsafeRunError("folder changed");
        },
      }),
    ).rejects.toThrow(UnsafeRunError);
  });
  it("excludes missing, substituted and failed providers from both denominators and keeps unknown costs unknown", () => {
    const call = { ...reply(""), action: "edit" };
    const stock: Trial = {
      side: "stock",
      calls: [call],
      solved: true,
      failures: [],
      elapsedMs: 30,
      regression: false,
    };
    const app: Trial = { ...stock, side: "agent-space", solved: false, failures: ["bad edit"] };
    const pair = { stock, app, id: test.id, sample: 1, model: spec.id };
    const [stats] = summarize([
      pair,
      { ...pair, stock: { ...stock, error: "timeout" } },
      { ...pair, app: { ...app, calls: [] } },
      { ...pair, stock: { ...stock, calls: [{ ...call, resolvedModel: "other" }] } },
    ]);
    expect(stats).toMatchObject({
      pairs: 1,
      excluded: 3,
      wins: 0,
      losses: 1,
      ties: 0,
      delta: -100,
      stock: { costUsd: null, input: 100 },
      app: { costUsd: null, input: 100 },
    });
    expect(
      report([pair], "head", "development", { sha: "base", stats: [{ model: spec.id, delta: 0 }] }),
    ).toContain("-100.0 percentage points");
  });
});
