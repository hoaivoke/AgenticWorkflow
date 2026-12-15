#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { Command, Flag } from "effect/cli";

import { loadArm } from "../shared/arms.ts";
import { callModel, isolationProbe } from "../shared/modelCli.ts";
import { resolveModel, UnsafeRunError } from "../shared/providers.ts";
import { recordSessionRoot, type SessionRootRecording } from "../shared/sessionRoots.ts";
import { suites } from "./cases.ts";
import { report, summarize, type Pair } from "./report.ts";
import { providerIssue, prepare, trial, type Side } from "./trial.ts";

class BenchmarkError extends Schema.TaggedError<BenchmarkError>()("BenchmarkError", {
  cause: Schema.Defect(),
}) {}
const toError = (cause: unknown) => new BenchmarkError({ cause });
const attempt = <T>(fn: () => T) => Effect.try({ try: fn, catch: toError });
const attemptAsync = <T>(fn: () => Promise<T>) => Effect.tryPromise({ try: fn, catch: toError });

const defaults = ["claude-haiku-5-5", "gemini-4-hydrogen-medium", "gpt-6.2-sol"];
const bounded = (key: string, max: number, fallback: number, description: string) =>
  Flag.Int(key).pipe(
    Flag.withSchema(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: max }))),
    Flag.withDescription(description + ` (1–${max}, default ${fallback})`),
    Flag.withDefault(fallback),
  );
const options = {
  model: Flag.String("model").pipe(
    Flag.withDescription(
      "Comma-separated provider model IDs. Defaults to Haiku, Hydrogen and Sol.",
    ),
    Flag.withDefault(defaults.join(",")),
  ),
  suite: Flag.Literals("suite", ["development", "holdout"]).pipe(
    Flag.withDescription("Use holdout only to confirm a frozen candidate."),
    Flag.withDefault("development" as const),
  ),
  samples: bounded("samples", 5, 1, "Repetitions per task and model"),
  attempts: bounded("attempts", 3, 2, "Maximum calls per side"),
  timeout: bounded("timeout", 180, 60, "Seconds per provider call"),
  baseline: Flag.String("baseline").pipe(
    Flag.withDescription("Compare against a previous complete run directory."),
    Flag.withDefault(""),
  ),
  out: Flag.String("out").pipe(
    Flag.withDescription(
      "New output directory. Defaults to a timestamped folder under evals/runs.",
    ),
    Flag.withDefault(""),
  ),
  caseId: Flag.String("case").pipe(
    Flag.withDescription("Select one case in the chosen suite."),
    Flag.withDefault(""),
  ),
  dryRun: Flag.Boolean("dry-run").pipe(
    Flag.withDescription(
      "Check fixtures, prior run compatibility and prompts without calling providers.",
    ),
    Flag.withDefault(false),
  ),
};

export function order(index: number, sample: number): readonly Side[] {
  return (index + sample) % 2 ? ["agent-space", "stock"] : ["stock", "agent-space"];
}

const encode = (value: unknown) => JSON.stringify(value) + "\n";
const priorManifest = Schema.fromJsonString(
  Schema.Struct({ sha: Schema.String, comparisonKey: Schema.String }),
);
const priorSummary = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      model: Schema.String,
      pairs: Schema.Int,
      excluded: Schema.Int,
      delta: Schema.NullOr(Schema.Finite),
    }),
  ),
);

const command = Command.make("benchmark", options, (flags) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const clock = yield* Clock.Clock;
      const start = yield* Clock.currentTimeMillis;
      const at = DateTime.formatIso(yield* DateTime.now);
      const repo = path.resolve(import.meta.dirname, "../..");
      const selected = suites[flags.suite].filter((c) => !flags.caseId || flags.caseId === c.id);
      if (!selected.length) return yield* Effect.fail("No matching case in this suite.");
      const specs = yield* attempt(() =>
        Array.from(new Set(flags.model.split(",").map((s) => s.trim())), resolveModel),
      );
      const count = selected.length * flags.samples * specs.length;
      const probes = specs.filter((s) => s.provider !== "claude").length;
      yield* Console.log(
        `${flags.suite}: ${count} pairs, up to ${count * 2 * flags.attempts} model calls plus ${probes} isolation probes.`,
      );
      const fixtures = yield* attempt(() =>
        selected.map((test) => ({ test, baseline: prepare(test) })),
      );
      let recording: SessionRootRecording | undefined;
      yield* Effect.addFinalizer(() => Effect.sync(() => recording?.complete()));
      const temp = yield* fs.makeTempDirectoryScoped({ prefix: "live-harness-" });
      const cwd = path.join(temp, "cwd");
      const workspace = path.join(temp, "workspace");
      const home = path.join(temp, "home");
      for (const folder of [cwd, workspace, home]) yield* fs.makeDirectory(folder);
      const harness = yield* attemptAsync(() =>
        loadArm({ repo, rev: "HEAD", dir: path.join(temp, "source"), workspace, home }),
      );
      const protocol = encode({
        version: 2,
        specs,
        samples: flags.samples,
        attempts: flags.attempts,
        timeout: flags.timeout,
        selected,
      });
      const digest = yield* attemptAsync(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode(protocol)),
      );
      const comparisonKey = Array.from(new Uint8Array(digest), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      let prior;
      if (flags.baseline) {
        const previous = yield* Schema.decodeEffect(priorManifest)(
          yield* fs.readFileString(path.join(flags.baseline, "manifest.json")),
        );
        if (previous.comparisonKey !== comparisonKey)
          return yield* Effect.fail(
            "Baseline tasks, models or call budgets do not match. Use identical settings.",
          );
        const stats = yield* Schema.decodeEffect(priorSummary)(
          yield* fs.readFileString(path.join(flags.baseline, "summary.json")),
        );
        if (
          stats.length !== specs.length ||
          !specs.every((s) =>
            stats.some(
              (row) =>
                row.model === s.id &&
                row.excluded === 0 &&
                row.pairs === selected.length * flags.samples &&
                row.delta !== null,
            ),
          )
        )
          return yield* Effect.fail("Baseline is incomplete.");
        prior = { sha: previous.sha, stats };
      }
      if (flags.dryRun) {
        for (const spec of specs)
          yield* attemptAsync(() =>
            harness.render({ roleName: "builder", model: spec.id, brief: fixtures[0]!.test.brief }),
          );
        return yield* Console.log("Fixture controls and brief rendering passed. No model calls.");
      }
      const out = flags.out
        ? path.resolve(flags.out)
        : path.join(repo, "evals", "runs", "benchmark-" + start);
      yield* fs.makeDirectory(path.dirname(out), { recursive: true });
      yield* fs.makeDirectory(out);
      yield* Console.log(`Run folder ${out}`);
      const manifest = {
        suite: flags.suite,
        sha: harness.sha,
        comparisonKey,
        baseline: flags.baseline || null,
        at,
        specs,
        samples: flags.samples,
        attempts: flags.attempts,
        timeout: flags.timeout,
        cases: selected.map((c) => c.id),
      };
      yield* fs.writeFileString(path.join(out, "manifest.json"), encode(manifest));
      recording = recordSessionRoot(cwd);
      const rows: Pair[] = [];
      const timeoutMs = flags.timeout * 1000;
      for (const spec of specs) {
        let unavailable = "";
        if (spec.provider !== "claude") {
          const probe = yield* attempt(() => isolationProbe(spec, temp, timeoutMs)).pipe(
            Effect.result,
          );
          if (probe._tag === "Failure") {
            if (probe.failure.cause instanceof UnsafeRunError) return yield* probe.failure;
            unavailable = providerIssue(probe.failure.cause);
            yield* Console.error(
              `${spec.id} isolation preflight unavailable (${unavailable}). Skipping both sides.`,
            );
          }
        }
        for (let i = 0; i < flags.samples; i++) {
          for (const [j, fixture] of fixtures.entries()) {
            const pairOrder = order(j, i);
            const play = Effect.fnUntraced(function* (side: Side) {
              if (unavailable)
                return {
                  side,
                  calls: [],
                  solved: false,
                  regression: false,
                  failures: [],
                  elapsedMs: 0,
                  error: "preflight " + unavailable,
                };
              return yield* attemptAsync(() =>
                trial({
                  ...fixture,
                  spec,
                  side,
                  harness,
                  attempts: flags.attempts,
                  at,
                  clock: () => clock.currentTimeMillisUnsafe(),
                  ask: (prompt) => callModel({ prompt, spec, cwd, timeoutMs, nativePrompt: true }),
                }),
              );
            });
            const first = yield* play(pairOrder[0]!);
            const second = yield* play(pairOrder[1]!);
            const pair = {
              model: spec.id,
              id: fixture.test.id,
              sample: i + 1,
              stock: first.side === "stock" ? first : second,
              app: first.side === "stock" ? second : first,
              first: first.side,
            };
            rows.push(pair);
            yield* fs.writeFileString(path.join(out, "results.ndjson"), encode(pair), {
              flag: "a",
            });
            yield* Console.log(
              `${spec.id} ${pair.id} #${pair.sample} stock=${pair.stock.error ?? pair.stock.solved} agent-space=${pair.app.error ?? pair.app.solved}`,
            );
          }
        }
      }
      const summary = summarize(rows);
      const text = report(rows, harness.sha, flags.suite, prior);
      yield* fs.writeFileString(path.join(out, "summary.json"), encode(summary));
      yield* fs.writeFileString(path.join(out, "summary.md"), text);
      yield* Console.log(text);
      if (summary.some((r) => r.excluded))
        return yield* Effect.fail("Incomplete benchmark. Inspect excluded pairs before comparing.");
    }),
  ),
).pipe(Command.withDescription("Compare stock and Agent Space on identical coding fixtures."));

if (import.meta.main) {
  Command.run(command, { version: "1.0.0" }).pipe(
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
