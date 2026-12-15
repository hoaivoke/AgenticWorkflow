// Isolated sandbox runner and controlled fixture edit applicator for the swarm-sizing eval.
// oxlint-disable effecttsgo/node-builtin-import
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export interface ControlledFileAction {
  readonly path: string;
  readonly content: string;
}

export interface ControlledEditPayload {
  readonly files: ReadonlyArray<ControlledFileAction>;
}

export interface TestCaseOutcome {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
}

export interface IsolatedTestResult {
  readonly ok: boolean;
  readonly behaviorPassed: boolean;
  readonly regressionPassed: boolean;
  readonly behavior: ReadonlyArray<TestCaseOutcome>;
  readonly regression: ReadonlyArray<TestCaseOutcome>;
  readonly harnessError?: string;
}

const MAX_FILE_BYTES = 32_768;

function isSafeFixturePath(relativePath: string): boolean {
  if (
    !relativePath ||
    relativePath.startsWith("/") ||
    relativePath.includes("\\") ||
    relativePath.includes("\0")
  ) {
    return false;
  }
  return !relativePath
    .split("/")
    .some((segment) => segment === "" || segment === "." || segment === "..");
}

/** Extract a controlled `{ files: [{ path, content }] }` payload from a model reply. */
export function parseControlledActions(
  raw: string,
):
  | { readonly ok: true; readonly payload: ControlledEditPayload }
  | { readonly ok: false; readonly error: string } {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  const candidate = fenced ? fenced[1]!.trim() : trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return { ok: false, error: "Response did not contain a JSON object." };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate.slice(start, end + 1));
  } catch (error) {
    return {
      ok: false,
      error: `Invalid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    !Array.isArray((parsed as { files?: unknown }).files)
  ) {
    return {
      ok: false,
      error: 'JSON must include a "files" array of { "path", "content" } objects.',
    };
  }
  const files: Array<ControlledFileAction> = [];
  for (const entry of (parsed as { files: ReadonlyArray<unknown> }).files) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      typeof (entry as { path?: unknown }).path !== "string" ||
      typeof (entry as { content?: unknown }).content !== "string"
    ) {
      return { ok: false, error: 'Each item in "files" must have string "path" and "content".' };
    }
    files.push({
      path: (entry as { path: string }).path.replace(/^\.\//, ""),
      content: (entry as { content: string }).content,
    });
  }
  if (files.length === 0) {
    return { ok: false, error: '"files" array was empty.' };
  }
  return { ok: true, payload: { files } };
}

/**
 * Apply controlled file replacements strictly inside `allowedFiles`, rejecting path traversal,
 * test files, oversized files, and sibling workers' files.
 */
export function applyControlledActions(
  baseFiles: Readonly<Record<string, string>>,
  payload: ControlledEditPayload,
  allowedFiles: ReadonlySet<string>,
):
  | { readonly ok: true; readonly files: Record<string, string> }
  | { readonly ok: false; readonly error: string } {
  const next: Record<string, string> = { ...baseFiles };
  for (const action of payload.files) {
    if (!isSafeFixturePath(action.path)) {
      return { ok: false, error: `Refused unsafe path "${action.path}".` };
    }
    if (!allowedFiles.has(action.path)) {
      return {
        ok: false,
        error: `Refused write to non-allowlisted file "${action.path}" (allowed: ${[...allowedFiles].join(", ")}).`,
      };
    }
    if (Buffer.byteLength(action.content, "utf8") > MAX_FILE_BYTES) {
      return { ok: false, error: `Refused oversized file "${action.path}".` };
    }
    next[action.path] = action.content;
  }
  return { ok: true, files: next };
}

const RUNNER_SOURCE = [
  'import { behaviorTests, regressionTests } from "./tests.mjs";',
  "",
  "async function runGroup(group) {",
  "  const out = [];",
  "  for (const [name, fn] of Object.entries(group)) {",
  "    try {",
  "      await fn();",
  "      out.push({ name, passed: true });",
  "    } catch (error) {",
  "      out.push({",
  "        name,",
  "        passed: false,",
  '        error: error && typeof error === "object" && "message" in error ? String(error.message) : String(error),',
  "      });",
  "    }",
  "  }",
  "  return out;",
  "}",
  "",
  "const behavior = await runGroup(behaviorTests);",
  "const regression = await runGroup(regressionTests);",
  "process.stdout.write(JSON.stringify({ behavior, regression }));",
  "",
].join("\n");

/**
 * Execute deterministic tests against synthetic fixture code inside a Node permission sandbox:
 * - read access restricted strictly to the temporary sandbox folder
 * - zero filesystem write, child_process, worker_thread, or eval/new Function permissions
 * - clean empty environment and hard timeout
 */
export function runIsolatedTests(
  files: Readonly<Record<string, string>>,
  testModule: string,
  timeoutMs = 5_000,
): IsolatedTestResult {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "swarm-sizing-sandbox-"));
  const sandboxDir = NodeFS.realpathSync(tempDir);
  try {
    for (const [relPath, content] of Object.entries(files)) {
      if (!isSafeFixturePath(relPath)) {
        return {
          ok: false,
          behaviorPassed: false,
          regressionPassed: false,
          behavior: [],
          regression: [],
          harnessError: `Unsafe fixture path: ${relPath}`,
        };
      }
      const fullPath = NodePath.join(sandboxDir, relPath);
      NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
      NodeFS.writeFileSync(fullPath, content, "utf8");
    }
    NodeFS.writeFileSync(NodePath.join(sandboxDir, "tests.mjs"), testModule, "utf8");
    const runnerPath = NodePath.join(sandboxDir, "runner.mjs");
    NodeFS.writeFileSync(runnerPath, RUNNER_SOURCE, "utf8");

    const proc = NodeChildProcess.spawnSync(
      process.execPath,
      [
        "--permission",
        `--allow-fs-read=${sandboxDir}`,
        "--disallow-code-generation-from-strings",
        runnerPath,
      ],
      {
        cwd: sandboxDir,
        env: {},
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: 2 << 20,
      },
    );
    if (proc.error) {
      return {
        ok: false,
        behaviorPassed: false,
        regressionPassed: false,
        behavior: [],
        regression: [],
        harnessError: proc.error.message,
      };
    }
    if (proc.status !== 0) {
      return {
        ok: false,
        behaviorPassed: false,
        regressionPassed: false,
        behavior: [],
        regression: [],
        harnessError: (proc.stderr || proc.stdout || `Exit code ${proc.status}`)
          .trim()
          .slice(0, 800),
      };
    }
    const parsed = JSON.parse(proc.stdout) as {
      readonly behavior: ReadonlyArray<TestCaseOutcome>;
      readonly regression: ReadonlyArray<TestCaseOutcome>;
    };
    const behaviorPassed =
      parsed.behavior.length > 0 && parsed.behavior.every((test) => test.passed);
    const regressionPassed =
      parsed.regression.length > 0 && parsed.regression.every((test) => test.passed);
    return {
      ok: behaviorPassed && regressionPassed,
      behaviorPassed,
      regressionPassed,
      behavior: parsed.behavior,
      regression: parsed.regression,
    };
  } catch (error) {
    return {
      ok: false,
      behaviorPassed: false,
      regressionPassed: false,
      behavior: [],
      regression: [],
      harnessError: error instanceof Error ? error.message : String(error),
    };
  } finally {
    NodeFS.rmSync(tempDir, { recursive: true, force: true });
  }
}
