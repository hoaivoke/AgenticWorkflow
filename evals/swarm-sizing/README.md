# swarm-sizing

Outcome-based benchmark comparing `single` (one worker handling all tasks sequentially) vs `adaptive` (Swarm's real `planSwarmSizing` fanout) on isolated synthetic coding fixtures with deterministic requested-behavior and regression tests.

## What it measures

Across four task categories:

- **`single-dependent`** (`dep-invoice-pipeline`): coupled multi-step change in one file — adaptive sizing keeps 1 worker.
- **`independent-multi`** (`indep-three-utils`): 3 independent modules (`src/slug.mjs`, `src/duration.mjs`, `src/csv.mjs`) — adaptive sizing fans out to 3 parallel workers.
- **`mixed-collision`** (`mixed-auth-billing`): 2 tasks targeting `src/token.mjs` + 1 independent task in `src/quota.mjs` — adaptive sizing groups overlapping writer tasks onto 1 worker and runs the disjoint file on a 2nd worker.
- **`capacity-bounded`** (`bounded-four-validators`): 4 independent validators under moderate single-provider quota (30%) — adaptive sizing groups all 4 tasks across 2 workers without dropping any.

Each arm reports:

- **Solved**: passes BOTH deterministic `behaviorTests` (requested changes) AND `regressionTests` (existing invariants).
- **Workers**: actual workers launched and sizing rationale from `planSwarmSizing`.
- **Elapsed**: wall-clock milliseconds per case arm.
- **Token usage**: input + output tokens when reported by the CLI, or `unknown` explicitly.
- **Retries**: retry attempts after JSON/action or test failures.
- **Cost**: USD + cost basis (e.g. `list`) when reported by the CLI, or `unknown` explicitly.

## Isolation & safety

- No real repository files or secrets are passed to the CLI; every call runs `claude -p --restricted --tools "" --strict-mcp-config --disable-slash-commands --no-session-persistence --output-format json` from an empty temporary directory.
- Models emit controlled JSON file edits (`{"files":[{"path":"src/...","content":"..."}]}`) restricted to each worker's allowlisted fixture files (path traversal, sibling files, and test files are rejected).
- Generated fixture code runs only inside a Node permission sandbox (`node --permission --allow-fs-read=<sandboxDir> --disallow-code-generation-from-strings`) with an empty environment, zero write/child_process/worker/eval permissions, and a hard 5s timeout.

## Run it

From `evals/`, with the Claude CLI signed in (no API key required):

```sh
pnpm swarm-sizing --out runs/swarm-sizing-smoke --model claude-haiku-5-5 --samples 1
```

Flags:

- `--out <dir>` (required): writes `results.ndjson`, `summary.json`, and `summary.md`.
- `--model <ids>`: comma-separated Claude CLI model ids (default `claude-haiku-5-5`).
- `--case <ids>`: comma-separated case ids (default: all 4).
- `--samples <n>`: samples per case and arm (default `1`). Arm order alternates.
- `--max-retries <n>`: retries per case arm on invalid edits or failing tests (default `1`).
- `--baseline <results.ndjson>`: compare elapsed delta against a previous run.
- `--timeout-ms <n>`: per-worker CLI timeout (default `120000`).

## Add a case

Add an entry to [codingCases.ts](../shared/codingCases.ts) with synthetic `files`, `testModule` (`behaviorTests` + `regressionTests`), `referenceFiles`, and `regressingFiles`. `run.test.ts` automatically verifies evaluator controls for every case in `../shared/codingCases.ts`.

## Cost

One full 1-sample run on `claude-haiku-5-5` executes 12 worker calls total (4 single + 8 adaptive across the 4 categories) and takes ~15–25 seconds of wall-clock time at list-price equivalent under ~$0.03 (counts against your Claude subscription).
