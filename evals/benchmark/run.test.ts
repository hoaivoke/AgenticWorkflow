import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";
import { resolveModel, UnsafeRunError } from "../shared/providers.ts";
import { suites } from "./cases.ts";
import { report, summarize } from "./report.ts";
import { catalogCase, scoreRoutes, checkCatalog } from "./catalog.ts";
import { challenges } from "./challenge.ts";
import { teamTrial } from "./team.ts";
import { order, teamOrder } from "./run.ts";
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
  it.live(
    "requires an MCP handoff between isolated writers and grades their combined changes",
    () =>
      Effect.gen(function* () {
        const seed = "e0f4af3647ed3012";
        const task = challenges(seed)[0]!;
        expect(challenges(seed)).toEqual(challenges(seed));
        expect(challenges("000000000000ffff")[0]?.keys).not.toEqual(task.keys);
        expect([0, 1, 2].map((i) => teamOrder(i)[0])).toEqual(["stock", "agent-space", "team"]);
        const baseline = prepare(task);
        const run = (bad: boolean) => {
          const prompts: string[] = [];
          const work = teamTrial({
            test: task,
            spec,
            baseline,
            clock: () => 0,
            ask: (prompt) => {
              prompts.push(prompt);
              const sink = prompts.length === 2;
              const path = sink ? "src/sink.mjs" : "src/source.mjs";
              const text = sink
                ? "@coordinator ready for integration checks"
                : "@sink " + (bad ? "[done]" : task.keys.join(" "));
              return reply(
                JSON.stringify({
                  files: [{ path, content: task.referenceFiles[path] }],
                  message: { name: "post_message", arguments: { text } },
                }),
              );
            },
          });
          return work.pipe(
            Effect.scoped,
            Effect.provide(NodeServices.layer),
            Effect.map((result) => ({ result, prompts })),
          );
        };
        const { result, prompts } = yield* run(false);
        expect(result).toMatchObject({
          solved: true,
          coordination: { delivered: true, acknowledged: true },
        });
        expect(result.coordination?.trace).toEqual(
          expect.arrayContaining([
            "coordinator.swarm.add",
            "sink.swarm_wait",
            "source.post_message",
            "sink.read_board",
            "sink.post_message",
            "coordinator.read_board",
          ]),
        );
        expect(prompts[1]).toContain("@sink " + task.keys.join(" "));
        expect(prompts[1]).not.toContain(task.tasks[0]);
        expect(prompts.join(" ")).not.toContain(task.referenceFiles["src/source.mjs"]);
        const incomplete = yield* run(true);
        expect(incomplete.result).toMatchObject({
          solved: false,
          failures: ["incomplete field handoff"],
        });
        expect(incomplete.prompts).toHaveLength(1);
      }),
  );
  it("checks the catalog arguments, including implicit defaults, target overrides and swapped IDs", () => {
    checkCatalog();
    const calls = catalogCase.intents.map(([, name, args]) => ({ name, arguments: { ...args } }));
    const wait = calls.find((c) => c.name === "swarm_wait")!;
    delete wait.arguments.mentions_only;
    expect(scoreRoutes(JSON.stringify(calls)).failures).toEqual([]);
    wait.arguments.mentions_only = false;
    calls.find((c) => c.name === "task_cancel")!.arguments.taskId = "c-8";
    calls.find((c) => c.name === "delegate_task")!.arguments.target = { model: "other" };
    calls.find((c) => c.name === "read_board")!.arguments.extra = true;
    const result = scoreRoutes(JSON.stringify(calls));
    expect(result.total - result.passed).toBe(4);
    expect(scoreRoutes("not JSON").passed).toBe(0);
  });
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
      { ...pair, team: { ...app, side: "team", error: "preflight unavailable" } },
      { ...pair, app: { ...app, calls: [] } },
      { ...pair, stock: { ...stock, calls: [{ ...call, resolvedModel: "other" }] } },
    ]);
    expect(stats).toMatchObject({
      pairs: 1,
      excluded: 4,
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
