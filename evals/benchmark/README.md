# Stock versus Agent Space

Start **benchmark** from this project's Pipelines page or use `/swarm --pipeline benchmark` with a full-access thread. The check stage runs the development comparison once. A read-only analyst reviews the report and proposes one next experiment. The pipeline has no timer and makes no product edits. To run just the comparison from the repository root, use the CLI.

```sh
pnpm --dir evals benchmark --dry-run
pnpm --dir evals benchmark
```

Use the repository's pinned Node version, `vp i`, and signed-in provider CLIs. The default selects all three models below. Calls count against your provider usage. The default run attempts nine pairs, up to 36 model calls plus two isolation probes. The analyst is separate from the measured calls. For a small, single-model run, pass `--model claude-haiku-5-5 --case dep-invoice-pipeline --attempts 1`.

| Model ID                 | Provider command | Reasoning        |
| ------------------------ | ---------------- | ---------------- |
| claude-haiku-5-5         | claude           | provider default |
| gemini-4-hydrogen-medium | agy              | medium           |
| gpt-6.2-sol              | codex exec       | medium           |

## Harder coding and MCP comparisons

Run **benchmark-hard** from this project's Pipelines page or send `/swarm --pipeline benchmark-hard` in a full-access thread. It runs the server MCP, Swarm and agent context tests, the routing comparison, and one independent command per coding task. Splitting the commands keeps each within its own ten-minute gate budget. The analyst reviews the saved reports. The original **benchmark** remains the smaller single-worker comparison. Both run only on request.

To use the same runner directly, the following commands run both coding cases together and then the tool catalog. Use `--dry-run` on either to check the controls without contacting providers.

```sh
pnpm --dir evals benchmark --suite challenge --timeout 100
pnpm --dir evals benchmark --suite tools --timeout 100
```

### Coding and coordination

One challenge sample has three setups per model and task, in rotating order. The same stock observation is reused in both comparisons. All three get a maximum of two model calls, the same total assignment and the same final tests.

- **Stock** and **guided solo** each see both files, with the usual option to repair a failed patch.
- **Swarm** runs two independent model conversations in sequence. Each gets one file, one call and a production Swarm builder brief. The first worker proposes a patch and a message containing the generated field mapping. The second gets its own assignment and the first worker's board post. It cannot see the first worker's conversation or source. Its patch must integrate with the first. A claimed success never substitutes for a passing test.

The coordinator is scripted. Each worker supplies a structured `post_message` proposal. The runner validates it, then sends it to a real MCP server through Effect's in-memory JSON-RPC transport. The runner handles discovery, launches, waits, progress updates and exact board reads. All four Swarm tools go through the app's registrations, caller access checks, Swarm service and temporary in-memory SQLite. The thread launcher and provider inventory are test doubles. The benchmark checks actual wakeup dispatch and delivery before passing the message along. It never connects a provider CLI to the user's running app, starts a live worktree or gives a model arbitrary server access. This measures a prescribed handoff. Autonomous planning, concurrent edits and provider-native MCP transports are outside this experiment.

The [generated tasks](challenge.ts) cover chat imports replayed across archive and reopen boundaries (`--case session-replay`) and dependency scheduling with limited account capacity (`--case quota-graph`). Each fresh run varies the field mapping, input values and batch or dependency-chain length. A 16-character lowercase hexadecimal `--seed` reproduces a specific variant. The manifest records the seed. With `--baseline runs/<name>`, the runner reuses the saved seed and rejects different cases, seeds, settings or incomplete comparisons. Public task templates can still be familiar. A fresh variant does not establish that a model has never seen the underlying problem.

Read `summary.json` for guided solo and `team-summary.json` for Swarm, both relative to stock. Each line of `results.ndjson` contains the shared stock result, both alternatives, order and the coordination trace. A provider error or model mismatch excludes the entire triple. A malformed edit, missing handoff or failing integration check counts as a failure. A second worker is a planned model call, never a retry.

### Tool selection

`--suite tools` presents both setups with the same combined T3, PM and Swarm catalog, including names, descriptions and advertised input schemas. The guided setup also receives T3 orchestration, browser, device and pull request guidance. Each model answers 28 independent requests in a single batch per setup. The scorer checks tool names, input codecs and key arguments against the task. It recognizes the server's default for mention-only waits. Votes are paired by request, while usage and exclusions are counted by batch. The catalog combines tools that normally appear in different contexts. The score measures proposed calls, without executing actions on devices, remote hosts, projects or external services. The integration tests and coordination experiment separately exercise actual handlers.

With all three models, the hard pipeline budgets up to 36 coding calls, six catalog calls and six isolation probes, plus coordination of the pipeline and its analyst. The combined coding CLI command saves two probes. Catalog calls have large inputs. Use `--model` and `--case` to narrow live runs. Failure of a gate can leave a partial report. Inspect it before repeating the experiment.

## What the comparison isolates

For the original development and holdout suites, each pair uses the same model, basic provider CLI, reasoning setting, source files, acceptance criteria, test results, call cap and timeout. Each side starts with a fresh synthetic fixture and a new conversation. The first side alternates across cases and repetitions. A single worker handles the whole ticket so that worker count is held constant.

- **Stock** gets the plain assignment and check output.
- **Agent Space** gets the builder brief rendered from the current Git commit, the model's configured tier and family, and the Swarm worker envelope. The runner records the same checks through the Swarm progress functions. The model can spend a turn on a catalog skill lookup. The runner handles the JSON request locally, using the commit's built-in skill catalog.
- Both sides propose allowlisted file replacements. The [fixture runner](../shared/sandbox.ts) applies them under Node permissions and runs the same behavior and regression tests. A failed check can lead to a repair turn using the current files and test feedback. Only a patch that passes both groups counts as solved. A malformed edit counts as a failed attempt. Before the first call the benchmark verifies the broken, fixed and deliberately regressing versions of each fixture.

This measures the incremental effect of the worker harness and fixture tools. It does not measure unrestricted native coding CLIs, the full MCP server, live repository access, model routing, or parallelism. Use [swarm-sizing](../swarm-sizing/) to measure fanout. The single-worker coding prompt comes from committed HEAD. Team handlers, tool schemas and routing guidance come from the checkout. Commit a candidate locally before measuring it. Run from a clean checkout so the local runner and progress code match the recorded revision.

The [live harness restrictions](../live-harness/README.md#other-providers) also apply here. Host tools are restricted on both sides. The CLI sees only synthetic material. The providers' own prompts, caches, and usage reporting can still differ. A failed isolation check aborts the run. A provider error, an external search on a scored call or a model mismatch excludes the pair and produces an incomplete run. The CLI exits nonzero for an incomplete comparison. A model failing a coding task is a valid measurement.

## Repeat an experiment

1. Choose the development tasks and budget before measuring. Use the same options across revisions. Run the development suite and keep its directory.
2. Inspect failures, regressions and the cost of ties. Change one thing, such as the verification guidance. Leave the grader and tasks fixed. If every task passes on both sides, add a harder development case from a real failure and establish a new baseline.
3. Remeasure with `--baseline`. The runner compares the change in the Agent Space minus stock solve rate for each model, in percentage points. It refuses incomplete baselines or a different fixture fingerprint, model list, sample count, timeout or attempt budget.
4. Once the candidate is frozen, use `--suite holdout` on separate tasks. Treat a small lead as provisional. A regression, a cost increase with no gain, or an advantage that disappears on holdout warrants another look. Keep confirmation cases out of tuning and rotate them when they become familiar.

```sh
pnpm --dir evals benchmark --samples 3 --out runs/before-change
# After committing a single candidate change
pnpm --dir evals benchmark --samples 3 --baseline runs/before-change
pnpm --dir evals benchmark --suite holdout --samples 3
```

Development covers an invoice change, three utility fixes and lossless Swarm board paging across channels and UTF-8 boundaries. Holdout covers overlapping changes and four validators. These suites are disjoint. The [shared coding fixtures](../shared/codingCases.ts) are public and may have been used in other experiments. Repetitions measure consistency on those tasks. They do not provide independent evidence across repositories.

Use `--model` for a comma-separated list, `--case` for one case, `--samples` for 1–5 repetitions, `--attempts` for 1–3 calls per side including lookups (default 2), and `--timeout` for 1–180 seconds per provider call (default 60). Run larger experiments directly to avoid the ten-minute pipeline gate limit.

## Read the artifacts

The command prints a new folder under `evals/runs/`. Supply `--out` to choose a new folder. Existing folders are never overwritten. The run saves its revision, comparison key and options in `manifest.json`, records each pair in `results.ndjson`, and writes `summary.md` and `summary.json`. The pair log stores check failures, order, timing, actions and usage without storing prompts or generated source. Provider transcripts that the app imports are archived in the originating project when the run finishes.

A win means only Agent Space solved that pair. A loss means only stock solved it. Ties include mutual failures, so check the solve counts too. Costs are provider estimates where available. Compare token totals within one model, including cached input. Failed calls and isolation probes can consume additional usage outside the comparable totals.
