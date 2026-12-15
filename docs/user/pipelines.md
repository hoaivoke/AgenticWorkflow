# Pipelines and roles

A pipeline is an optional sequence of stages for a Swarm or project manager (PM). Use one when
you want a particular process, shared artifacts or approval gates. Otherwise, one worker can own a
change and its tests end to end. Coordinators split independent tasks and use fresh reviewers.
The number of available accounts does not determine the team size.

## What workers receive

Workers get their assignment, constraints and acceptance criteria. The model selected for each
worker determines the level of guidance, including when you pin a model or routing falls back.
Frontier models choose their approach, mid-tier models get a short guide, and small models get
ordered steps with verification. A model outside the project's tier map uses the role's tier,
or mid-tier guidance without a role. Explicit pipeline stages always get structured instructions
and their artifact requirements. Ordinary built-in roles report directly without creating run files.

Workers can read relevant documents and disk skills from the paths in their brief. Matching
catalog skills are listed by name. Workers can request one with `swarm` action `skill` and its
`name`. Project role instructions, required skills and output contracts still apply at every tier.
The `resources` action reports the calling thread's available context, session usage, remaining
model quota and elapsed run time when known. Neither lookup starts a swarm.

Swarm keeps the thread's permissions and plan mode. Workers normally wake for direct mentions,
a team mention such as `@scan` for `@scan-1` and `@scan-2`, subscribed channel mentions such as
`@#reviews`, or `@all`. Workers can read more with `read_board` or opt into channel traffic with
`swarm_wait` and `mentions_only: false`. Reviewers start without a copy of the author's chat.

When workers have mentioned each other 20 times since the coordinator or you last posted, their
posts to each other stop waking them and the coordinator is told. The posts stay on the board,
and the next post from the coordinator or you wakes the workers it mentions with what they missed.

## Running a pipeline

Pick a pipeline from the mode button next to the paperclip, or start a message with
`/swarm --pipeline <name>`. The coordinator binds the pipeline, posts its stages on the swarm board,
and starts each stage's workers with that stage's role. The stages are a default plan: the
coordinator skips stages that would not change the outcome for your request and says which, but
always runs the check and approval stages. The board in the thread's details panel
lists the stages in order, with each stage's workers and whether they are running, waiting, stopped
or done. The **Pipelines** page has **Run** for the pipeline you are looking at.

A Swarm coordinator uses the `swarm` tool:

| Action                                        | What it does                                                                                  |
| --------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `pipelines` (`pipeline?`)                     | The pipelines, one line each; or one pipeline as a numbered checklist with its rules.         |
| `pipeline` (`pipeline`, `goal?`)              | Binds a pipeline to the swarm and posts its stages.                                           |
| `roles`                                       | Every role, its tier, and the model it would get right now, plus any accounts at their limit. |
| `add` (`name`, `brief`, `role`, ...)          | Starts workers; the role picks the model and adds the role's instructions above the brief.    |
| `gates` (`commands`, or `pipeline` + `stage`) | Runs check commands without a worker and writes `gates.json`. Needs a full-access thread.     |

## What a PM gets

Project managers use pipelines too:

| Tool                                                                       | What it does                                                                                                                          |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `pm_worker_start({ ..., role, pipeline?, escalate?, avoid_provider_of? })` | Picks the worker's model from the role, adds the role's instructions above the brief, and says in its result which model ran and why. |
| `pm_roles`                                                                 | Every role, its tier, and the model it would get right now, plus any accounts at their limit.                                         |
| `pm_worker_schedule({ ..., schedule })`                                    | Same fields as `pm_worker_start`, plus when to run. Each run, the PM starts the worker.                                               |
| `pm_pipelines({ name? })`                                                  | The pipelines, one line each; or one pipeline as a numbered checklist with its rules.                                                 |
| `pm_run_gates`, `pm_verify_app`                                            | Run checks, or a full app verification, without a worker. Both need a full-access thread.                                             |

Ask the PM to use a named pipeline to opt in. The PM passes the pipeline name and stage role
when starting or scheduling a worker. It checks the actual verdicts and asks for approval at
the specified stages.

## Scheduled workers

Ask a PM to run a worker later or on a repeat, such as "run a security audit every night at 3" or
"retry this build when my Claude limit resets". The PM calls `pm_worker_schedule` with the worker's
brief and role plus a schedule: once at a time, every so many minutes (at least one), daily or on
chosen weekdays at a time, or when a webhook URL is called.

Each run posts a message in the PM's thread, and the PM starts the worker then. The worker reports
back like any other, and its role picks the model at that moment, so a run skips accounts that are
at their limit. Schedules show in **Settings → Scheduled tasks** as "Worker: <title>", where you
can pause or delete them; the PM can do the same.

## How a model is picked

1. **Tier.** The role's tier (`small`, `mid` or `frontier`), plus `escalate` tiers, up to the
   role's `maxTier`. The playbook asks for `escalate: 1` after two failed attempts on one card.
2. **Candidates.** The role's own `candidates`, if it has any, then the tier's list. Each candidate
   names a provider (`claude`, `codex`, `antigravity`, or a specific account id such as
   `claude-work`) and model words (`opus`, `sol`, `gpt 6.1 sol`). The newest installed model whose
   id or name has all the words wins, so `opus` follows Anthropic's releases by itself.
3. **Accounts.** The router checks each enabled, installed and signed-in account for the vendor.
   It skips models at their limit. Within the preferred tier and candidate group, it favors accounts
   with more remaining quota for the selected model.
4. **Fallback.** With nothing left in the tier, the router tries higher tiers (up to `maxTier`),
   then lower ones, and the result says so.
5. **Independent review.** `avoid_provider_of` lists threads whose vendor to avoid, such as the
   builder a reviewer checks. The router takes another vendor in the same tier when there is one.
   With only one vendor available, the reviewer runs as a fresh session on the same vendor, and the
   result says so. It never drops a tier just to switch vendor.
6. **Effort.** The candidate's `effort` (or the role's) maps onto each provider's own control
   (`effort` for Claude, `reasoningEffort` for Codex, and so on), using the nearest level the model
   offers.

Default tiers (November 2026):

| Tier     | Effort | Claude       | Codex         | Antigravity                          | Order tried                                          |
| -------- | ------ | ------------ | ------------- | ------------------------------------ | ---------------------------------------------------- |
| small    | medium | Haiku        | GPT-6.1 Terra | Gemini 4 Hydrogen                    | Haiku, Hydrogen, Terra                               |
| mid      | high   | Sonnet       | GPT Sol       | Claude Sonnet / Gemini 4 Neon        | Sonnet (Claude, Antigravity), Sol, Neon              |
| frontier | high   | Opus / Fable | GPT Astra     | Claude Opus / Gemini 4 Carbon / Neon | Opus, Fable, Opus (Antigravity), Astra, Carbon, Neon |

Roles marked `multimodal` (`ui-builder`, `qa`, `playtester`) try Neon and Terra first within a tier,
because those vendors lead with image understanding.

## Built-in roles

The table describes pipeline assignments. Outside a pipeline the same roles report their results directly.

| Role               | Tier              | Access                | Job                                                                        |
| ------------------ | ----------------- | --------------------- | -------------------------------------------------------------------------- |
| triage             | small (up to mid) | read-only             | Size a request and pick a pipeline.                                        |
| product            | mid               | read-only             | Spec, acceptance criteria and `features.json`.                             |
| researcher         | small (up to mid) | read-only             | Answer one question with citations.                                        |
| architect          | frontier          | read-only             | Plan, task cards and threat model.                                         |
| plan-reviewer      | frontier          | read-only             | Challenge the plan before code.                                            |
| builder            | mid               | write                 | Implement one task card with tests.                                        |
| ui-builder         | mid, multimodal   | write                 | Build UI and check it in a browser.                                        |
| gatekeeper         | small only        | read-only             | Run check commands, report exit codes.                                     |
| qa                 | mid, multimodal   | write (only `passes`) | Test features end to end.                                                  |
| scenario-generator | frontier          | read-only             | Build seeded state-matrix scenarios from `surface-inventory.json` + diff.  |
| playtester         | mid, multimodal   | read-only             | Run seeded scenarios against the live app and record observed vs expected. |
| troubleshooter     | frontier          | read-only             | Diagnose failing scenarios to `file:line` root causes and a minimal fix.   |
| reviewer           | mid               | read-only             | Review a diff against spec and plan.                                       |
| security-scout     | small             | read-only             | Choose which security reviewers a diff needs.                              |
| security-reviewer  | mid               | read-only             | Hunt one vulnerability class.                                              |
| security-validator | frontier          | read-only             | Re-prove or reject every finding.                                          |
| writer             | small             | write                 | PR description and doc fixes.                                              |

`read-only` is an instruction in the brief, not a sandbox: the PM still chooses the runtime mode.

## Built-in pipelines

| Pipeline       | Stages                                                                                                                           |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| feature        | spec → research → plan → plan-review → build → gates → qa → review → security-scope → security-review → security-validate → docs |
| bugfix         | reproduce → fix → gates → review → security (only if the fix touches auth, input handling, data access or dependencies)          |
| quick-fix      | build → gates → review                                                                                                           |
| research-spike | questions → research (parallel) → synthesis                                                                                      |
| refactor       | plan → build (one worker per shard) → gates → review                                                                             |
| ui             | spec → build → gates → qa → review                                                                                               |
| security-audit | shard → security-review (per shard) → security-validate                                                                          |
| code-review    | review-a → review-b (other vendor) → security                                                                                    |
| scorched-earth | spec → plan → build → verify-gates → scenarios → playtest → troubleshoot → fix → review                                          |

`scorched-earth` runs deterministic gates first, generates scenarios from both `surface-inventory.json` and the real `git diff` across a seeded state matrix (`empty`, `in-progress`, `completed`, `error/limited`), playtests them live on another vendor, and caps the diagnose-and-fix loop at 3 cycles (escalating on cycle 2 and stopping to ask the user after cycle 3).

A run keeps its files (spec, plan, task cards, findings, verdicts) in `.pipelines/runs/<name>/`
under the project root. Add `.pipelines/runs/` to `.gitignore`.

## Customizing a project

Put files in a `.pipelines` folder at the project root. Each file replaces the built-in of the same
name; everything else stays built-in. A file that does not parse or does not match is ignored, and
the role and pipeline lists name it, so a typo never stops a swarm or a PM. The **Pipelines** page
edits the same files. It covers stage names, roles, goals, order and the common stage options, and a
role's model size, file access, instructions and skills. Anything else (artifacts, check commands,
parallel workers, pinned models) is set in the YAML files, and saving from the page keeps it.

`.pipelines/tiers.yaml` replaces whole tiers. Here only Claude is used for the mid tier, a second
Claude account first:

```yaml
mid:
  - { provider: claude-work, model: sonnet, effort: high }
  - { provider: claude, model: sonnet, effort: high }
```

`.pipelines/roles/builder.yaml` (the file name is the role name):

```yaml
description: Implements the requested change with tests.
tier: mid
maxTier: frontier
access: write
candidates:
  - { provider: codex, model: sol, effort: high } # try Codex first for builds
instructions: |
  Meet the acceptance criteria in the brief. Run `pnpm test` before committing.
```

`.pipelines/pipelines/feature.yaml`, with this project's real check commands:

```yaml
description: Our feature path.
when: Any new feature.
escalateAfter: 2
replanAfter: 3
stages:
  - {
      id: spec,
      role: product,
      goal: Write the spec.,
      produces: [spec.md, features.json],
      approval: true,
    }
  - {
      id: plan,
      role: architect,
      goal: Plan and split into cards.,
      produces: [plan.md, tasks/, threat-model.md],
    }
  - {
      id: build,
      role: builder,
      goal: Build each card.,
      foreach: each-task,
      parallel: 3,
      workspace: worktree,
    }
  - id: gates
    goal: Run the checks.
    run: [pnpm fmt --check, pnpm lint, pnpm typecheck, pnpm test, gitleaks detect --no-banner]
    onFail: build
  - {
      id: review,
      role: reviewer,
      goal: Review each diff.,
      differentProviderFrom: build,
      onFail: build,
    }
```

Stage fields: `id`, `role`, `goal`, `reads`, `produces`, `run`, `foreach: each-task`, `parallel`,
`workspace` (`shared` or `worktree`), `differentProviderFrom`, `approval`, `skipWhen`, `onFail`.
Role fields: `name`, `description`, `tier`, `maxTier`, `access`, `multimodal`, `candidates`,
`effort`, `instructions`.

## Limits

- **The coordinator drives the stages.** Ordering, loops and approvals are rules in the pipeline's
  checklist, followed by the coordinator or PM model, not enforced by the server. The board shows
  where each stage stands from its workers' real states.
- **Usage limits combine live windows and worker errors.** An account-wide limit blocks all models.
  A limit on one group leaves the others available. For example, a Swarm worker that runs out of
  Claude quota on Antigravity can resume on Gemini on the same account. If no eligible model
  remains, the coordinator receives a stop notice.
- **Gates and app checks need a full-access thread**, because they run shell commands outside the
  agent's own approvals. Workers can run checks within their existing permissions and report any blocked checks.

## Installing and updating this fork

Every push to `pm` builds the Apple Silicon app on GitHub and publishes it on the
repository's Releases page. Installed copies find new releases on their own and
offer the update like any other app, in **Settings → About**.

The first install is by hand. Download the `.dmg` from the latest release, drag
Agent Space into Applications, then run this once, because the app is signed with the
fork's own certificate rather than an Apple one:

```bash
xattr -dr com.apple.quarantine "/Applications/Agent Space.app"
```

Before the first release, run `scripts/pm-create-signing-cert.sh` once from your
clone (it needs the GitHub CLI, signed in). It stores the signing certificate as
repository secrets. Keep that certificate: if you replace it, installed copies
refuse the next update, and you install that release by hand again.
