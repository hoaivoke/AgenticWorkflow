// Synchronous CLI adapters preserve the existing pipe, timeout and folder isolation checks.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-date
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  agyArgs,
  assertNoToolRuns,
  codexArgs,
  parseAgyStream,
  parseCodexJsonl,
  probePrompt,
  ProviderError,
  ToolUseError,
  UnsafeRunError,
  type ModelSpec,
  type ParsedCall,
  type Usage,
} from "./providers.ts";

function callClaude(input: {
  nativePrompt?: boolean;
  prompt: string;
  model: string;
  cwd: string;
  timeoutMs: number;
}) {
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
      ...(input.nativePrompt
        ? []
        : [
            "--system-prompt",
            "You are a worker agent. Use only the supplied synthetic assignment.",
          ]),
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
    costUsd: count(result.total_cost_usd),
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
  return { ...call, costUsd: null, resolvedModel: call.resolvedModel ?? requested };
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

export function callModel(input: {
  nativePrompt?: boolean;
  prompt: string;
  spec: ModelSpec;
  cwd: string;
  timeoutMs: number;
}) {
  const { prompt, spec, cwd, timeoutMs } = input;
  const call = guardFolder(cwd, spec.id, () =>
    spec.provider === "agy"
      ? callAgy({ prompt, model: spec.id, cwd, timeoutMs })
      : spec.provider === "codex"
        ? callCodex({ prompt, spec, cwd, timeoutMs })
        : callClaude({ ...input, model: spec.id }),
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
