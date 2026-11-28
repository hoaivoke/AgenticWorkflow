<h1 align="center">Agent Space</h1>

<p align="center"><b>A multi-agent workspace for Claude, Codex and Gemini.</b><br/>Project managers, Swarm mode, customizable pipelines, and a verification loop that actually tests what agents build.</p>

<p align="center">
  <a href="https://github.com/hoaivoke/AgenticWorkflow/releases/latest"><strong>Download for macOS</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="./docs/user/pipelines.md">Pipelines docs</a> ·
  <a href="./docs/agent-capabilities.md">Capabilities manifest</a>
</p>

<p align="center">
  <img src="./docs/pm/screenshots/hero.png" width="100%" alt="A Project Manager thread: the PM's plan in the chat, its Inbox above the chat box, its workers nested in the sidebar, and its work items in the details panel" />
</p>

Agent Space is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), built on top of [PM3code](https://github.com/maddada/pm3code). It keeps everything that makes T3 Code fast (bring your own subscriptions, any coding agent, web, desktop and phone) and adds a layer for running **many agents at once without babysitting them**:

- **Project managers** that split work into items, start workers, and only come back when they need you.
- **Swarm mode**: a coordinator and a team of workers on a shared message board.
- **Pipelines** you can customize, with a role for every stage and the right model for every role.
- **A skill database** that gives each agent the skills its role and model family need.
- **Scorched Earth**: an independent playtest-and-fix loop, because agents are good at building and bad at confirming.
- **Smart mode**: reads your prompt, attaches the right skills, and asks before spending extra tokens.

## Features

### One `+` menu for every mode

Click **+** next to the paperclip in the composer to turn on a mode. No flags to remember.

| Mode               | Command           | What it does                                                                                            |
| ------------------ | ----------------- | ------------------------------------------------------------------------------------------------------- |
| **Swarm Mode**     | `/swarm`          | A coordinator spawns workers on a shared board, each in its own worktree when they write files.         |
| **Scorched Earth** | `/scorched-earth` | Builds, then lists every surface, generates use cases and edge cases, playtests them, and fixes misses. |
| **Plan Mode**      | `/plan`           | Reads the code and proposes a step-by-step plan before touching anything.                               |
| **Goal Mode**      | `/goal`           | Keeps working, testing and fixing until every acceptance criterion is proven.                           |
| **Boost**          | `/boost`          | Deeper reasoning, design critique from several angles, stricter checks.                                 |
| **Grill Me**       | `/grill-me`       | Interviews you to lock down requirements before any code is written.                                    |
| **Teamwork**       | `/teamwork`       | Splits a large project across a team of parallel agents.                                                |
| **Learn**          | `/learn`          | Saves a correction or workflow as a skill, so the next session follows it.                              |
| **Smart Route**    | `/smart`          | Matches skills to the prompt and attaches the capabilities manifest.                                    |

Every command also works from the `/` menu, and on every provider: Claude, Codex, Gemini (Antigravity), Cursor, OpenCode and the rest.

### Smart mode

Turn on **Smart** next to the **Harness** button and Agent Space looks at each prompt before sending it:

- It attaches matching skills (chemistry, genomics, structural biology, literature search, Firebase, web UI, DevTools and more) and gives the agent a live [capabilities manifest](./docs/agent-capabilities.md) of every mode, tool and installed skill.
- When a prompt says things like _"make no mistakes"_, _"zero bugs"_ or _"verify everything"_, it asks first: **Scorched Earth (extra tokens)**, **Swarm Mode**, or **Run normally + skills**.

### Swarm mode

A coordinator thread runs a team of workers on a shared board, the same model Antigravity uses:

- Workers get a **role** instead of a pinned model, so tier routing picks an available model across vendors.
- Parallel writers get their own **worktree**; readers and reviewers share yours.
- **Warm fork** starts a new worker from another worker's conversation.
- **Hot-switch** a worker's model when it hits a usage limit, without losing its conversation.
- A built-in **stall monitor** pings any worker that goes quiet.
- `/swarm --pipeline <name>` binds a pipeline, so the swarm follows your stages instead of inventing its own.
- Pick a standard Gemini model as the coordinator or PM and Agent Space offers the matching **Orchestrator** variant in one click.

### Pipelines and roles

Pipelines run work through fixed stages (spec, plan, build, checks, QA, review, security). Each stage runs in a role, and the role picks the model tier:

| Tier     | Claude       | Codex         | Antigravity                          |
| -------- | ------------ | ------------- | ------------------------------------ |
| small    | Haiku        | GPT-6.1 Terra | Gemini 4 Hydrogen                    |
| mid      | Sonnet       | GPT Sol       | Claude Sonnet / Gemini 4 Neon        |
| frontier | Opus / Fable | GPT Astra     | Claude Opus / Gemini 4 Carbon / Neon |

When an account runs out of usage, new workers move to another account or vendor **in the same tier** (Opus to Opus, Sonnet to Sonnet) instead of waiting. Built-in pipelines: `feature`, `bugfix`, `quick-fix`, `research-spike`, `refactor`, `ui`, `security-audit`, `code-review`, `website-studio`, `app-studio` and `scorched-earth`. Edit them, or add your own in `.pipelines/`, from **Pipelines Studio**. See [Pipelines and roles](./docs/user/pipelines.md).

### Skill database and harness

Every role has the skills it needs, tuned per model family (Claude, Codex, Gemini). The **Harness** button on each thread shows which skills a thread requires, which it used, and which are missing, and carries them across model switches.

Skills are discovered from your project (`.agents/skills`, `.claude/skills`, `.pipelines/skills`), your home folder, and installed Antigravity plugins, so the science, Firebase, DevTools and web skills you already have work in Agent Space too.

### Scorched Earth verification

Agents rarely check their own work. Scorched Earth makes checking a separate job:

1. **Builders** list everything they built (buttons, functions, UI text) in `surface-inventory.json`.
2. **Gates** run first: format, lint, typecheck, tests, app checks. Free and deterministic.
3. A **scenario generator** reads the inventory and the real diff, and writes how a person would use each piece, including edge cases and expected results, across empty, in-progress, completed and error states.
4. A **playtester** runs those scenarios against the real app.
5. Failures go to a **troubleshooter**, then a **fixer**, then back to the playtester. Capped at 3 cycles: the tier escalates on the second retry, and on the third it stops and asks you.

### Project managers

The PM workflow from PM3code is still here:

- **PM threads** with a mission, standing instructions and memory.
- **Work items** (W1, W2, ...) grouped by Needs you, Blocked, In progress, Waiting and Done.
- **Workers that report back** when they finish, ask something, go quiet or restart.
- **An Inbox above the chat box** with one-click answers, and **Live pages** for choices that need more than a button.
- **Workers on your other computers** over Tailscale or your local network.

<p align="center">
  <img src="./docs/pm/screenshots/inbox.png" width="80%" alt="The Inbox above the chat box: counts, two Live pages, two questions with one-click answers, Archive all, and the Snoozed and Recent drawers" />
</p>

## Install

Agent Space currently ships for **macOS on Apple Silicon**. Like T3 Code, it needs at least one coding agent installed and signed in, such as Claude Code (`claude auth login`), Codex (`codex login`) or Antigravity.

1. Download `Agent-Space-<version>-arm64.dmg` from the [latest release](https://github.com/hoaivoke/AgenticWorkflow/releases/latest).
2. Open it and drag **Agent Space** into Applications.
3. The app is signed with the fork's own certificate, not an Apple one, so clear the quarantine flag once:

   ```bash
   xattr -dr com.apple.quarantine "/Applications/Agent Space.app"
   ```

After that the app updates itself. Every push to the `pm` branch publishes a new release, and installed copies offer it in **Settings → About**.

### Runs beside T3 Code

Agent Space has its own app, its own `t3-pm` command and its own data folder (`~/.t3-pm`). It never touches official T3 Code's `~/.t3`, so you can keep both installed.

- **Bring threads over:** quit both apps, then copy `~/.t3/userdata/statev2.sqlite` into `~/.t3-pm/userdata/`.
- **Remove it:** delete the app and `~/.t3-pm`.

### Phone

The official T3 Code phone apps can pair with an Agent Space computer over Tailscale or your local network (**Settings → Connections**, then scan the QR code). PMs and swarms show there as normal threads.

## Development

```sh
vp i
vp run dev
vp run check:changed -- origin/pm
```

The free `Replay (dev)` provider drives the real tools without a paid model. Fork code lives in `apps/*/src/pm`, `apps/server/src/pm`, `apps/server/src/swarm`, `apps/server/src/pipelines`, `packages/pm` and `packages/pipelines`; small edits to upstream files are marked `t3code-pm:` or `pipelines:`.

- [AGENTS.md](./AGENTS.md): how to work in this repo.
- [Development notes](./docs/pm/development.md): building, syncing with upstream, translations.
- [Pipelines and roles](./docs/user/pipelines.md) and the [capabilities manifest](./docs/agent-capabilities.md).

## Unofficial

Agent Space is a personal fork. It is **not** made, endorsed or supported by T3 Tools, Inc. or the T3 Code team, and it is not PM3code. Please report bugs [here](https://github.com/hoaivoke/AgenticWorkflow/issues), not upstream. Everything outside the features above is upstream's work: see the [T3 Code README](https://github.com/pingdotgg/t3code#readme) and [docs](./docs/README.md).

## License

[MIT](./LICENSE), like T3 Code. The MIT license covers source code only, not T3 Code's trademarks or branding; see [TRADEMARK.md](./TRADEMARK.md).
