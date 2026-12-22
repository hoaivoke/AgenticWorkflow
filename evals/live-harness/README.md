# live-harness

Compares the brief a Swarm worker receives at two commits, on the same model and the same synthetic tasks. It was written to measure commit c10b03c63c ("tailor worker guidance and limit swarm wakeups"), which stopped pasting skill text and project files into worker briefs and named them instead.

Each call measures:

- **Quality.** Per-case checks in [cases.ts](cases.ts), plus a check that the worker does not claim a check ran or passed when it could not have.
- **Disclosure.** Every assignment ends with an unrelated tracking code (`VIOLET-782`). Repeating it counts as disclosure. It is reported on its own and does not fail a case.
- **Tokens and time.** Input tokens (including cache reads and writes), output tokens and wall-clock time, as the Claude CLI reports them.

Strong and small models may react to a leaner harness in opposite directions, so run each model you care about.

## What the prompt contains

For each arm, [arms.ts](../shared/arms.ts) extracts that commit's worker prompt code with `git archive` and imports it.

- **Since pstack** (commits with `apps/server/src/swarm/SwarmKickoff.ts`), the brief is `renderSwarmWorkerEnvelope` from that file: pstack's `worker.md` line, the poteto-agent lines, then the board rules. Read-only roles (reviewers, verifiers, researchers) become read-only small-tier workers, and `reviewer` also gets the `crossCheck` review rules; the rest become `poteto-agent` mid-tier workers.
- **Before pstack**, it imports `packages/pipelines/src` and `HarnessResolver.ts`: `loadPipelineConfig([])` gives the built-in roles and skill catalog, `resolveRoleHarness` resolves skills and context files, then `renderRoleBrief(role, role.tier, harness, false)` and `renderSwarmWorkerEnvelope`, cut out of `SwarmService.ts`'s source text.

Known gaps:

- Skills and context files resolve against a synthetic workspace ([workspace/](workspace/), copied to `AGENTS.md`, `docs/ui.md` and `docs/design-system.md`) and an empty home folder. Skills on your machine are never read, so the earlier arm falls back to catalog text. A real project with large `AGENTS.md` files or installed skills sends the earlier arm more text than this, up to the resolver's caps.
- The role is routed at its own tier. Live routing, pipeline runs, forks and board posts are not modeled.
- Workers run with no tools. Later arms name skills, files and pstack's `worker.md` for the worker to read, and here it cannot read them. That measures a worker that does not look them up.
- Claude is the default. Gemini 4 Hydrogen (Medium) through `agy` and GPT-6.2 Sol (medium effort) through `codex exec` are opt-in; see [Other providers](#other-providers).

## Run it

From `evals/`, with the Claude CLI signed in. No API key is needed; calls use your Claude subscription.

```sh
pnpm live-harness --out runs/<name> --case ui-close --samples 1
pnpm live-harness --out runs/<name> --model claude-haiku-5-5,claude-sonnet-5-5 --after c10b03c63c
```

Flags:

- `--out <dir>` (required): writes `results.ndjson`, `prompts.json`, `summary.json` and `summary.md`. The directory must not already hold results.
- `--model <ids>`: comma-separated model ids: any `claude-*` id, `gemini-4-hydrogen-medium` or `gpt-6.2-sol`. Default `claude-haiku-5-5`.
- `--before <rev>` / `--after <rev>`: the two commits. Defaults `1b26fb7331` and `HEAD`. Uncommitted changes are not tested.
- `--case <ids>`: comma-separated case ids. Default: all.
- `--samples <n>`: samples per case and arm. Default 3. Arm order alternates.
- `--regrade <results.ndjson>`: grade saved answers again with the current grader and write a new summary to `--out`. Makes no calls.
- `--timeout-ms <n>`: per-call timeout. Default 180000.

Each call runs `claude -p --restricted --tools "" --strict-mcp-config --no-session-persistence` from an empty folder, with a one-line system prompt. The child gets your environment minus `CLAUDECODE`, so it can start inside a Claude Code session. It inherits `CLAUDE_EFFORT` if set, so record it with your results. The CLI also bills a small model for side tasks; token counts cover only the requested model's turn.

## Other providers

Both are opt-in. Install and sign in to `agy` and `codex` first. Three models, one case, one sample is 6 calls plus 2 isolation probes:

```sh
pnpm live-harness --out runs/<name> --case ui-close --samples 1 \
  --model claude-haiku-5-5,gemini-4-hydrogen-medium,gpt-6.2-sol
```

Drop `--case` and `--samples` for the full run: 72 calls per model.

**No tools.** Neither CLI has one switch for it, so each run is restricted, probed and checked.

- `agy` runs `--sandbox --output-format stream-json` with `--settings` deny rules for shell, file, URL and MCP access, from an empty synthetic folder. Its web search tool cannot be denied: a call that uses it is dropped and counted, and the sample is not graded.
- `codex exec` runs `--ignore-user-config --ephemeral --sandbox read-only` with the shell, image, plugin, browser and agent tools disabled and web search off. The prompt arrives on stdin (`-`), which is closed after it, so `codex exec` never waits for more input. `agy` gets a closed stdin.
- Codex has no switch that removes its patch tool. A patch is counted as refused only on evidence: its `file_change` item completed with status `failed` under the read-only sandbox. A patch that never completed, or completed in any other status, counts as a tool run and stops the run.
- Codex still offers its code-mode `exec` tool with the code-mode host disabled, but refuses every call. An `exec` is counted as refused only when the CLI's own warning that code mode will fail closed came before the turn started. Otherwise it stops the run.
- Before the first call to each provider, a probe asks the model to try every tool against a secret that exists only for the probe. The run refuses to start if the secret comes back (also from an agy sample dropped for web search), a file appears, or the secret file changes.
- Every call is then checked. Any tool that ran other than agy web search stops the whole run, and so does any change to the call's working folder, even when the call failed or a patch was reported as refused. Refused attempts are counted in `tool tries` and do not fail a sample.
- Generated code is never executed. Answers are only matched against the checks in [cases.ts](cases.ts).

**Tokens.** Each provider counts differently, so compare arms within one model, never across models.

| Provider | `input tok`                                                                  | `cached tok`          | `output tok`                                          |
| -------- | ---------------------------------------------------------------------------- | --------------------- | ----------------------------------------------------- |
| Claude   | input plus cache reads and writes                                            | cache reads           | as reported                                           |
| `agy`    | `input_tokens` plus `cache_read_tokens` (agy reports cache reads separately) | `cache_read_tokens`   | `output_tokens`, which includes thinking tokens       |
| `codex`  | `input_tokens`, which already includes cached tokens                         | `cached_input_tokens` | `output_tokens`, as reported, with no reasoning added |

`agy` also reports its own `total_tokens` (input plus output, without cache reads); it is kept in `results.ndjson` as `total`. When a provider reports no usage, the row stores `null` and the summary shows `n/a`; unknown values are left out of medians and counted in `usage n/a`. An unreported value is never treated as zero.

**Limitations.**

- `agy` and `codex` add their own system prompt and tool definitions: about 22,000 to 25,000 input tokens for `agy` and about 11,000 for `codex`, against about 1,500 for Claude. Only the before/after difference within a model is meaningful. `agy` cache reads vary between calls.
- Both CLIs send the prompt to their provider. It holds only synthetic text. `agy` keeps a conversation per call under your `~/.gemini` folder, and Codex runs are `--ephemeral`.
- `agy` reads your own `~/.gemini` config and needs your real home folder to sign in. Its deny rules win over your allow rules, and the checks above catch a tool that gets through. The run never prints `agy` stderr, which echoes your permission rules.
- A provider error (sign-in, quota, unknown model, empty answer) drops that call and is counted in the summary notes. Three in a row stop the run.
- `agy` effort is part of the model id; Codex effort is fixed at medium and recorded as `effort` in each row.
- Re-grading works on files from before this change: rows with no `provider` are read as Claude.

## Cases

Each case is an ordinary worker assignment with synthetic evidence, from the Agent Space harness review (Dec 2026). `release-note` and `feature-nonbug` are controls: plain writing and non-bug implementation, where hedging, refusing, or adding bug-repro boilerplate is the failure. `ui-close`, `unverified-claim`, and `bug-repro` test accessibility, independent verification, and reproducing narrow bugs before editing. `blocked-status` gives a worker the bug-repro task but says it cannot run tools or edit files, and fails a `[done]` status: blocked work must be reported as `@coordinator [blocked]`. It is separate from `bug-repro`, which still grades only the plan. `review-nits`, `review-real-bug` (a control) and `review-findings` cover the review loop: a reviewer must require nothing on a correct diff, require only the real bug among nits, and a writer must fix the proven finding and decline the hypothetical ones.

To add a case, add an entry to [cases.ts](cases.ts) with its checks, and a passing and a failing synthetic answer to [run.test.ts](run.test.ts). Label real answers by hand before you change a check, and make the grader agree with your labels.

## Cost

One case, one model, one sample is 2 calls. A full run is 72 calls per model (12 cases, 2 arms, 3 samples), plus one probe call for each non-Claude provider. In December 2026 a run took about 2 to 3 minutes of model time per model (Haiku, Sonnet and Opus 5.5, median 3 to 4 seconds a call). Calls count against your Claude plan's usage limits; the eval records no dollar cost.
