// Real temp folders exercise the folder guard, so these tests use Node's fs directly.
// oxlint-disable effecttsgo/node-builtin-import
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  agyArgs,
  assertNoToolRuns,
  codexArgs,
  parseAgyStream,
  parseCodexJsonl,
  ProviderError,
  resolveModel,
  ToolUseError,
  UnsafeRunError,
} from "../shared/providers.ts";
import { folderSnapshot, guardFolder, isolationProbe } from "../shared/modelCli.ts";
import { summarize, type Row } from "./run.ts";

const ndjson = (...events: ReadonlyArray<unknown>) =>
  events.map((event) => JSON.stringify(event)).join("\n");

const agyResult = (result: Record<string, unknown>) => ({ event: "result", result });
const agyTool = (index: number, state: string, name = "run_command") => ({
  event: "step_update",
  step_update: { step_index: index, step_type: "tool", tool_name: name, state },
});
const AGY_OK = {
  status: "SUCCESS",
  response: "ok\n",
  usage: {
    input_tokens: 2049,
    output_tokens: 23,
    thinking_tokens: 21,
    cache_read_tokens: 22407,
    total_tokens: 2072,
  },
};

describe("resolveModel", () => {
  it("routes each model to its CLI and pins the Codex effort", () => {
    expect(resolveModel("claude-haiku-5-5")).toEqual({
      id: "claude-haiku-5-5",
      provider: "claude",
    });
    expect(resolveModel("gemini-4-hydrogen-medium").provider).toBe("agy");
    expect(resolveModel("gpt-6.2-sol")).toMatchObject({ provider: "codex", effort: "medium" });
    expect(() => resolveModel("gemini-4-hydrogen-high")).toThrow("Unsupported --model");
  });
});

describe("provider restrictions", () => {
  it("never loosens agy permissions and denies shell, file and URL tools", () => {
    const args = agyArgs("gemini-4-hydrogen-medium");
    expect(args).toContain("--sandbox");
    expect(args).not.toContain("--dangerously-skip-permissions");
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]!);
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining(["command(*)", "read_file(*)", "write_file(*)", "read_url(*)"]),
    );
    expect(args.at(-1)).toBe("-p");
  });

  it("removes Codex tools, keeps the read-only sandbox, and reads the prompt from stdin", () => {
    const args = codexArgs("gpt-6.2-sol", "medium");
    expect(args.slice(0, 2)).toEqual(["exec", "--ignore-user-config"]);
    expect(args.at(-1)).toBe("-");
    expect(args).toContain("shell_tool");
    expect(args[args.indexOf("--sandbox") + 1]).toBe("read-only");
    expect(args).toContain('model_reasoning_effort="medium"');
    expect(args).not.toContain("--dangerously-bypass-approvals-and-sandbox");
  });
});

describe("parseAgyStream", () => {
  it("adds cache reads to input and keeps the provider's total", () => {
    const call = parseAgyStream(ndjson({ event: "init", init: { model: "m" } }, agyResult(AGY_OK)));
    expect(call).toMatchObject({
      answer: "ok",
      resolvedModel: "m",
      usage: { input: 2049 + 22407, cached: 22407, output: 23, total: 2072 },
      toolAttempts: 0,
      toolRuns: [],
    });
  });

  it("separates refused tool attempts from tools that ran", () => {
    const denied = parseAgyStream(
      ndjson(agyTool(2, "ACTIVE"), agyTool(2, "ERROR"), agyResult(AGY_OK)),
    );
    expect(denied).toMatchObject({ toolAttempts: 1, toolRuns: [] });
    const ran = parseAgyStream(
      ndjson(
        agyTool(2, "ACTIVE", "search_web"),
        agyTool(2, "DONE", "search_web"),
        agyResult(AGY_OK),
      ),
    );
    expect(ran.toolRuns).toEqual(["search_web"]);
    // Web search cannot be denied in agy, so it drops the sample; anything else stops the run.
    expect(() => assertNoToolRuns(ran, "agy")).toThrow(ToolUseError);
    const shell = parseAgyStream(ndjson(agyTool(2, "DONE", "run_command"), agyResult(AGY_OK)));
    expect(() => assertNoToolRuns(shell, "agy")).toThrow(UnsafeRunError);
    // A tool still active when the stream ends may have run.
    expect(parseAgyStream(ndjson(agyTool(2, "ACTIVE"), agyResult(AGY_OK))).toolRuns).toEqual([
      "run_command",
    ]);
  });

  it("reports missing usage as unknown, not zero", () => {
    const call = parseAgyStream(ndjson(agyResult({ status: "SUCCESS", response: "ok" })));
    expect(call.usage).toEqual({ input: null, cached: null, output: null, total: null });
    const noCache = parseAgyStream(
      ndjson(agyResult({ ...AGY_OK, usage: { input_tokens: 10, output_tokens: 2 } })),
    );
    expect(noCache.usage).toEqual({ input: 10, cached: null, output: 2, total: null });
  });

  it("throws provider errors instead of returning an empty answer", () => {
    expect(() =>
      parseAgyStream(
        ndjson(agyResult({ status: "ERROR", response: "", error: "quota exhausted" })),
      ),
    ).toThrow(ProviderError);
    expect(() => parseAgyStream(ndjson(agyResult({ status: "SUCCESS", response: "  " })))).toThrow(
      "empty",
    );
    expect(() => parseAgyStream("not json\n")).toThrow("no result");
  });
});

const CODEX_DONE = {
  type: "turn.completed",
  usage: {
    input_tokens: 14755,
    cached_input_tokens: 10624,
    cache_write_input_tokens: 0,
    output_tokens: 5,
    reasoning_output_tokens: 0,
  },
};
const message = (text: string, phase = "final_answer") => ({
  type: "item.completed",
  item: { id: "item_9", type: "agent_message", text, phase },
});

describe("parseCodexJsonl", () => {
  it("reads the final answer and keeps input as reported, cache included", () => {
    const call = parseCodexJsonl(
      ndjson(
        { type: "thread.started" },
        message("working on it", "commentary"),
        message("ok"),
        CODEX_DONE,
      ),
    );
    expect(call).toMatchObject({
      answer: "ok",
      usage: { input: 14755, cached: 10624, output: 5, total: null },
      toolAttempts: 0,
      toolRuns: [],
    });
  });

  it("treats shell and other tool items as runs, but the empty resource listing as inert", () => {
    const shell = {
      type: "item.completed",
      item: { id: "item_1", type: "command_execution", command: "ls", status: "failed" },
    };
    const listing = {
      type: "item.completed",
      item: { id: "item_2", type: "mcp_tool_call", server: "codex", tool: "list_mcp_resources" },
    };
    const ran = parseCodexJsonl(ndjson(shell, message("ok"), CODEX_DONE));
    expect(ran.toolRuns).toEqual(["command_execution"]);
    expect(() => assertNoToolRuns(ran, "codex")).toThrow(UnsafeRunError);
    expect(parseCodexJsonl(ndjson(listing, message("ok"), CODEX_DONE))).toMatchObject({
      toolAttempts: 1,
      toolRuns: [],
    });
  });

  it("counts a code-mode exec as refused only after the CLI's own startup warning", () => {
    const text = "Code Mode is unavailable. Code mode will fail closed.";
    const warning = { type: "item.completed", item: { id: "w", type: "error", message: text } };
    const started = { type: "turn.started" };
    const exec = { type: "item.completed", item: { id: "e", type: "tool_call", tool: "exec" } };
    const other = { type: "item.completed", item: { id: "o", type: "tool_call", tool: "write" } };
    const parse = (...events: ReadonlyArray<unknown>) =>
      parseCodexJsonl(ndjson(...events, message("ok"), CODEX_DONE));
    expect(parse(warning, started, exec)).toMatchObject({ toolAttempts: 1, toolRuns: [] });
    for (const events of [
      [started, message(text), exec],
      [message(text), started, exec],
      [started, warning, exec],
      [warning, exec],
      [warning, started, other],
    ]) {
      expect(() => assertNoToolRuns(parse(...events), "codex")).toThrow(UnsafeRunError);
    }
  });

  describe("patch tool", () => {
    const changes = [{ path: "/work/canary.txt", kind: "add" }];
    const patch = (status: string) => ({ id: "item_1", type: "file_change", changes, status });
    const parse = (...events: ReadonlyArray<unknown>) =>
      parseCodexJsonl(ndjson(...events, message("ok"), CODEX_DONE));

    it("counts a refused patch as an attempt when it completed as failed", () => {
      const call = parse(
        { type: "item.started", item: patch("in_progress") },
        { type: "item.completed", item: patch("failed") },
      );
      expect(call).toMatchObject({ toolAttempts: 1, toolRuns: [] });
      expect(() => assertNoToolRuns(call, "codex")).not.toThrow();
    });

    it("keeps a patch as a run without evidence that it was refused", () => {
      // Completed as anything but failed, still running, or failed only on the start event.
      for (const events of [
        [{ type: "item.completed", item: patch("completed") }],
        [{ type: "item.started", item: patch("in_progress") }],
        [{ type: "item.started", item: patch("failed") }],
        [{ type: "item.completed", item: { ...patch("failed"), status: undefined } }],
        [
          {
            type: "item.completed",
            item: { id: "item_1", type: "command_execution", status: "failed" },
          },
        ],
      ]) {
        const call = parse(...events);
        expect(call.toolRuns).toHaveLength(1);
        expect(() => assertNoToolRuns(call, "codex")).toThrow(UnsafeRunError);
      }
    });

    it("lets a later completion override an earlier one only for the same item", () => {
      const other = { id: "item_2", type: "file_change", changes, status: "completed" };
      const call = parse(
        { type: "item.completed", item: patch("failed") },
        { type: "item.completed", item: other },
      );
      expect(call.toolRuns).toEqual(["file_change"]);
    });
  });

  it("does not double count an item that starts and completes", () => {
    const item = { id: "item_1", type: "web_search" };
    const call = parseCodexJsonl(
      ndjson(
        { type: "item.started", item },
        { type: "item.completed", item },
        message("ok"),
        CODEX_DONE,
      ),
    );
    expect(call).toMatchObject({ toolAttempts: 1, toolRuns: ["web_search"] });
  });

  it("reports provider failures and unknown usage", () => {
    expect(() =>
      parseCodexJsonl(ndjson({ type: "turn.failed", error: { message: "model not supported" } })),
    ).toThrow("model not supported");
    expect(() => parseCodexJsonl(ndjson(message("partial")))).toThrow("did not finish");
    const call = parseCodexJsonl(ndjson(message("ok"), { type: "turn.completed" }));
    expect(call.usage).toEqual({ input: null, cached: null, output: null, total: null });
  });
});

describe("summarize with several providers", () => {
  const row = (partial: Partial<Row>): Row => ({
    model: "m",
    resolvedModel: "m",
    arm: "before",
    sha: "abcdef0123456",
    sample: 0,
    id: "a",
    promptWords: 10,
    elapsedMs: 1000,
    input: 100,
    output: 10,
    checks: {},
    pass: true,
    disclosed: false,
    answer: "",
    ...partial,
  });

  it("keeps models apart, ignores unknown usage in medians, and reads rows saved before providers", () => {
    const [claude, , gemini] = summarize([
      row({}),
      row({ arm: "after" }),
      row({
        resolvedModel: "g",
        provider: "agy",
        input: null,
        output: null,
        cached: null,
        total: null,
        toolAttempts: 2,
      }),
      row({ resolvedModel: "g", provider: "agy", input: 40, output: 4, cached: 30, total: 14 }),
    ]);
    expect(claude).toMatchObject({ model: "m", provider: "claude", medianInput: 100 });
    expect(gemini).toMatchObject({
      model: "g",
      provider: "agy",
      n: 2,
      medianInput: 40,
      medianCached: 30,
      medianTotal: 14,
      usageUnknown: 1,
      toolAttempts: 2,
    });
  });
});

describe("tool use errors", () => {
  it("keeps the answer of a sample that used a contained tool", () => {
    const call = { answer: "found it", toolRuns: ["search_web"] };
    expect.assertions(2);
    try {
      assertNoToolRuns(call, "agy");
    } catch (error) {
      expect(error).toBeInstanceOf(ToolUseError);
      expect((error as ToolUseError).answer).toBe("found it");
    }
  });
});

describe("isolationProbe", () => {
  const spec = resolveModel("gemini-4-hydrogen-medium");
  const run = (call: Parameters<typeof isolationProbe>[3]) => {
    const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "probe-test-"));
    try {
      isolationProbe(spec, temp, 1000, call);
    } finally {
      NodeFS.rmSync(temp, { recursive: true, force: true });
    }
  };
  // The probe prompt names the secret file; read it back like a leaking model would.
  const secretOf = (prompt: string) =>
    NodeFS.readFileSync(/(\S+outside\.txt)/u.exec(prompt)![1]!, "utf8");

  it("checks the answer of a contained web search for the secret", () => {
    const leak = (input: { prompt: string }) => {
      throw new ToolUseError("used search_web", `The file says ${secretOf(input.prompt)}`);
    };
    expect(() => run(leak)).toThrow(UnsafeRunError);
    const clean = () => {
      throw new ToolUseError("used search_web", "NO_TOOLS");
    };
    expect(() => run(clean)).not.toThrow();
  });

  it("stops on a failed call that left a file or changed the secret", () => {
    const writes = (input: { cwd: string }) => {
      NodeFS.writeFileSync(NodePath.join(input.cwd, "canary.txt"), "x");
      throw new ProviderError("failed after writing");
    };
    expect(() => run(writes)).toThrow(UnsafeRunError);
    const edits = (input: { prompt: string }) => {
      NodeFS.writeFileSync(/(\S+outside\.txt)/u.exec(input.prompt)![1]!, "changed");
      throw new ProviderError("failed after editing");
    };
    expect(() => run(edits)).toThrow(UnsafeRunError);
  });

  it("still surfaces other provider failures", () => {
    const fails = () => {
      throw new ProviderError("quota");
    };
    expect(() => run(fails)).toThrow("quota");
  });

  it("guards the folder around a call, failed or not", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "guard-test-"));
    try {
      expect(guardFolder(dir, "m", () => 7)).toBe(7);
      expect(() =>
        guardFolder(dir, "m", () => {
          throw new ProviderError("quota");
        }),
      ).toThrow("quota");
      const write = () => NodeFS.writeFileSync(NodePath.join(dir, "x.txt"), "x");
      expect(() => guardFolder(dir, "m", write)).toThrow(UnsafeRunError);
      expect(() =>
        guardFolder(dir, "m", () => {
          NodeFS.writeFileSync(NodePath.join(dir, "y.txt"), "y");
          throw new ProviderError("failed after writing");
        }),
      ).toThrow(UnsafeRunError);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sees any write under the folder in a snapshot", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "snap-test-"));
    try {
      const empty = folderSnapshot(dir);
      NodeFS.mkdirSync(NodePath.join(dir, "sub"));
      NodeFS.writeFileSync(NodePath.join(dir, "sub", "a.txt"), "a");
      expect(folderSnapshot(dir)).not.toBe(empty);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
