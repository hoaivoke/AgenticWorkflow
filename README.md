<h1 align="center">Agent Space</h1>

<p align="center"><b>A multi-agent workspace for Claude, Codex and Gemini.</b><br/>Swarm mode running pstack's poteto-mode, with tier routing across every account you have.</p>

<p align="center">
  <a href="https://github.com/hoaivoke/AgenticWorkflow/releases/latest"><strong>Download for macOS</strong></a> ·
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="./docs/user/swarm.md">Swarm docs</a>
</p>

Agent Space is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code). It keeps everything that makes T3 Code fast (bring your own subscriptions, any coding agent, web, desktop and phone) and adds a layer for running **many agents at once without babysitting them**:

- **Swarm by default**: every new thread runs as a coordinator that does small work itself and starts workers on a shared board when the task splits.
- **[pstack](https://github.com/backnotprop/pstack)'s loop and agent files**, unchanged: the coordinator runs poteto-mode and its playbooks, and every worker reads pstack's operator rules first.
- **Tier routing**: workers ask for a tier, not a model, and land on whichever account in that tier has usage left.

## Features

### Swarm is the default

A new thread's first message makes it a **Swarm coordinator** running pstack's poteto-mode. It picks a playbook, keeps a todo list and starts a fresh worker for each task on a shared board:

- Workers get a **tier** instead of a pinned model, so routing picks an account with usage left.
- Parallel writers get their own **worktree**; readers and reviewers share yours.
- A worker that **hits a usage limit** is moved to another account and resumed. The coordinator is told when a worker finishes, stops, or ends its turn without reporting, so nothing waits on a stall timer.
- The coordinator runs the checks itself before it reports back, instead of taking a worker's word for it.
- **Warm fork** starts a new worker from another worker's conversation, and a **stall monitor** pings anyone who goes quiet.

The mode button next to the paperclip shows what a message will do and lets you change it:

| Choice           | Typed as | What it does                                            |
| ---------------- | -------- | ------------------------------------------------------- |
| **Swarm**        | `/swarm` | A coordinator that starts workers when the work splits. |
| **Single agent** | `/solo`  | One agent, no workers, for this thread.                 |

Change the default for new threads in **Settings → Agent Space → New threads**. `/boost`, `/grill-me` and `/learn` are also in the `/` menu. Every command works on every provider.

### pstack and tiers

Agent Space bundles a pinned copy of [pstack](https://github.com/backnotprop/pstack) (MIT) and writes it to `~/.t3-pm/userdata/pstack/` on start. The coordinator reads poteto-mode's `SKILL.md` and an Agent Space harness file that maps pstack's Cursor names to Swarm tools. Every worker starts by reading pstack's `worker.md`; a worker started as a `poteto-agent` also reads pstack's agent file. Update the copy with `vp run pstack:sync -- --ref <commit>`.

| Tier     | Used for                       | Models tried                                                  |
| -------- | ------------------------------ | ------------------------------------------------------------- |
| small    | Light research and small tasks | GPT Sol (medium), Claude Sonnet (medium)                      |
| mid      | Normal work                    | Gemini Helium (high), Claude Opus (medium)                    |
| frontier | Heavy-duty work                | GPT Astra (medium), Gemini Neon (medium), Claude Opus (xhigh) |

When an account runs out of usage, work moves to another account or vendor **in the same tier** instead of waiting. See [Swarm and pstack](./docs/user/swarm.md).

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

The free `Replay (dev)` provider drives the real tools without a paid model. Fork code lives in `apps/*/src/pm`, `apps/server/src/agentspace`, `apps/server/src/pm`, `apps/server/src/swarm`, `apps/server/src/pipelines`, `packages/pm` and `packages/pipelines` (tier routing); small edits to upstream files are marked `t3code-pm:`, `pipelines:` or `agentspace:`. Agent Space's prompt commands and Swarm-by-default live in `apps/server/src/agentspace`.

- [AGENTS.md](./AGENTS.md): how to work in this repo.
- [Upstream sync](./docs/operations/upstream-sync.md): keeping the fork on T3 Code main.
- [Swarm and pstack](./docs/user/swarm.md).

## Unofficial

Agent Space is a personal fork. It is **not** made, endorsed or supported by T3 Tools, Inc. or the T3 Code team. Please report bugs [here](https://github.com/hoaivoke/AgenticWorkflow/issues), not upstream. Everything outside the features above is upstream's work: see the [T3 Code README](https://github.com/pingdotgg/t3code#readme) and [docs](./docs/README.md).

## License

[MIT](./LICENSE), like T3 Code. The MIT license covers source code only, not T3 Code's trademarks or branding; see [TRADEMARK.md](./TRADEMARK.md).
