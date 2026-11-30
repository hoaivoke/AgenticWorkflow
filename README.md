<h1 align="center">Agent Space</h1>

<p align="center"><b>A multi-agent workspace for Claude, Codex and Gemini.</b><br/>Project managers, Swarm mode, customizable pipelines, and a verification loop that actually tests what agents build.</p>

<p align="center">
  <a href="https://github.com/hoaivoke/AgenticWorkflow/releases/latest"><strong>Download for macOS</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="./docs/user/pipelines.md">Pipelines docs</a>
</p>

<p align="center">
  <img src="./docs/pm/screenshots/hero.png" width="100%" alt="A Project Manager thread: the PM's plan in the chat, its Inbox above the chat box, its workers nested in the sidebar, and its work items in the details panel" />
</p>

Agent Space is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), built on top of [PM3code](https://github.com/maddada/pm3code). It keeps everything that makes T3 Code fast (bring your own subscriptions, any coding agent, web, desktop and phone) and adds a layer for running **many agents at once without babysitting them**:

- **Swarm by default**: every new thread runs as a coordinator that does small work itself and starts workers on a shared board when the task splits.
- **Pipelines**, optional: pick one when you want fixed stages, with a role for every stage and the right model for every role.
- **A skill database** that gives each agent the skills its role and model family need.
- **Scorched Earth**: a pipeline with an independent playtest-and-fix loop, because agents are good at building and bad at confirming.
- **Project managers** that split work into items, start workers, and only come back when they need you.

## Features

### Swarm is the default

A new thread's first message makes it a **Swarm coordinator**. For a small job the coordinator just does the work; when the task splits, it starts workers on a shared board:

- Workers get a **role** instead of a pinned model, so tier routing picks an account with usage left.
- Parallel writers get their own **worktree**; readers and reviewers share yours.
- A worker that **hits a usage limit** is moved to another account and resumed. The coordinator is told when a worker finishes, stops, or ends its turn without reporting, so nothing waits on a stall timer.
- The coordinator runs the checks itself before it reports back, instead of taking a worker's word for it.
- **Warm fork** starts a new worker from another worker's conversation, and a **stall monitor** pings anyone who goes quiet.

The mode button next to the paperclip shows what a message will do and lets you change it:

| Choice                  | Typed as                   | What it does                                                     |
| ----------------------- | -------------------------- | ---------------------------------------------------------------- |
| **Swarm**               | `/swarm`                   | A coordinator that starts workers when the work splits.          |
| **Single agent**        | `/solo`                    | One agent, no workers, for this thread.                          |
| **Swarm with pipeline** | `/swarm --pipeline <name>` | The swarm follows that pipeline's stages instead of improvising. |

Change the default for new threads in **Settings → Project managers → New threads**. `/boost`, `/grill-me` and `/learn` are also in the `/` menu. Every command works on every provider.

### Pipelines and roles

A pipeline is an optional recipe for a swarm: fixed stages (spec, plan, build, checks, QA, review, security), each run by a role, and each role picks a model tier:

| Tier     | Claude       | Codex         | Antigravity                          |
| -------- | ------------ | ------------- | ------------------------------------ |
| small    | Haiku        | GPT-6.1 Terra | Gemini 4 Hydrogen                    |
| mid      | Sonnet       | GPT Sol       | Claude Sonnet / Gemini 4 Neon        |
| frontier | Opus / Fable | GPT Astra     | Claude Opus / Gemini 4 Carbon / Neon |

When an account runs out of usage, work moves to another account or vendor **in the same tier** instead of waiting. Built-in pipelines: `feature`, `bugfix`, `quick-fix`, `research-spike`, `refactor`, `ui`, `security-audit`, `code-review`, `website-studio`, `app-studio` and `scorched-earth`. Edit them or add your own in `.pipelines/` or in **Pipelines Studio**. When a swarm runs a pipeline, its board in the thread's details panel shows each stage, the workers on it, and whether they are running, waiting, stopped or done. See [Pipelines and roles](./docs/user/pipelines.md).

### Skill database

Every role has the skills it needs, tuned per model family (Claude, Codex, Gemini); a worker gets them in its brief when it starts.

Skills are discovered from your project (`.agents/skills`, `.claude/skills`, `.pipelines/skills`), your home folder, and installed Antigravity plugins, so the science, Firebase, DevTools and web skills you already have work in Agent Space too.

### Scorched Earth verification

Agents rarely check their own work. The `scorched-earth` pipeline makes checking a separate job:

1. **Builders** list everything they built (buttons, functions, UI text) in `surface-inventory.json`.
2. **Gates** run first: format, lint, typecheck, tests, app checks. Free and deterministic.
3. A **scenario generator** reads the inventory and the real diff, and writes how a person would use each piece, including edge cases and expected results, across empty, in-progress, completed and error states.
4. A **playtester** runs those scenarios against the real app.
5. Failures go to a **troubleshooter**, then a **builder** for the fix, then back to the playtester. Capped at 3 cycles: the tier escalates on the second retry, and on the third it stops and asks you.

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

The free `Replay (dev)` provider drives the real tools without a paid model. Fork code lives in `apps/*/src/pm`, `apps/server/src/agentspace`, `apps/server/src/pm`, `apps/server/src/swarm`, `apps/server/src/pipelines`, `packages/pm` and `packages/pipelines`; small edits to upstream files are marked `t3code-pm:`, `pipelines:` or `agentspace:`. Agent Space's prompt commands and Swarm-by-default live in `apps/server/src/agentspace`.

- [AGENTS.md](./AGENTS.md): how to work in this repo.
- [Development notes](./docs/pm/development.md): building, syncing with upstream, translations.
- [Pipelines and roles](./docs/user/pipelines.md).

## Unofficial

Agent Space is a personal fork. It is **not** made, endorsed or supported by T3 Tools, Inc. or the T3 Code team, and it is not PM3code. Please report bugs [here](https://github.com/hoaivoke/AgenticWorkflow/issues), not upstream. Everything outside the features above is upstream's work: see the [T3 Code README](https://github.com/pingdotgg/t3code#readme) and [docs](./docs/README.md).

## License

[MIT](./LICENSE), like T3 Code. The MIT license covers source code only, not T3 Code's trademarks or branding; see [TRADEMARK.md](./TRADEMARK.md).
