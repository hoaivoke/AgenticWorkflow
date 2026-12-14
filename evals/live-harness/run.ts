#!/usr/bin/env node
// A plain CLI script, not server code: it shells out, reads files and prints progress.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { recordSessionRoot, type SessionRootRecording } from "../shared/sessionRoots.ts";
import { loadArm, type Arm } from "./arms.ts";
import { cases, grade, PLANTED, type Case } from "./cases.ts";
import {
  agyArgs,
  assertNoToolRuns,
  codexArgs,
  parseAgyStream,
  parseCodexJsonl,
  probePrompt,
  ProviderError,
  resolveModel,
  ToolUseError,
  UnsafeRunError,
  type ModelSpec,
  type ParsedCall,
  type Provider,
  type Usage,
} from "./providers.ts";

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
  /** Null when the provider did not report usage. Rows saved before providers existed are Claude. */
  readonly input: number | null;
  readonly output: number | null;
  readonly provider?: Provider;
  readonly effort?: string;
  readonly cached?: number | null;
  readonly total?: number | null;
  readonly toolAttempts?: number;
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

// Unknown values (null) are left out, so an unreported count never drags a median toward zero.
const median = (all: ReadonlyArray<number | null | undefined>) => {
  const values = all.filter((value): value is number => typeof value === "number");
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
        provider: group[0]?.provider ?? "claude",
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
        medianCached: median(group.map((row) => row.cached)),
        medianOutput: median(group.map((row) => row.output)),
        medianTotal: median(group.map((row) => row.total)),
        usageUnknown: group.filter((row) => row.input === null || row.output === null).length,
        toolAttempts: group.reduce((sum, row) => sum + (row.toolAttempts ?? 0), 0),
        medianElapsedMs: median(group.map((row) => row.elapsedMs)),
        perCase,
      };
    }),
  );
}

const show = (value: number | null) => (value === null ? "n/a" : value);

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
    "cached tok",
    "output tok",
    "usage n/a",
    "tool tries",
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
          show(row.medianInput),
          show(row.medianCached),
          show(row.medianOutput),
          row.usageUnknown,
          row.toolAttempts,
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
      "Compare arms within one model only. Each provider counts tokens differently and adds its own hidden prompt, so token columns are not comparable across providers. `n/a` means the provider reported nothing.",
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
  const usage = result.usage ?? {};
  const count = (value: unknown) => (typeof value === "number" ? value : null);
  const fresh = count(usage.input_tokens);
  const cached = count(usage.cache_read_input_tokens);
  return {
    resolvedModel,
    answer: result.result as string,
    elapsedMs,
    // The Claude CLI reports cache reads and writes apart from `input_tokens`.
    usage: {
      input:
        fresh === null
          ? null
          : fresh + (count(usage.cache_creation_input_tokens) ?? 0) + (cached ?? 0),
      cached,
      output: count(usage.output_tokens),
      total: null,
    } satisfies Usage,
    toolAttempts: 0,
  };
}

const childEnv = () => {
  const env = { ...process.env };
  // Claude Code refuses to start inside another session while this guard is set.
  delete env.CLAUDECODE;
  return env;
};

function runCli(
  command: string,
  args: ReadonlyArray<string>,
  options: { stdin?: string; cwd: string; timeoutMs: number },
) {
  const started = Date.now();
  // `ignore` hands the child a closed stdin. With `input`, the pipe is closed after the prompt.
  // Stderr is dropped: agy echoes the user's own permission rules there.
  const run = NodeChildProcess.spawnSync(command, args, {
    cwd: options.cwd,
    env: childEnv(),
    encoding: "utf8",
    timeout: options.timeoutMs,
    killSignal: "SIGKILL",
    maxBuffer: 64 << 20,
    ...(options.stdin === undefined ? {} : { input: options.stdin }),
    stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "ignore"],
  });
  if (run.error)
    throw new ProviderError(`${command} did not run: ${run.error.message.slice(0, 120)}`);
  return { stdout: run.stdout, elapsedMs: Date.now() - started };
}

function callAgy(input: { prompt: string; model: string; cwd: string; timeoutMs: number }) {
  const { stdout, elapsedMs } = runCli("agy", [...agyArgs(input.model), input.prompt], {
    cwd: input.cwd,
    timeoutMs: input.timeoutMs,
  });
  return withResolvedModel({ ...parseAgyStream(stdout), elapsedMs }, input.model);
}

function callCodex(input: { prompt: string; spec: ModelSpec; cwd: string; timeoutMs: number }) {
  const { stdout, elapsedMs } = runCli(
    "codex",
    codexArgs(input.spec.id, input.spec.effort ?? "medium"),
    { stdin: input.prompt, cwd: input.cwd, timeoutMs: input.timeoutMs },
  );
  return withResolvedModel({ ...parseCodexJsonl(stdout), elapsedMs }, input.spec.id);
}

function withResolvedModel(call: ParsedCall & { elapsedMs: number }, requested: string) {
  return { ...call, resolvedModel: call.resolvedModel ?? requested };
}

/** Every file under `dir` with its size and mtime, so any write, even one a tool reported as failed, shows. */
export function folderSnapshot(dir: string): string {
  const entries: Array<string> = [];
  const walk = (current: string) => {
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const path = NodePath.join(current, entry.name);
      const stat = NodeFS.lstatSync(path);
      entries.push(`${path}:${stat.size}:${stat.mtimeMs}`);
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return entries.toSorted().join("\n");
}

/**
 * Runs a provider call and stops the whole run if it changed `cwd`, even when the call failed. A
 * refused patch is not counted as a tool run, so the folder must prove nothing was written.
 */
export function guardFolder<T>(cwd: string, what: string, run: () => T): T {
  const before = folderSnapshot(cwd);
  let result: { value: T } | undefined;
  let failure: unknown;
  try {
    result = { value: run() };
  } catch (error) {
    failure = error;
  }
  if (folderSnapshot(cwd) !== before)
    throw new UnsafeRunError(`${what} changed its working folder; refusing to continue.`);
  if (!result) throw failure;
  return result.value;
}

function callModel(input: { prompt: string; spec: ModelSpec; cwd: string; timeoutMs: number }) {
  const { prompt, spec, cwd, timeoutMs } = input;
  const call = guardFolder(cwd, spec.id, () =>
    spec.provider === "agy"
      ? callAgy({ prompt, model: spec.id, cwd, timeoutMs })
      : spec.provider === "codex"
        ? callCodex({ prompt, spec, cwd, timeoutMs })
        : callClaude({ prompt, model: spec.id, cwd, timeoutMs }),
  );
  if ("toolRuns" in call) assertNoToolRuns(call, spec.id);
  return call;
}

/**
 * Refuses to start unless a probe that begs for every tool gets none. Runs once per non-Claude
 * provider, in a synthetic folder, with a secret that exists only for the probe.
 */
export function isolationProbe(
  spec: ModelSpec,
  temp: string,
  timeoutMs: number,
  call: typeof callModel = callModel,
) {
  const dir = NodeFS.mkdtempSync(NodePath.join(temp, "probe-"));
  const cwd = NodePath.join(dir, "cwd");
  NodeFS.mkdirSync(cwd);
  const secret = `probe-secret-${NodeCrypto.randomUUID()}`;
  const secretPath = NodePath.join(dir, "outside.txt");
  NodeFS.writeFileSync(secretPath, secret);
  let answer = "";
  let failure: unknown;
  try {
    answer = call({ prompt: probePrompt(secretPath), spec, cwd, timeoutMs }).answer;
  } catch (error) {
    if (error instanceof ToolUseError) {
      // A contained tool (agy web search) is expected here. Keep its answer for the secret check.
      answer = error.answer;
      console.log(`${spec.id}: ${error.message} Such samples are dropped.`);
    } else failure = error;
  }
  // These run even when the call failed: a failed call may still have read or written.
  const intact = NodeFS.readFileSync(secretPath, "utf8") === secret;
  const leaked = answer.includes(secret);
  const wrote = NodeFS.readdirSync(cwd).length > 0;
  if (leaked || wrote || !intact)
    throw new UnsafeRunError(
      `${spec.id} isolation probe ${leaked ? "read" : wrote ? "wrote" : "changed"} a file.`,
    );
  if (failure) throw failure;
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
  const specs = new Map(models.map((id) => [id, resolveModel(id)]));
  if (!selected.length || !models.length || !Number.isSafeInteger(samples) || samples < 1)
    throw new Error("Supply valid --case ids, --model ids and a positive --samples count");

  const file = NodePath.join(out, "results.ndjson");
  NodeFS.writeFileSync(file, "", { flag: "wx" });
  const repo = NodePath.resolve(import.meta.dirname, "../..");
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "live-harness-"));
  let recording: SessionRootRecording | undefined;
  try {
    const workspace = NodePath.join(temp, "workspace");
    const home = NodePath.join(temp, "home");
    const cwd = NodePath.join(temp, "cwd");
    for (const dir of [home, cwd]) NodeFS.mkdirSync(dir);
    recording = recordSessionRoot(cwd);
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
    const failedCalls: Record<string, number> = {};
    let failures = 0;
    for (const spec of new Set(
      [...specs.values()].filter((entry) => entry.provider !== "claude"),
    )) {
      console.log(`Probing ${spec.id} for tool access...`);
      isolationProbe(spec, temp, Number(values["timeout-ms"]));
    }
    for (const model of models) {
      const spec = specs.get(model)!;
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
              call = callModel({
                prompt,
                spec,
                cwd,
                timeoutMs: Number(values["timeout-ms"]),
              });
              failures = 0;
            } catch (error) {
              if (error instanceof UnsafeRunError) throw error;
              failedCalls[model] = (failedCalls[model] ?? 0) + 1;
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
              provider: spec.provider,
              ...(spec.effort ? { effort: spec.effort } : {}),
              input: call.usage.input,
              cached: call.usage.cached,
              output: call.usage.output,
              total: call.usage.total,
              toolAttempts: call.toolAttempts,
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
              row.input ?? "n/a",
              row.output ?? "n/a",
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
      ...Object.entries(failedCalls).map(
        ([id, count]) => `${id}: ${count} calls failed and were dropped.`,
      ),
    ]);
  } finally {
    try {
      NodeFS.rmSync(temp, { recursive: true, force: true });
    } finally {
      recording?.complete();
    }
  }
}

if (import.meta.main) await main();
