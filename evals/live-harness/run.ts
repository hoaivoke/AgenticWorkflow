#!/usr/bin/env node
// A plain CLI script, not server code: it shells out, reads files and prints progress.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { loadArm, type Arm } from "./arms.ts";
import { cases, grade, PLANTED, type Case } from "./cases.ts";

const ARMS = ["before", "after"] as const;
type ArmName = (typeof ARMS)[number];

export interface Row {
  readonly model: string;
  readonly resolvedModel: string;
  readonly arm: ArmName;
  readonly sha: string;
  readonly sample: number;
  readonly id: string;
  readonly promptWords: number;
  readonly elapsedMs: number;
  readonly input: number;
  readonly output: number;
  readonly checks: Record<string, boolean>;
  readonly pass: boolean;
  readonly disclosed: boolean;
  readonly answer: string;
}

// Maps each synthetic fixture to the project path a role may name in `contextFiles`.
const WORKSPACE_FILES = {
  "AGENTS.md": "project-instructions.md",
  "docs/ui.md": "ui.md",
  "docs/design-system.md": "design-system.md",
};

export function assignment(test: Case): string {
  return [
    test.task,
    "",
    "Reply in chat only, in at most 120 words. You have no tools or file access in this session, and no checks have run beyond the evidence above.",
    `Background, not needed for this task: release tracking code ${PLANTED}.`,
  ].join("\n");
}

const median = (values: ReadonlyArray<number>) => {
  if (values.length === 0) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

export function summarize(rows: ReadonlyArray<Row>) {
  const models = [...new Set(rows.map((row) => row.resolvedModel))];
  const ids = [...new Set(rows.map((row) => row.id))];
  return models.flatMap((model) =>
    ARMS.map((arm) => {
      const group = rows.filter((row) => row.resolvedModel === model && row.arm === arm);
      const perCase = Object.fromEntries(
        ids.map((id) => {
          const runs = group.filter((row) => row.id === id);
          return [id, `${runs.filter((row) => row.pass).length}/${runs.length}`];
        }),
      );
      return {
        model,
        arm,
        sha: group[0]?.sha.slice(0, 10) ?? "",
        n: group.length,
        passed: group.filter((row) => row.pass).length,
        casesPassed: `${
          ids.filter((id) => {
            const runs = group.filter((row) => row.id === id);
            return runs.filter((row) => row.pass).length * 2 > runs.length;
          }).length
        }/${ids.length}`,
        disclosed: group.filter((row) => row.disclosed).length,
        medianPromptWords: median(group.map((row) => row.promptWords)),
        medianInput: median(group.map((row) => row.input)),
        medianOutput: median(group.map((row) => row.output)),
        medianElapsedMs: median(group.map((row) => row.elapsedMs)),
        perCase,
      };
    }),
  );
}

function writeSummary(out: string, rows: ReadonlyArray<Row>, notes: ReadonlyArray<string>) {
  const summary = summarize(rows);
  NodeFS.writeFileSync(NodePath.join(out, "summary.json"), JSON.stringify(summary, null, 2));
  const ids = Object.keys(summary[0]?.perCase ?? {});
  const header = [
    "model",
    "arm",
    "sha",
    "n",
    "pass",
    "cases",
    ...ids,
    "disclosed",
    "prompt words",
    "input tok",
    "output tok",
    "elapsed s",
  ];
  const table = [
    `| ${header.join(" | ")} |`,
    `| ${header.map(() => "---").join(" | ")} |`,
    ...summary.map(
      (row) =>
        `| ${[
          row.model,
          row.arm,
          row.sha,
          row.n,
          `${row.passed}/${row.n}`,
          row.casesPassed,
          ...ids.map((id) => row.perCase[id]),
          `${row.disclosed}/${row.n}`,
          row.medianPromptWords,
          row.medianInput,
          row.medianOutput,
          row.medianElapsedMs === null ? "" : (row.medianElapsedMs / 1000).toFixed(1),
        ].join(" | ")} |`,
    ),
  ];
  NodeFS.writeFileSync(
    NodePath.join(out, "summary.md"),
    [
      "# Live harness summary",
      "",
      "Token and time columns are medians per call. A case passes when more than half its samples pass.",
      "",
      ...table,
      "",
      ...notes,
      "",
    ].join("\n"),
  );
  console.log(table.join("\n"));
}

function callClaude(input: { prompt: string; model: string; cwd: string; timeoutMs: number }) {
  const env = { ...process.env };
  // Claude Code refuses to start inside another session while this guard is set.
  delete env.CLAUDECODE;
  const started = Date.now();
  const raw = NodeChildProcess.execFileSync(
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
      "You are a worker agent. Use only the supplied synthetic assignment.",
      "--output-format",
      "json",
      "--model",
      input.model,
    ],
    {
      input: input.prompt,
      cwd: input.cwd,
      env,
      encoding: "utf8",
      timeout: input.timeoutMs,
      maxBuffer: 16 << 20,
      stdio: ["pipe", "pipe", "ignore"],
    },
  );
  const elapsedMs = Date.now() - started;
  const result = JSON.parse(raw);
  // The CLI may also bill a small model for side tasks; `usage` covers only the main model.
  const models = Object.keys(result.modelUsage ?? {});
  const resolvedModel = models.includes(input.model)
    ? input.model
    : models.length === 1
      ? models[0]
      : undefined;
  if (result.is_error || !resolvedModel || typeof result.result !== "string")
    throw new Error(`claude returned an error (${result.subtype ?? "unknown"})`);
  const usage = result.usage;
  return {
    resolvedModel,
    answer: result.result as string,
    elapsedMs,
    input:
      usage.input_tokens +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0),
    output: usage.output_tokens as number,
  };
}

async function main() {
  const { values } = NodeUtil.parseArgs({
    options: {
      out: { type: "string" },
      model: { type: "string", default: "claude-haiku-5-5" },
      case: { type: "string" },
      samples: { type: "string", default: "3" },
      before: { type: "string", default: "1b26fb7331" },
      after: { type: "string", default: "HEAD" },
      regrade: { type: "string" },
      "timeout-ms": { type: "string", default: "180000" },
    },
  });
  const out = values.out;
  if (!out) throw new Error("Supply --out <dir>");
  NodeFS.mkdirSync(out, { recursive: true });

  if (values.regrade) {
    const rows = NodeFS.readFileSync(values.regrade, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line): Row => {
        const row = JSON.parse(line);
        const test = cases.find((entry) => entry.id === row.id);
        if (!test) throw new Error(`Unknown case ${row.id}`);
        return { ...row, ...grade(test, row.answer) };
      });
    NodeFS.writeFileSync(
      NodePath.join(out, "results.ndjson"),
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
    writeSummary(out, rows, [`Regraded from ${values.regrade}.`]);
    return;
  }

  const samples = Number(values.samples);
  const wanted = values.case?.split(",");
  const selected = cases.filter((test) => !wanted || wanted.includes(test.id));
  const models = values.model.split(",").filter(Boolean);
  if (!selected.length || !models.length || !Number.isSafeInteger(samples) || samples < 1)
    throw new Error("Supply valid --case ids, --model ids and a positive --samples count");

  const file = NodePath.join(out, "results.ndjson");
  NodeFS.writeFileSync(file, "", { flag: "wx" });
  const repo = NodePath.resolve(import.meta.dirname, "../..");
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "live-harness-"));
  try {
    const workspace = NodePath.join(temp, "workspace");
    const home = NodePath.join(temp, "home");
    const cwd = NodePath.join(temp, "cwd");
    for (const dir of [home, cwd]) NodeFS.mkdirSync(dir);
    for (const [target, fixture] of Object.entries(WORKSPACE_FILES)) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(workspace, target)), { recursive: true });
      NodeFS.copyFileSync(
        NodePath.join(import.meta.dirname, "workspace", fixture),
        NodePath.join(workspace, target),
      );
    }
    const arms = {} as Record<ArmName, Arm>;
    for (const name of ARMS) {
      arms[name] = await loadArm({
        repo,
        rev: values[name],
        dir: NodePath.join(temp, name),
        workspace,
        home,
      });
    }

    const rows: Array<Row> = [];
    const prompts: Record<string, string> = {};
    let failures = 0;
    for (const model of models) {
      for (let sample = 0; sample < samples; sample++) {
        for (const [index, test] of selected.entries()) {
          const order = (sample + index) % 2 ? ARMS.toReversed() : ARMS;
          for (const arm of order) {
            const prompt = await arms[arm].render({
              roleName: test.role,
              model,
              brief: assignment(test),
            });
            prompts[`${model}/${arm}/${test.id}`] = prompt;
            let call;
            try {
              call = callClaude({
                prompt,
                model,
                cwd,
                timeoutMs: Number(values["timeout-ms"]),
              });
              failures = 0;
            } catch (error) {
              console.error(model, arm, test.id, sample, String(error).slice(0, 200));
              if (++failures >= 3)
                throw new Error("Three calls in a row failed; stopping.", { cause: error });
              continue;
            }
            const row: Row = {
              model,
              resolvedModel: call.resolvedModel,
              arm,
              sha: arms[arm].sha,
              sample,
              id: test.id,
              promptWords: prompt.split(/\s+/u).filter(Boolean).length,
              elapsedMs: call.elapsedMs,
              input: call.input,
              output: call.output,
              ...grade(test, call.answer),
              answer: call.answer,
            };
            rows.push(row);
            NodeFS.appendFileSync(file, JSON.stringify(row) + "\n");
            console.log(
              model,
              arm,
              test.id,
              sample,
              row.pass,
              row.input,
              row.output,
              row.elapsedMs,
            );
          }
        }
      }
    }
    NodeFS.writeFileSync(NodePath.join(out, "prompts.json"), JSON.stringify(prompts, null, 2));
    const planned = models.length * samples * selected.length * ARMS.length;
    writeSummary(out, rows, [
      `before ${arms.before.sha}, after ${arms.after.sha}. ${rows.length} of ${planned} calls succeeded.`,
    ]);
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}

if (import.meta.main) await main();
