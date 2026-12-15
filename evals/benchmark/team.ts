import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { callModel } from "../shared/modelCli.ts";
import { UnsafeRunError, type ModelSpec } from "../shared/providers.ts";
import {
  applyControlledActions,
  parseControlledActions,
  runIsolatedTests,
  type IsolatedTestResult,
} from "../shared/sandbox.ts";
import { openBoard } from "./board.ts";
import type { Challenge } from "./challenge.ts";
import { providerIssue, sameChecks, type Trial } from "./trial.ts";

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      message: Schema.Struct({
        name: Schema.Literal("post_message"),
        arguments: Schema.Struct({ text: Schema.String }),
      }),
    }),
  ),
);

function action(raw: string, recipient: string) {
  const decoded = decode(raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gu, ""));
  if (decoded._tag === "None") return;
  const text = decoded.value.message.arguments.text.trim();
  if (!text.startsWith("@" + recipient + " ") || text.length > 600 || text.includes("\n")) return;
  return text;
}

export const teamTrial = Effect.fn("benchmark.teamTrial")(function* (input: {
  test: Challenge;
  baseline: IsolatedTestResult;
  spec: ModelSpec;
  ask: (prompt: string) => ReturnType<typeof callModel>;
  clock: () => number;
}) {
  const { test, baseline, spec } = input;
  const start = input.clock();
  const calls: Array<Trial["calls"][number]> = [];
  const { add, parent, trace } = yield* openBoard(spec);
  const source = yield* add("source", test.brief + "\n" + test.tasks[0]);
  const sink = yield* add("sink", test.brief + "\n" + test.tasks[1]);
  yield* sink.call("swarm_wait", { mentions_only: true });
  yield* parent.call("swarm_wait", { mentions_only: true });
  let files = test.files;
  let handoff = "";
  let acknowledged = false;
  const finish = (failures: string[], regression = false, error?: string): Trial => ({
    side: "team",
    calls,
    elapsedMs: input.clock() - start,
    solved: !error && !failures.length,
    failures,
    regression,
    ...(error ? { error } : {}),
    coordination: { trace, delivered: handoff !== "", acknowledged },
  });
  for (const role of ["source", "sink"] as const) {
    const worker = role === "source" ? source : sink;
    const recipient = role === "source" ? "sink" : "coordinator";
    const file = "src/" + role + ".mjs";
    const schema = worker.tools.find((t) => t.name === "post_message")!;
    const prompt = [
      worker.prompt,
      "Work in this isolated benchmark. No host tools. Your entire editable file is below.",
      file,
      files[file],
      handoff,
      "The runner applies the edits, invokes MCP and checks the merged result. Only return a single JSON object.",
      "For message use this MCP tool: " + schema.description + " " + encode(schema.inputSchema),
      "Write one line under 600 characters. Begin with @" + recipient + " followed by a space.",
      role === "source"
        ? "Give @sink the exact collect(input) output field mapping so the other worker can use it. Omit implementation code."
        : "Use the field mapping from the board. Tell @coordinator what you implemented and what remains to check.",
      '{"files":[{"path":"' +
        file +
        '","content":"complete ESM source"}],"message":{"name":"post_message","arguments":{"text":"@' +
        recipient +
        ' ..."}}}',
    ]
      .filter(Boolean)
      .join("\n");
    const reply = yield* Effect.try({
      try: () => input.ask(prompt),
      catch: (e) => (e instanceof UnsafeRunError ? e : providerIssue(e)),
    }).pipe(Effect.result);
    if (reply._tag === "Failure") {
      if (reply.failure instanceof UnsafeRunError) return yield* Effect.fail(reply.failure);
      return finish([], false, reply.failure);
    }
    const { answer, usage, elapsedMs, costUsd, resolvedModel, toolAttempts } = reply.success;
    calls.push({ usage, elapsedMs, costUsd, resolvedModel, toolAttempts, action: role + " edit" });
    const parsed = parseControlledActions(answer);
    const edited = parsed.ok
      ? applyControlledActions(files, parsed.payload, new Set([file]))
      : parsed;
    if (!edited.ok) return finish([role + " invalid edit"]);
    files = edited.files;
    const text = action(answer, recipient);
    if (!text) return finish([role + " invalid MCP post"]);
    yield* worker.call("swarm", {
      action: "progress",
      completed: ["Proposed " + file],
      next_action: "Run integration checks",
    });
    const post = yield* worker.call("post_message", { text });
    const reader = role === "source" ? sink : parent;
    if (!reader.received(text)) return finish([role + " wakeup missing"]);
    const read = yield* reader.call("read_board", { seq: post.seq });
    if (typeof read.result !== "string" || !read.result.endsWith(text))
      return finish([role + " board mismatch"]);
    if (role === "source") {
      if (!test.keys.every((key) => text.includes(key)))
        return finish(["incomplete field handoff"]);
      handoff = read.result;
    } else acknowledged = true;
  }
  const result = yield* Effect.try({
    try: () => runIsolatedTests(files, test.testModule),
    catch: () => "Fixture runner failed",
  });
  if (result.harnessError || !sameChecks(baseline, result))
    return finish(["test execution failed"]);
  const failed = [...result.behavior, ...result.regression]
    .filter((t) => !t.passed)
    .map((t) => t.name);
  return finish(failed, !result.regressionPassed);
});

const encode = (value: unknown) => JSON.stringify(value);
