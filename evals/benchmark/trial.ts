import {
  initialWorkerProgress,
  recordVerifiedGateChecks,
  renderWorkerProgress,
} from "../../apps/server/src/swarm/SwarmProgress.ts";
import type { Arm } from "../shared/arms.ts";
import type { BenchmarkCase } from "../shared/codingCases.ts";
import type { callModel } from "../shared/modelCli.ts";
import { ToolUseError, UnsafeRunError, type ModelSpec } from "../shared/providers.ts";
import {
  applyControlledActions,
  parseControlledActions,
  runIsolatedTests,
  type IsolatedTestResult,
} from "../shared/sandbox.ts";

// Provider stderr may contain account details. Keep only a bounded failure category.
export function providerIssue(error: unknown) {
  if (error instanceof ToolUseError) return "external tool used";
  const text = String(error);
  if (/ETIMEDOUT|timed out|timeout/i.test(text)) return "timeout";
  if (/quota|rate.limit|usage.limit/i.test(text)) return "quota";
  if (/auth|sign.in|log.in/i.test(text)) return "authentication";
  if (/ENOENT/.test(text)) return "CLI not found";
  if (error instanceof SyntaxError) return "invalid response";
  return "provider failed";
}

export type Side = "stock" | "agent-space";
type Reply = ReturnType<typeof callModel>;
type Call = Pick<Reply, "usage" | "elapsedMs" | "costUsd" | "resolvedModel" | "toolAttempts"> & {
  readonly action: string;
};
export interface Trial {
  readonly side: Side | "team";
  readonly routing?: {
    readonly hits: readonly boolean[];
    readonly passed: number;
    readonly total: number;
    readonly catalogSize: number;
  };
  readonly coordination?: {
    readonly trace: readonly string[];
    readonly delivered: boolean;
    readonly acknowledged: boolean;
  };
  readonly calls: readonly Call[];
  readonly elapsedMs: number;
  readonly error?: string;
  readonly solved: boolean;
  readonly failures: readonly string[];
  readonly regression: boolean;
}

const checks = (result: IsolatedTestResult) => [
  ...result.behavior.map((t) => ({ ...t, group: "behavior" })),
  ...result.regression.map((t) => ({ ...t, group: "regression" })),
];

export function prepare(test: BenchmarkCase) {
  const baseline = runIsolatedTests(test.files, test.testModule);
  const reference = runIsolatedTests(test.referenceFiles, test.testModule);
  const regression = runIsolatedTests(test.regressingFiles, test.testModule);
  if (
    baseline.behaviorPassed ||
    !baseline.regressionPassed ||
    !reference.ok ||
    !regression.behaviorPassed ||
    regression.regressionPassed
  )
    throw new Error(`Broken evaluator controls for ${test.id}`);
  return baseline;
}

function feedback(result: IsolatedTestResult, side: Side, assignment: string, at: string) {
  const gates = checks(result).map((t) => ({
    command: t.group + "/" + t.name,
    exitCode: t.passed ? 0 : 1,
    summary: t.error?.slice(0, 120) ?? "",
  }));
  const asText = (g: (typeof gates)[number]) =>
    `${g.exitCode ? "FAIL" : "PASS"} ${g.command} ${g.summary}`;
  if (side === "stock") return gates.map(asText).join("\n");
  const progress = initialWorkerProgress({
    swarmId: "fixture",
    memberName: "builder",
    threadId: "fixture",
    assignment,
    at,
  });
  const verified = recordVerifiedGateChecks(progress, gates, at);
  // A bounded checkpoint may omit earlier checks. Keep both arms informed about every result.
  const rest = gates.filter((g) => !verified.verification.some((v) => v.command === g.command));
  return [renderWorkerProgress(verified), ...rest.map(asText)].join("\n");
}

function skillRequest(answer: string): string | undefined {
  try {
    const action = JSON.parse(answer) as Record<string, unknown>;
    if (action?.tool === "swarm" && action.action === "skill" && typeof action.name === "string")
      return action.name;
  } catch {
    // The controlled edit parser below also accepts a fenced JSON object.
  }
  return undefined;
}

export async function trial(input: {
  readonly test: BenchmarkCase;
  readonly baseline: IsolatedTestResult;
  readonly spec: ModelSpec;
  readonly side: Side;
  readonly harness: Arm;
  readonly attempts: number;
  readonly at: string;
  readonly clock: () => number;
  readonly ask: (prompt: string) => Reply;
}): Promise<Trial> {
  const { test, spec, side, harness, baseline } = input;
  const app = side === "agent-space";
  const calls: Call[] = [];
  const start = input.clock();
  const finish = () => ({ side, calls, elapsedMs: input.clock() - start });
  let files = test.files;
  let result = baseline;
  let failures: string[] = [];
  let note = "";
  const allowed = new Set(Object.keys(files));
  for (let turn = 1; turn <= input.attempts; turn++) {
    const remaining = input.attempts - turn;
    const brief = [
      test.brief,
      ...test.tasks,
      "Preserve all other behavior. These are the complete editable files.",
      JSON.stringify(files),
      "Latest fixture check results",
      feedback(result, side, test.brief, input.at),
      note,
      "Use only this synthetic workspace. No host tools or messaging. The runner applies your edits and runs the checks.",
      'Return JSON only, {"files":[{"path":"src/example.mjs","content":"complete replacement ESM source"}]}. Only include changed files.',
      remaining
        ? `You have ${remaining} more attempt(s) if a check fails.`
        : "This is your final attempt.",
      app && remaining && harness.skill
        ? 'Alternatively spend this turn looking up a catalog skill with {"tool":"swarm","action":"skill","name":"..."}.'
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    const prompt = app
      ? await harness.render({
          model: spec.id,
          instanceId: { claude: "claudeAgent", codex: "codex", agy: "antigravity" }[spec.provider],
          roleName: "builder",
          brief,
        })
      : brief;
    let reply: Reply;
    try {
      reply = input.ask(prompt);
    } catch (e) {
      if (e instanceof UnsafeRunError) throw e;
      return {
        ...finish(),
        error: providerIssue(e),
        solved: false,
        regression: false,
        failures: [],
      };
    }
    const { answer, usage, elapsedMs, costUsd, resolvedModel, toolAttempts } = reply;
    const name = app && remaining && harness.skill ? skillRequest(answer) : undefined;
    calls.push({
      usage,
      elapsedMs,
      costUsd,
      resolvedModel,
      toolAttempts,
      action: name === undefined ? "edit" : "swarm skill",
    });
    if (name !== undefined) {
      note = harness.skill?.(spec.id, name) ?? "Unknown catalog skill.";
      continue;
    }
    const parsed = parseControlledActions(answer);
    const patch = parsed.ok ? applyControlledActions(files, parsed.payload, allowed) : parsed;
    if (!patch.ok) {
      failures = ["invalid edit"];
      note = patch.error.slice(0, 200);
      continue;
    }
    const tested = runIsolatedTests(patch.files, test.testModule);
    const rows = checks(tested);
    if (tested.harnessError || !sameChecks(baseline, tested)) {
      failures = ["test execution failed"];
      note = "The edited modules could not run. Check syntax, exports, and unexpected output.";
      continue;
    }
    files = patch.files;
    result = tested;
    failures = rows.filter((t) => !t.passed).map((t) => t.group + "/" + t.name);
    if (failures.length === 0) break;
    note = "Fix the remaining failures.";
  }
  return {
    ...finish(),
    solved: result.ok && failures.length === 0,
    regression: !result.regressionPassed,
    failures,
  };
}

export function sameChecks(expected: IsolatedTestResult, actual: IsolatedTestResult) {
  const names = (r: IsolatedTestResult) =>
    checks(r)
      .map((t) => t.group + "/" + t.name)
      .join("\n");
  return names(expected) === names(actual);
}
