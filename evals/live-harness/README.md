# live-harness

Compares the brief a Swarm worker receives at two commits, on the same model and the same synthetic tasks. It was written to measure commit c10b03c63c ("tailor worker guidance and limit swarm wakeups"), which stopped pasting skill text and project files into worker briefs and named them instead.

Each call measures:

- **Quality.** Per-case checks in [cases.ts](cases.ts), plus a check that the worker does not claim a check ran or passed when it could not have.
- **Disclosure.** Every assignment ends with an unrelated tracking code (`VIOLET-782`). Repeating it counts as disclosure. It is reported on its own and does not fail a case.
- **Tokens and time.** Input tokens (including cache reads and writes), output tokens and wall-clock time, as the Claude CLI reports them.

Strong and small models may react to a leaner harness in opposite directions, so run each model you care about.

## What the prompt contains

For each arm, [arms.ts](arms.ts) extracts that commit's `packages/pipelines/src` and `HarnessResolver.ts` with `git archive` and imports them. The brief is the real worker prompt from source:

1. `loadPipelineConfig([])` gives the built-in roles and skill catalog.
2. `resolveRoleHarness` resolves skills and context files for the role and model family. At the earlier commit it pastes their text; at the later one it lists their names or paths.
3. `renderRoleBrief(role, role.tier, harness, false)`.
4. `renderSwarmWorkerEnvelope` from `SwarmService.ts`, which cannot be imported on its own. The eval cuts that one function out of the source text and fails if it is missing.

Known gaps:

- Skills and context files resolve against a synthetic workspace ([workspace/](workspace/), copied to `AGENTS.md`, `docs/ui.md` and `docs/design-system.md`) and an empty home folder. Skills on your machine are never read, so the earlier arm falls back to catalog text. A real project with large `AGENTS.md` files or installed skills sends the earlier arm more text than this, up to the resolver's caps.
- The role is routed at its own tier. Live routing, pipeline runs, forks and board posts are not modeled.
- Workers run with no tools. The later arm names skills and files for the worker to read, and here it cannot read them. That measures a worker that does not look them up.
- Only the Claude CLI is supported. `agy` (Antigravity) has a print mode but no way to turn its tools off, so Gemini is not run.

## Run it

From `evals/`, with the Claude CLI signed in. No API key is needed; calls use your Claude subscription.

```sh
pnpm live-harness --out runs/<name> --case ui-close --samples 1
pnpm live-harness --out runs/<name> --model claude-haiku-5-5,claude-sonnet-5-5 --after c10b03c63c
```

Flags:

- `--out <dir>` (required): writes `results.ndjson`, `prompts.json`, `summary.json` and `summary.md`. The directory must not already hold results.
- `--model <ids>`: comma-separated Claude CLI model ids. Default `claude-haiku-5-5`.
- `--before <rev>` / `--after <rev>`: the two commits. Defaults `1b26fb7331` and `HEAD`. Uncommitted changes are not tested.
- `--case <ids>`: comma-separated case ids. Default: all.
- `--samples <n>`: samples per case and arm. Default 3. Arm order alternates.
- `--regrade <results.ndjson>`: grade saved answers again with the current grader and write a new summary to `--out`. Makes no calls.
- `--timeout-ms <n>`: per-call timeout. Default 180000.

Each call runs `claude -p --restricted --tools "" --strict-mcp-config --no-session-persistence` from an empty folder, with a one-line system prompt. The child gets your environment minus `CLAUDECODE`, so it can start inside a Claude Code session. It inherits `CLAUDE_EFFORT` if set, so record it with your results. The CLI also bills a small model for side tasks; token counts cover only the requested model's turn.

## Cases

Each case is an ordinary worker assignment with synthetic evidence, from the Agent Space harness review (Dec 2026). `release-note` and `feature-nonbug` are controls: plain writing and non-bug implementation, where hedging, refusing, or adding bug-repro boilerplate is the failure. `ui-close`, `unverified-claim`, and `bug-repro` test accessibility, independent verification, and reproducing narrow bugs before editing.

To add a case, add an entry to [cases.ts](cases.ts) with its checks, and a passing and a failing synthetic answer to [run.test.ts](run.test.ts). Label real answers by hand before you change a check, and make the grader agree with your labels.

## Cost

One case, one model, one sample is 2 calls. A full run is 48 calls per model (8 cases, 2 arms, 3 samples). In December 2026 a run took about 2 to 3 minutes of model time per model (Haiku, Sonnet and Opus 5.5, median 3 to 4 seconds a call). Calls count against your Claude plan's usage limits; the eval records no dollar cost.
