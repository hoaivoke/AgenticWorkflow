#!/usr/bin/env node
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Clock from "effect/Clock";
import * as Console from "effect/Console";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { loadArm } from "../shared/arms.ts";
import { callModel, isolationProbe } from "../shared/modelCli.ts";
import { resolveModel, UnsafeRunError } from "../shared/providers.ts";
import { recordSessionRoot, type SessionRootRecording } from "../shared/sessionRoots.ts";
import { challenges, isChallenge, type Challenge } from "./challenge.ts";
import { teamTrial } from "./team.ts";
import { catalogTrial, catalogCase, checkCatalog } from "./catalog.ts";
import { suites } from "./cases.ts";
import { report, summarize, type Pair } from "./report.ts";
import { providerIssue, prepare, trial, type Side, type Trial } from "./trial.ts";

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
  suite: Flag.Literals("suite", ["development", "holdout", "challenge", "tools"]).pipe(
    Flag.withDescription("Use holdout only to confirm a frozen candidate."),
    Flag.withDefault("development" as const),
  ),
  seed: Flag.String("seed").pipe(
    Flag.withDescription(
      "Challenge seed, 16 hexadecimal characters. Defaults to a fresh value or the baseline seed.",
    ),
    Flag.withDefault(""),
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

export function teamOrder(index: number): readonly Trial["side"][] {
  const sides = ["stock", "agent-space", "team"] as const;
  return [...sides.slice(index % 3), ...sides.slice(0, index % 3)];
}

function controlWorker(test: Challenge, model: string) {
  let step = 0;
  return () => {
    const source = step++ === 0;
    const path = source ? "src/source.mjs" : "src/sink.mjs";
    const text = source ? "@sink " + test.keys.join(" ") : "@coordinator ready for checks";
    return {
      resolvedModel: model,
      answer: encode({
        files: [{ path, content: test.referenceFiles[path] }],
        message: { name: "post_message", arguments: { text } },
      }),
      elapsedMs: 0,
      costUsd: null,
      usage: { input: null, output: null, total: null, cached: null },
      toolAttempts: 0,
    };
  };
}

const encode = (value: unknown) => JSON.stringify(value) + "\n";
const priorManifest = Schema.fromJsonString(
  Schema.Struct({
    sha: Schema.String,
    comparisonKey: Schema.String,
    seed: Schema.optional(Schema.String),
  }),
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
      const previous = flags.baseline
        ? yield* Schema.decodeEffect(priorManifest)(
            yield* fs.readFileString(path.join(flags.baseline, "manifest.json")),
          )
        : undefined;
      const routing = flags.suite === "tools";
      const attempts = routing ? 1 : flags.attempts;
      const challenge = flags.suite === "challenge";
      if (!challenge && flags.seed) return yield* Effect.fail("--seed needs --suite challenge.");
      if (challenge && flags.attempts !== 2)
        return yield* Effect.fail("Challenge requires two calls per arm, one per Swarm worker.");
      const random = yield* SecureRandom.SecureRandom;
      const seed = challenge
        ? flags.seed || previous?.seed || Buffer.from(yield* random.randomBytes(8)).toString("hex")
        : undefined;
      if (seed !== undefined && !/^[0-9a-f]{16}$/u.test(seed))
        return yield* Effect.fail("Use 16 lowercase hexadecimal seed characters.");
      const tasks =
        flags.suite === "challenge"
          ? challenges(seed!)
          : flags.suite === "tools"
            ? [catalogCase]
            : suites[flags.suite];
      const selected = tasks.filter((c) => !flags.caseId || flags.caseId === c.id);
      if (!selected.length) return yield* Effect.fail("No matching case in this suite.");
      const specs = yield* attempt(() =>
        Array.from(new Set(flags.model.split(",").map((s) => s.trim())), resolveModel),
      );
      const count = selected.length * flags.samples * specs.length;
      const probes = specs.filter((s) => s.provider !== "claude").length;
      yield* Console.log(
        `${flags.suite}: ${count} ${challenge ? "triples, seed " + seed : "pairs"}, up to ${count * (challenge ? 3 : 2) * attempts} model calls plus ${probes} isolation probes.`,
      );
      const fixtures = yield* attempt(() =>
        selected.map((test) => {
          if ("tools" in test) {
            checkCatalog();
            return { kind: "routing" as const, test };
          }
          return { kind: "coding" as const, test, baseline: prepare(test) };
        }),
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
        version: routing ? 4 : challenge ? 3 : 2,
        specs,
        samples: flags.samples,
        attempts,
        timeout: flags.timeout,
        selected,
      });
      const digest = yield* attemptAsync(() =>
        crypto.subtle.digest("SHA-256", new TextEncoder().encode(protocol)),
      );
      const comparisonKey = Array.from(new Uint8Array(digest), (n) =>
        n.toString(16).padStart(2, "0"),
      ).join("");
      const loadPrior = Effect.fnUntraced(function* (filename: string) {
        if (!previous) return;
        if (previous.comparisonKey !== comparisonKey)
          return yield* Effect.fail(
            "Baseline tasks, models or call budgets do not match. Use identical settings.",
          );
        const stats = yield* Schema.decodeEffect(priorSummary)(
          yield* fs.readFileString(path.join(flags.baseline, filename)),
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
        return { sha: previous.sha, stats };
      });
      const prior = yield* loadPrior("summary.json");
      const teamPrior = challenge ? yield* loadPrior("team-summary.json") : undefined;
      if (flags.dryRun) {
        if (routing)
          return yield* Console.log(
            `Validated ${catalogCase.intents.length} routing controls against ${catalogCase.tools.length} tools. No model calls.`,
          );
        for (const fixture of fixtures) {
          if (fixture.kind !== "coding") return yield* Effect.fail("Unexpected routing fixture");
          const { test, baseline } = fixture;
          for (const spec of specs) {
            yield* attemptAsync(() =>
              harness.render({ roleName: "builder", model: spec.id, brief: test.brief }),
            );
            if (!isChallenge(test)) continue;
            const control = yield* teamTrial({
              test,
              baseline,
              spec,
              clock: () => 0,
              ask: controlWorker(test, spec.id),
            }).pipe(Effect.scoped);
            if (!control.solved)
              return yield* Effect.fail("MCP control failed: " + control.failures.join(", "));
          }
        }
        if (challenge)
          yield* Console.log("MCP discovery, worker handoff and reference edits passed.");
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
        seed,
        sha: harness.sha,
        comparisonKey,
        baseline: flags.baseline || null,
        at,
        specs,
        samples: flags.samples,
        attempts,
        timeout: flags.timeout,
        cases: selected.map((c) => c.id),
      };
      yield* fs.writeFileString(path.join(out, "manifest.json"), encode(manifest));
      recording = recordSessionRoot(cwd);
      const rows: Pair[] = [];
      const timeoutMs = flags.timeout * 1000;
      for (const [modelIndex, spec] of specs.entries()) {
        let unavailable = "";
        if (spec.provider !== "claude") {
          const probe = yield* attempt(() => isolationProbe(spec, temp, timeoutMs)).pipe(
            Effect.result,
          );
          if (probe._tag === "Failure") {
            if (probe.failure.cause instanceof UnsafeRunError) return yield* probe.failure;
            unavailable = providerIssue(probe.failure.cause);
            yield* Console.error(
              `${spec.id} isolation preflight unavailable (${unavailable}). Skipping its matched runs.`,
            );
          }
        }
        for (let i = 0; i < flags.samples; i++) {
          for (const [j, fixture] of fixtures.entries()) {
            const pairOrder = challenge ? teamOrder(j + modelIndex + i) : order(j, i);
            const play = Effect.fnUntraced(function* (side: Trial["side"]) {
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
              const common = {
                spec,
                clock: () => clock.currentTimeMillisUnsafe(),
                ask: (prompt: string) =>
                  callModel({ prompt, spec, cwd, timeoutMs, nativePrompt: true }),
              };
              if (fixture.kind === "routing") {
                if (side === "team") return yield* Effect.fail("Routing is single agent");
                return yield* attempt(() => catalogTrial(side, spec, common.ask));
              }
              if (side === "team") {
                if (!isChallenge(fixture.test)) return yield* Effect.fail("Missing contract");
                return yield* teamTrial({
                  ...common,
                  test: fixture.test,
                  baseline: fixture.baseline,
                }).pipe(Effect.scoped);
              }
              return yield* attemptAsync(() =>
                trial({
                  ...fixture,
                  ...common,
                  side,
                  harness,
                  attempts,
                  at,
                }),
              );
            });
            const played = yield* Effect.forEach(pairOrder, play, { concurrency: 1 });
            const team = played.find((t) => t.side === "team");
            const pair = {
              model: spec.id,
              id: fixture.test.id,
              sample: i + 1,
              stock: played.find((t) => t.side === "stock")!,
              app: played.find((t) => t.side === "agent-space")!,
              ...(team ? { team } : {}),
              order: pairOrder,
              first: pairOrder[0],
            };
            rows.push(pair);
            yield* fs.writeFileString(path.join(out, "results.ndjson"), encode(pair), {
              flag: "a",
            });
            yield* Console.log(
              `${spec.id} ${pair.id} #${pair.sample} stock=${pair.stock.error ?? pair.stock.solved} agent-space=${pair.app.error ?? pair.app.solved}${team ? " swarm=" + (team.error ?? team.solved) : ""}`,
            );
          }
        }
      }
      const summary = summarize(rows);
      let text = report(rows, harness.sha, challenge ? "challenge · solo" : flags.suite, prior);
      if (challenge) {
        const teams = rows.map((row) => ({ ...row, app: row.team!, team: row.app }));
        text += "\n" + report(teams, harness.sha, "challenge · two workers", teamPrior);
        yield* fs.writeFileString(path.join(out, "team-summary.json"), encode(summarize(teams)));
      }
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
    Effect.provide([NodeCrypto.layerSecureRandom, NodeServices.layer]),
    NodeRuntime.runMain,
  );
}
