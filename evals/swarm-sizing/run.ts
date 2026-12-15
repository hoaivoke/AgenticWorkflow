#!/usr/bin/env node
// Outcome-based benchmark comparing single-worker vs adaptive-parallel Swarm sizing on isolated
// synthetic coding tasks with deterministic requested-behavior and regression tests.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date, effecttsgo/global-timers
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { recordSessionRoot } from "../shared/sessionRoots.ts";
import { planSwarmSizing } from "../../apps/server/src/swarm/SwarmSizing.ts";
import { cases, type BenchmarkCase, type TaskCategory } from "../shared/codingCases.ts";
import {
  applyControlledActions,
  parseControlledActions,
  runIsolatedTests,
  type IsolatedTestResult,
} from "../shared/sandbox.ts";

export const ARMS = ["single", "adaptive"] as const;
export type ArmName = (typeof ARMS)[number];

export interface BenchmarkRow {
  readonly model: string;
  readonly resolvedModel: string;
  readonly arm: ArmName;
  readonly sample: number;
  readonly id: string;
  readonly category: TaskCategory;
  readonly workers: number;
  readonly sizingRationale: string;
  readonly solved: boolean;
  readonly behaviorPassed: boolean;
  readonly regressionPassed: boolean;
  readonly elapsedMs: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly retries: number;
  readonly costUsd: number | null;
  readonly costBasis: string;
  readonly failures: ReadonlyArray<string>;
}

export interface CategorySummary {
  readonly model: string;
  readonly category: TaskCategory | "all";
  readonly arm: ArmName;
  readonly n: number;
  readonly solved: number;
  readonly behaviorPassed: number;
  readonly regressionPassed: number;
  readonly avgWorkers: number;
  readonly medianElapsedMs: number | null;
  readonly totalInputTokens: number | null;
  readonly totalOutputTokens: number | null;
  readonly totalRetries: number;
  readonly totalCostUsd: number | null;
  readonly costBasis: string;
}

interface CliCallResult {
  readonly resolvedModel: string;
  readonly text: string;
  readonly elapsedMs: number;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly costUsd: number | null;
  readonly costBasis: string;
}

export function filesForSlice(
  testCase: BenchmarkCase,
  sliceTasks: ReadonlyArray<string>,
  totalSlices: number,
): ReadonlyArray<string> {
  const allPaths = Object.keys(testCase.files);
  if (totalSlices <= 1) return allPaths;
  const matched = allPaths.filter((filePath) => sliceTasks.some((task) => task.includes(filePath)));
  return matched.length > 0 ? matched : allPaths;
}

function buildWorkerPrompt(input: {
  readonly sliceBrief: string;
  readonly allowedPaths: ReadonlyArray<string>;
  readonly files: Readonly<Record<string, string>>;
  readonly feedback?: string | undefined;
}): string {
  const fileBlocks = input.allowedPaths.map(
    (filePath) => `### ${filePath}\n\`\`\`js\n${input.files[filePath] ?? ""}\`\`\``,
  );
  return [
    "You are a coding worker editing isolated synthetic ESM files.",
    "Complete every requirement in the assignment below without breaking existing behavior or exports.",
    `You may edit ONLY these files: ${input.allowedPaths.join(", ")}.`,
    "",
    "## Assignment",
    input.sliceBrief,
    "",
    "## Current Fixture Files",
    ...fileBlocks,
    ...(input.feedback
      ? ["", "## Previous Attempt Failed — Fix These Exact Errors", input.feedback]
      : []),
    "",
    "## Output Contract",
    'Reply with ONLY a single JSON object (no prose outside JSON) of the form: {"files":[{"path":"src/...","content":"full updated file content"}]}.',
    "Include every file you need to modify with its complete, valid ESM source code.",
  ].join("\n");
}

function spawnWithStdin(
  command: string,
  args: ReadonlyArray<string>,
  options: {
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    readonly stdin: string;
    readonly timeoutMs: number;
  },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Array<Buffer> = [];
    const stderrChunks: Array<Buffer> = [];
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error(`${command} timed out after ${options.timeoutMs}ms`));
    }, options.timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderrChunks.push(chunk));
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0) {
        reject(new Error(`${command} exited ${code}: ${(stderr || stdout).trim().slice(0, 400)}`));
        return;
      }
      resolve({ stdout, stderr });
    });
    child.stdin.end(options.stdin, "utf8");
  });
}

async function callClaudeIsolated(input: {
  readonly prompt: string;
  readonly model: string;
  readonly cwd: string;
  readonly timeoutMs: number;
}): Promise<CliCallResult> {
  const env = { ...process.env };
  delete env.CLAUDECODE;
  const started = Date.now();
  const { stdout } = await spawnWithStdin(
    "claude",
    [
      "-p",
      "--restricted",
      "--tools",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--system-prompt",
      "You are a coding worker operating only on the provided synthetic fixture files. Return strictly valid JSON matching the requested schema.",
      "--output-format",
      "json",
      "--model",
      input.model,
    ],
    {
      cwd: input.cwd,
      env,
      stdin: input.prompt,
      timeoutMs: input.timeoutMs,
    },
  );
  const elapsedMs = Date.now() - started;
  const parsed = JSON.parse(stdout) as {
    readonly is_error?: boolean;
    readonly subtype?: string;
    readonly result?: unknown;
    readonly total_cost_usd?: unknown;
    readonly usage?: {
      readonly input_tokens?: number;
      readonly cache_creation_input_tokens?: number;
      readonly cache_read_input_tokens?: number;
      readonly output_tokens?: number;
    };
    readonly modelUsage?: Record<
      string,
      {
        readonly costUSD?: number;
        readonly costBasis?: string;
      }
    >;
  };
  const models = Object.keys(parsed.modelUsage ?? {});
  const resolvedModel = models.includes(input.model)
    ? input.model
    : models.length === 1
      ? models[0]!
      : input.model;
  if (parsed.is_error || typeof parsed.result !== "string") {
    throw new Error(`claude CLI failed (${parsed.subtype ?? "unknown"})`);
  }
  const usage = parsed.usage;
  const inputTokens =
    usage && typeof usage.input_tokens === "number"
      ? usage.input_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0)
      : null;
  const outputTokens =
    usage && typeof usage.output_tokens === "number" ? usage.output_tokens : null;
  const modelEntry = parsed.modelUsage?.[resolvedModel];
  const costUsd =
    typeof modelEntry?.costUSD === "number"
      ? modelEntry.costUSD
      : typeof parsed.total_cost_usd === "number"
        ? parsed.total_cost_usd
        : null;
  const costBasis = costUsd === null ? "unknown" : (modelEntry?.costBasis ?? "reported");
  return {
    resolvedModel,
    text: parsed.result,
    elapsedMs,
    inputTokens,
    outputTokens,
    costUsd,
    costBasis,
  };
}

function summarizeFailures(result: IsolatedTestResult): ReadonlyArray<string> {
  const out: Array<string> = [];
  if (result.harnessError) out.push(`harness: ${result.harnessError}`);
  for (const t of result.behavior) {
    if (!t.passed) out.push(`behavior/${t.name}: ${t.error ?? "failed"}`);
  }
  for (const t of result.regression) {
    if (!t.passed) out.push(`regression/${t.name}: ${t.error ?? "failed"}`);
  }
  return out;
}

const sumNullable = (values: ReadonlyArray<number | null>): number | null => {
  if (values.length === 0 || values.some((v) => v === null)) return null;
  return values.reduce<number>((acc, v) => acc + v!, 0);
};

const median = (values: ReadonlyArray<number>): number | null => {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export function summarize(rows: ReadonlyArray<BenchmarkRow>): ReadonlyArray<CategorySummary> {
  const models = [...new Set(rows.map((r) => r.resolvedModel))];
  const categories = [...new Set(rows.map((r) => r.category))];
  const buckets: Array<TaskCategory | "all"> = [...categories, "all"];

  const out: Array<CategorySummary> = [];
  for (const model of models) {
    for (const category of buckets) {
      for (const arm of ARMS) {
        const group = rows.filter(
          (r) =>
            r.resolvedModel === model &&
            r.arm === arm &&
            (category === "all" || r.category === category),
        );
        if (group.length === 0) continue;
        const bases = [...new Set(group.map((r) => r.costBasis))];
        out.push({
          model,
          category,
          arm,
          n: group.length,
          solved: group.filter((r) => r.solved).length,
          behaviorPassed: group.filter((r) => r.behaviorPassed).length,
          regressionPassed: group.filter((r) => r.regressionPassed).length,
          avgWorkers: Number(
            (group.reduce((acc, r) => acc + r.workers, 0) / group.length).toFixed(2),
          ),
          medianElapsedMs: median(group.map((r) => r.elapsedMs)),
          totalInputTokens: sumNullable(group.map((r) => r.inputTokens)),
          totalOutputTokens: sumNullable(group.map((r) => r.outputTokens)),
          totalRetries: group.reduce((acc, r) => acc + r.retries, 0),
          totalCostUsd: sumNullable(group.map((r) => r.costUsd)),
          costBasis: bases.length === 1 ? bases[0]! : "mixed",
        });
      }
    }
  }
  return out;
}

const formatOptNum = (value: number | null) => (value === null ? "unknown" : String(value));
const formatCost = (usd: number | null, basis: string) =>
  usd === null ? "unknown" : `$${usd.toFixed(4)} (${basis})`;

export function renderSummaryMarkdown(
  summary: ReadonlyArray<CategorySummary>,
  notes: ReadonlyArray<string>,
  baseline?: ReadonlyArray<CategorySummary>,
): string {
  const header = [
    "model",
    "category",
    "arm",
    "n",
    "solved",
    "behavior",
    "regression",
    "workers",
    "median elapsed s",
    "input tok",
    "output tok",
    "retries",
    "cost",
  ];
  const rows = summary.map((row) => {
    const base = baseline?.find(
      (b) => b.model === row.model && b.category === row.category && b.arm === row.arm,
    );
    const elapsedText =
      row.medianElapsedMs === null
        ? "unknown"
        : `${(row.medianElapsedMs / 1000).toFixed(2)}${
            base?.medianElapsedMs
              ? ` (${(((row.medianElapsedMs - base.medianElapsedMs) / base.medianElapsedMs) * 100).toFixed(0)}%)`
              : ""
          }`;
    return `| ${[
      row.model,
      row.category,
      row.arm,
      row.n,
      `${row.solved}/${row.n}`,
      `${row.behaviorPassed}/${row.n}`,
      `${row.regressionPassed}/${row.n}`,
      row.avgWorkers,
      elapsedText,
      formatOptNum(row.totalInputTokens),
      formatOptNum(row.totalOutputTokens),
      row.totalRetries,
      formatCost(row.totalCostUsd, row.costBasis),
    ].join(" | ")} |`;
  });
  return [
    "# Swarm Sizing Outcome Benchmark Summary",
    "",
    "Compares `single` (1 worker) vs `adaptive` (real `planSwarmSizing` fanout) on isolated synthetic coding fixtures with deterministic requested-behavior and regression tests. Unknown token counts or costs are shown explicitly as `unknown`.",
    "",
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...rows,
    "",
    ...notes,
    "",
  ].join("\n");
}

async function runCaseArm(input: {
  readonly testCase: BenchmarkCase;
  readonly arm: ArmName;
  readonly model: string;
  readonly sample: number;
  readonly maxRetries: number;
  readonly timeoutMs: number;
  readonly cwd: string;
}): Promise<BenchmarkRow> {
  const plan =
    input.arm === "single"
      ? {
          slices: [
            {
              workerName: "single",
              tasks: input.testCase.tasks,
              sliceBrief: [
                `Complete all ${input.testCase.tasks.length} tasks:`,
                ...input.testCase.tasks.map((task, idx) => `${idx + 1}. ${task}`),
                "",
                input.testCase.brief,
              ].join("\n"),
              optionIndex: 0,
            },
          ],
          rationale: "1 worker (single baseline arm).",
        }
      : planSwarmSizing({
          baseName: "worker",
          brief: input.testCase.brief,
          tasks: input.testCase.tasks,
          independent: input.testCase.independent,
          roleName: "builder",
          roleAccess: "write",
          requestedWorkspace: "worktree",
          canUseWorktree: true,
          runtimeMode: "full-access",
          interactionMode: "default",
          eligibleOptions: input.testCase.eligibleOptions,
        });

  const started = Date.now();
  let currentFiles: Record<string, string> = { ...input.testCase.files };
  let resolvedModel = input.model;
  let retries = 0;
  const inputTokenParts: Array<number | null> = [];
  const outputTokenParts: Array<number | null> = [];
  const costParts: Array<number | null> = [];
  const costBases = new Set<string>();
  let lastFailures: ReadonlyArray<string> = [];
  let finalTestResult: IsolatedTestResult = {
    ok: false,
    behaviorPassed: false,
    regressionPassed: false,
    behavior: [],
    regression: [],
  };

  let feedback: string | undefined;
  for (let attempt = 0; attempt <= input.maxRetries; attempt++) {
    if (attempt > 0) retries += 1;
    const workerResults = await Promise.all(
      plan.slices.map(async (slice) => {
        const allowedPaths = filesForSlice(input.testCase, slice.tasks, plan.slices.length);
        const prompt = buildWorkerPrompt({
          sliceBrief: slice.sliceBrief,
          allowedPaths,
          files: currentFiles,
          feedback,
        });
        const call = await callClaudeIsolated({
          prompt,
          model: input.model,
          cwd: input.cwd,
          timeoutMs: input.timeoutMs,
        });
        return { slice, allowedPaths, call };
      }),
    );

    const applyErrors: Array<string> = [];
    const mergedFiles: Record<string, string> = { ...currentFiles };
    for (const worker of workerResults) {
      resolvedModel = worker.call.resolvedModel;
      inputTokenParts.push(worker.call.inputTokens);
      outputTokenParts.push(worker.call.outputTokens);
      costParts.push(worker.call.costUsd);
      costBases.add(worker.call.costBasis);

      const parsed = parseControlledActions(worker.call.text);
      if (!parsed.ok) {
        applyErrors.push(`${worker.slice.workerName}: ${parsed.error}`);
        continue;
      }
      const applied = applyControlledActions(
        mergedFiles,
        parsed.payload,
        new Set(worker.allowedPaths),
      );
      if (!applied.ok) {
        applyErrors.push(`${worker.slice.workerName}: ${applied.error}`);
        continue;
      }
      for (const fileAction of parsed.payload.files) {
        mergedFiles[fileAction.path] = applied.files[fileAction.path]!;
      }
    }

    currentFiles = mergedFiles;
    if (applyErrors.length > 0) {
      lastFailures = applyErrors;
      feedback = applyErrors.join("\n");
      continue;
    }

    finalTestResult = runIsolatedTests(currentFiles, input.testCase.testModule);
    lastFailures = summarizeFailures(finalTestResult);
    if (finalTestResult.ok) break;
    feedback = lastFailures.join("\n");
  }

  const elapsedMs = Date.now() - started;
  const totalCostUsd = sumNullable(costParts);
  const costBasis =
    totalCostUsd === null ? "unknown" : costBases.size === 1 ? [...costBases][0]! : "mixed";

  return {
    model: input.model,
    resolvedModel,
    arm: input.arm,
    sample: input.sample,
    id: input.testCase.id,
    category: input.testCase.category,
    workers: plan.slices.length,
    sizingRationale: plan.rationale ?? "1 worker.",
    solved: finalTestResult.ok,
    behaviorPassed: finalTestResult.behaviorPassed,
    regressionPassed: finalTestResult.regressionPassed,
    elapsedMs,
    inputTokens: sumNullable(inputTokenParts),
    outputTokens: sumNullable(outputTokenParts),
    retries,
    costUsd: totalCostUsd,
    costBasis,
    failures: lastFailures,
  };
}

async function main() {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string", default: "claude-haiku-5-5" },
      case: { type: "string" },
      samples: { type: "string", default: "1" },
      "max-retries": { type: "string", default: "1" },
      baseline: { type: "string" },
      "timeout-ms": { type: "string", default: "120000" },
    },
  });
  const out = values.out;
  if (!out) throw new Error("Supply --out <dir>");
  NodeFS.mkdirSync(out, { recursive: true });

  const samples = Number(values.samples);
  const maxRetries = Number(values["max-retries"]);
  const timeoutMs = Number(values["timeout-ms"]);
  const wanted = values.case?.split(",").filter(Boolean);
  const selected = cases.filter((c) => !wanted || wanted.includes(c.id));
  const models = values.model.split(",").filter(Boolean);
  if (
    selected.length === 0 ||
    models.length === 0 ||
    !Number.isSafeInteger(samples) ||
    samples < 1 ||
    !Number.isSafeInteger(maxRetries) ||
    maxRetries < 0
  ) {
    throw new Error(
      "Supply valid --case ids, --model ids, positive --samples, and non-negative --max-retries.",
    );
  }

  let baselineSummary: ReadonlyArray<CategorySummary> | undefined;
  if (values.baseline) {
    const baselineRows = NodeFS.readFileSync(values.baseline, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as BenchmarkRow);
    baselineSummary = summarize(baselineRows);
  }

  const resultsPath = NodePath.join(out, "results.ndjson");
  NodeFS.writeFileSync(resultsPath, "", { flag: "wx" });
  const emptyCwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "swarm-sizing-cli-cwd-"));
  const recording = recordSessionRoot(emptyCwd);
  try {
    const rows: Array<BenchmarkRow> = [];
    for (const model of models) {
      for (let sample = 0; sample < samples; sample++) {
        for (const [index, testCase] of selected.entries()) {
          const order = (sample + index) % 2 ? ARMS.toReversed() : ARMS;
          for (const arm of order) {
            const row = await runCaseArm({
              testCase,
              arm,
              model,
              sample,
              maxRetries,
              timeoutMs,
              cwd: emptyCwd,
            });
            rows.push(row);
            NodeFS.appendFileSync(resultsPath, `${JSON.stringify(row)}\n`);
            console.log(
              row.resolvedModel,
              row.category,
              row.id,
              row.arm,
              `workers=${row.workers}`,
              `solved=${row.solved}`,
              `elapsed=${row.elapsedMs}ms`,
              `in=${formatOptNum(row.inputTokens)}`,
              `out=${formatOptNum(row.outputTokens)}`,
              `retries=${row.retries}`,
              `cost=${formatCost(row.costUsd, row.costBasis)}`,
            );
          }
        }
      }
    }
    const summary = summarize(rows);
    NodeFS.writeFileSync(NodePath.join(out, "summary.json"), JSON.stringify(summary, null, 2));
    const md = renderSummaryMarkdown(
      summary,
      [
        `Cases: ${selected.map((c) => `${c.id} (${c.category})`).join(", ")}. Samples per arm: ${samples}. Max retries: ${maxRetries}.`,
        ...(values.baseline ? [`Baseline compared against: ${values.baseline}.`] : []),
      ],
      baselineSummary,
    );
    NodeFS.writeFileSync(NodePath.join(out, "summary.md"), md);
    console.log("\n" + md);
  } finally {
    try {
      NodeFS.rmSync(emptyCwd, { recursive: true, force: true });
    } finally {
      recording.complete();
    }
  }
}

if (import.meta.main) await main();
