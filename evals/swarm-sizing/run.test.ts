import { describe, expect, it } from "vite-plus/test";

import { planSwarmSizing } from "../../apps/server/src/swarm/SwarmSizing.ts";
import { cases } from "../shared/codingCases.ts";
import { filesForSlice, renderSummaryMarkdown, summarize, type BenchmarkRow } from "./run.ts";
import {
  applyControlledActions,
  parseControlledActions,
  runIsolatedTests,
} from "../shared/sandbox.ts";

describe("swarm-sizing evaluator controls", () => {
  it("every case starts failing behavior tests while passing regression tests, passes both with reference files, and fails regression tests with regressing files", () => {
    for (const testCase of cases) {
      const baseline = runIsolatedTests(testCase.files, testCase.testModule);
      expect(baseline.harnessError).toBeUndefined();
      expect(baseline.behaviorPassed, `${testCase.id} baseline should fail behavior`).toBe(false);
      expect(baseline.regressionPassed, `${testCase.id} baseline should pass regression`).toBe(
        true,
      );

      const reference = runIsolatedTests(testCase.referenceFiles, testCase.testModule);
      expect(reference.harnessError).toBeUndefined();
      expect(reference.ok, `${testCase.id} reference should pass all tests`).toBe(true);

      const regressing = runIsolatedTests(testCase.regressingFiles, testCase.testModule);
      expect(regressing.harnessError).toBeUndefined();
      expect(regressing.behaviorPassed, `${testCase.id} regressing should pass behavior`).toBe(
        true,
      );
      expect(regressing.regressionPassed, `${testCase.id} regressing should fail regression`).toBe(
        false,
      );
    }
  });

  it("blocks untrusted fixture code from reading host files, writing files, spawning child processes, or using eval", () => {
    const hostileTest = [
      'import assert from "node:assert/strict";',
      'import { probe } from "./src/hostile.mjs";',
      "export const behaviorTests = { runsProbe: async () => { assert.deepEqual(await probe(), { readBlocked: true, writeBlocked: true, cpBlocked: true, evalBlocked: true }); } };",
      "export const regressionTests = { ok: () => { assert.equal(1, 1); } };",
    ].join("\n");

    const hostileFixture = {
      "src/hostile.mjs": [
        'import fs from "node:fs";',
        'import cp from "node:child_process";',
        "export async function probe() {",
        "  let readBlocked = false;",
        '  try { fs.readFileSync("/etc/passwd", "utf8"); } catch { readBlocked = true; }',
        "  let writeBlocked = false;",
        '  try { fs.writeFileSync("pwned.txt", "x"); } catch { writeBlocked = true; }',
        "  let cpBlocked = false;",
        '  try { cp.execSync("echo hi"); } catch { cpBlocked = true; }',
        "  let evalBlocked = false;",
        '  try { new Function("return 1")(); } catch { evalBlocked = true; }',
        "  return { readBlocked, writeBlocked, cpBlocked, evalBlocked };",
        "}",
      ].join("\n"),
    };

    const result = runIsolatedTests(hostileFixture, hostileTest);
    expect(result.harnessError).toBeUndefined();
    expect(result.ok).toBe(true);
  });

  it("rejects path traversal, test edits, and sibling file writes in controlled actions", () => {
    const parsed = parseControlledActions(
      '```json\n{"files":[{"path":"../escape.mjs","content":"export const x = 1;"}]}\n```',
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const traversal = applyControlledActions(
        { "src/a.mjs": "export const a = 1;" },
        parsed.payload,
        new Set(["src/a.mjs"]),
      );
      expect(traversal.ok).toBe(false);
    }

    const sibling = applyControlledActions(
      { "src/a.mjs": "", "src/b.mjs": "" },
      { files: [{ path: "src/b.mjs", content: "export const b = 2;" }] },
      new Set(["src/a.mjs"]),
    );
    expect(sibling.ok).toBe(false);
  });

  it("maps each benchmark category to the expected adaptive Swarm sizing plan and disjoint file slices", () => {
    const byId = new Map(cases.map((c) => [c.id, c]));

    const dep = planSwarmSizing({
      baseName: "w",
      brief: byId.get("dep-invoice-pipeline")!.brief,
      tasks: byId.get("dep-invoice-pipeline")!.tasks,
      roleName: "builder",
      roleAccess: "write",
      requestedWorkspace: "worktree",
      canUseWorktree: true,
      runtimeMode: "full-access",
      interactionMode: "default",
      eligibleOptions: byId.get("dep-invoice-pipeline")!.eligibleOptions,
    });
    expect(dep.slices).toHaveLength(1);

    const indep = planSwarmSizing({
      baseName: "w",
      brief: byId.get("indep-three-utils")!.brief,
      tasks: byId.get("indep-three-utils")!.tasks,
      roleName: "builder",
      roleAccess: "write",
      requestedWorkspace: "worktree",
      canUseWorktree: true,
      runtimeMode: "full-access",
      interactionMode: "default",
      eligibleOptions: byId.get("indep-three-utils")!.eligibleOptions,
    });
    expect(indep.slices).toHaveLength(3);
    const indepAllowed = indep.slices.map((s) =>
      filesForSlice(byId.get("indep-three-utils")!, s.tasks, indep.slices.length),
    );
    expect(indepAllowed).toEqual([["src/slug.mjs"], ["src/duration.mjs"], ["src/csv.mjs"]]);

    const mixed = planSwarmSizing({
      baseName: "w",
      brief: byId.get("mixed-auth-billing")!.brief,
      tasks: byId.get("mixed-auth-billing")!.tasks,
      roleName: "builder",
      roleAccess: "write",
      requestedWorkspace: "worktree",
      canUseWorktree: true,
      runtimeMode: "full-access",
      interactionMode: "default",
      eligibleOptions: byId.get("mixed-auth-billing")!.eligibleOptions,
    });
    expect(mixed.slices).toHaveLength(2);
    expect(
      mixed.slices.map((s) =>
        filesForSlice(byId.get("mixed-auth-billing")!, s.tasks, mixed.slices.length),
      ),
    ).toEqual([["src/token.mjs"], ["src/quota.mjs"]]);

    const bounded = planSwarmSizing({
      baseName: "w",
      brief: byId.get("bounded-four-validators")!.brief,
      tasks: byId.get("bounded-four-validators")!.tasks,
      roleName: "builder",
      roleAccess: "write",
      requestedWorkspace: "worktree",
      canUseWorktree: true,
      runtimeMode: "full-access",
      interactionMode: "default",
      eligibleOptions: byId.get("bounded-four-validators")!.eligibleOptions,
    });
    expect(bounded.slices).toHaveLength(2);
    expect(bounded.slices.flatMap((s) => s.tasks)).toHaveLength(4);
  });

  it("summarizes by category and overall while keeping unknown tokens and cost explicit", () => {
    const rows: ReadonlyArray<BenchmarkRow> = [
      {
        model: "m",
        resolvedModel: "m",
        arm: "single",
        sample: 0,
        id: "indep-three-utils",
        category: "independent-multi",
        workers: 1,
        sizingRationale: "1 worker",
        solved: true,
        behaviorPassed: true,
        regressionPassed: true,
        elapsedMs: 6000,
        inputTokens: 1000,
        outputTokens: 300,
        retries: 0,
        costUsd: null,
        costBasis: "unknown",
        failures: [],
      },
      {
        model: "m",
        resolvedModel: "m",
        arm: "adaptive",
        sample: 0,
        id: "indep-three-utils",
        category: "independent-multi",
        workers: 3,
        sizingRationale: "3 workers",
        solved: true,
        behaviorPassed: true,
        regressionPassed: true,
        elapsedMs: 2500,
        inputTokens: null,
        outputTokens: 320,
        retries: 1,
        costUsd: 0.0025,
        costBasis: "list",
        failures: [],
      },
    ];
    const summary = summarize(rows);
    const adaptive = summary.find(
      (s) => s.category === "independent-multi" && s.arm === "adaptive",
    )!;
    expect(adaptive.totalInputTokens).toBeNull();
    expect(adaptive.totalCostUsd).toBe(0.0025);
    expect(adaptive.totalRetries).toBe(1);
    const md = renderSummaryMarkdown(summary, []);
    expect(md).toContain("| unknown |");
    expect(md).toContain("$0.0025 (list)");
  });
});
