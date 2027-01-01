# Swarm and pstack

A Swarm coordinator runs [pstack](https://github.com/backnotprop/pstack)'s poteto-mode: it restates
your goal, picks one of pstack's playbooks (bug fix, feature, refactoring, investigation and the
rest), keeps a todo list, sends follow-ups, fix rounds and re-checks back to the worker that already
holds the context (starting a fresh worker only for a new task, when a worker is near its context
limit, when independence is needed, or when it is stuck), reviews each worker's diff itself and
verifies the result before it reports. Agent Space ships a pinned copy of pstack and writes it under
the server's state folder (`~/.t3-pm/userdata/pstack/<commit>/`) on start, so every provider reads the
same files.

A thread's first message starts a coordinator when Swarm is the default mode. Start a message with
`/swarm` to start one in any thread, or `/solo` to keep one agent. A chat imported from a terminal
carries on as it was. The mode button next to the
paperclip writes either prefix for you.

## What the coordinator and workers read

The coordinator reads pstack's `skills/poteto-mode/SKILL.md`, then `docs/harness/agent-space.md`.
The second file maps pstack's Cursor names to Agent Space: a `Task` subagent is a Swarm worker
started with `swarm` action `add`, a background wait is `swarm_wait`, and a Cursor model slug is a
tier.

The same file covers two more habits:

- **Decisions.** The coordinator checks choices against the project's own `design-principles` and
  `project-goals` skills when it has them, and tests an idea before recommending it when you ask
  whether it is worth it. Name `/design-principles`, `/project-goals` or `/empirical-research` in a
  message to ask for one.
- **Bugs.** Workers report every bug they can prove. The coordinator lists them in `.t3/bugs.md` in
  your project, groups the ones that share a cause, and fixes each cause once. Before it changes a
  setting, it checks whether an earlier fix chose that value, so two bugs cannot keep switching it
  back and forth. Bugs you did not ask about stay on the list and in the report.

Every worker's kickoff starts with `Read <pstack>/skills/poteto-mode/worker.md before anything
else.` That file holds the operator's rules: the bar in the brief is the whole bar, make any choice
you can undo instead of asking, and stop only for a deploy, deleted data, a force-push to a shared
branch or a message outside the run. A worker started with `agent: "poteto-agent"` also reads
pstack's agent file and the full poteto-mode skill. A worker started with `readonly: true` is told
not to edit files. That is an instruction, not a sandbox.

Workers keep the thread's permissions and plan mode. Workers normally wake for direct mentions, a
team mention such as `@scan` for `@scan-1` and `@scan-2`, subscribed channel mentions such as
`@#reviews`, or `@all`. When workers have mentioned each other 20 times since the coordinator or you
last posted, their posts to each other stop waking them and the coordinator is told.

## The `swarm` tool

| Action                                   | What it does                                                                               |
| ---------------------------------------- | ------------------------------------------------------------------------------------------ |
| `add` (`name`, `brief`, `tier?`, ...)    | Starts a fresh worker. `tasks` splits independent work, `n` sets a count.                  |
| `model` (`name`, `modelSelection?`, ...) | Moves a worker to another model; `escalate: 1` moves it up a tier.                         |
| `progress`, `recover`                    | Saves or reads a worker's progress, or resets its context from that progress.              |
| `gates` (`commands`)                     | Runs check commands without a worker. Needs a full-access thread.                          |
| `pm_verify_app`                          | Runs checks plus live route, browser and accessibility checks. Needs a full-access thread. |
| `models`, `resources`, `status`          | The models workers can run on, this thread's quota and context, and the swarm's members.   |
| `channel`, `title`, `kill`, `done`       | Board channels, the swarm's title, stopping a worker, and closing the swarm.               |

Parallel writers get their own worktrees, or serialize on one worker with `workspace: "inherit"`.

## How a model is picked

Codex is kept for coordinating and code review, so `mid` and `frontier` jobs go to your Claude and
Antigravity accounts. Codex shares `small` jobs, taking turns with the primary provider until it has
15% of its usage left; the rest stays free for reviews. If Codex is the only account that can run
workers, it takes every job. Pin a worker to any account, Codex included, with `modelSelection`.

Each swarm picks a primary provider when it starts work: the signed-in worker account with the most
estimated dollars of usage left (falling back to remaining percent when dollar estimates are not
available for every account). If that primary becomes disabled, limited, or exhausted, the swarm
picks a new primary and persists it.

When the primary has 15% or less of its usage left, new workers added with a `tier` are split evenly
across all your worker accounts that can run that tier, the primary included. Workers
already running stay where they are, and new work returns to the primary once its usage resets.

`add` with a `tier` routes the worker to the swarm's primary provider (falling back to the other
worker accounts if the primary has no eligible model). Pass `crossCheck: true` for reviews, second
opinions, and judges: it uses Codex while Codex has usage left, then a different model family than the
primary provider. Without `tier` or `modelSelection`, the worker runs on the coordinator's model, or on
the `mid` tier when the coordinator is on Codex. If your Claude and Antigravity accounts have no usage
left, a coordinator on Codex can still add `small` workers, and gets an error for the other tiers.

| Tier       | Used for                                     | Models tried                                                   |
| ---------- | -------------------------------------------- | -------------------------------------------------------------- |
| `small`    | Light research, small tasks and verification | GPT Sol (medium), Gemini Helium (high), Claude Sonnet (medium) |
| `mid`      | Normal code, prose and judgment              | Gemini Helium (xhigh), Claude Opus (medium)                    |
| `frontier` | Heavy-duty work                              | GPT Astra (medium), Gemini Neon (high), Claude Opus (high)     |

- GPT Astra runs only for reviews, unless Codex is your only worker account.
- Each name matches the newest installed version, so `astra` follows OpenAI's releases.
- Every signed-in account of a vendor counts, so a second Claude account takes over when the
  first runs out.
- With nothing left in a tier, the router tries higher tiers, then lower ones, and says so.
- When a worker hits a usage limit, it moves to another model in its tier and resumes from its saved
  progress. A limit on one model group, such as Claude models on Antigravity, leaves the account's
  other models available. If nothing can take over, the coordinator gets a stop notice.
- Reviews, second opinions, and judges use `crossCheck: true` (or pin one model per seat with
  `modelSelection` for a multi-vendor panel).

A worker started with `crossCheck: true` is told to report only proven bugs that the change adds, and
workers that edit are told to reproduce a finding before fixing it. When the coordinator sends work back
to a worker that has already reported done twice, Agent Space reminds it to ship or cut scope.

`delegate_task` subagents use the same tiers when no target is given: research runs on `small`,
design on `frontier`, and everything else on `mid`. A review prefers another model family, and only a review is routed to Codex.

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
