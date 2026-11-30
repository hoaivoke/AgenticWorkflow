# Contributing to Agent Space

Agent Space is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), built on top of [PM3code](https://github.com/maddada/pm3code), focused on running many coding agents at once: **Swarm mode** (the default), **customizable pipelines**, a **skill database**, **Scorched Earth verification**, and **Project Managers**.

Because this is an active fork, please report Agent Space bugs and open pull requests [here](https://github.com/hoaivoke/AgenticWorkflow/issues) against the `pm` branch rather than upstream T3 Code. For bugs in core T3 Code behavior unrelated to Agent Space features, please check or file upstream.

## Ways to help

- **Bug reports:** Open an [issue](https://github.com/hoaivoke/AgenticWorkflow/issues) with your app version, steps to reproduce, and which provider/model was active.
- **Fixes & improvements:** Pull requests for bug fixes, Swarm/Scorched Earth improvements, new pipeline presets or skills, and UI polish are welcome.
- **Screenshots & docs:** Clear screenshots of Swarm mode, the swarm board, and Pipelines Studio, or clearer documentation in `README.md` and `docs/`, are always appreciated.

## Where fork code lives

Agent Space keeps its additions separated from upstream T3 Code wherever possible:

- `packages/pm` & `packages/pipelines` — PM playbook/identity, customizable pipelines, role tiers, and the Big-3 skill database.
- `apps/server/src/agentspace` — Swarm-by-default and the `/swarm`, `/solo`, `/boost`, `/grill-me`, `/learn` commands.
- `apps/server/src/pm`, `apps/server/src/swarm`, `apps/server/src/pipelines` — PM orchestration, Swarm coordinator & board, stall monitor and usage-limit failover, gates and app verification, and harness resolution.
- `apps/web/src/pm` — PM dock, Inbox, Swarm board, Pipelines Studio, and the composer's mode button.
- Small edits to upstream files are marked with `// t3code-pm:` or `// pipelines:`.

## Pull request guidelines

Target the **`pm`** branch when opening a pull request.

<a id="one-problem"></a>

### One problem per PR

Keep each PR focused on one bug fix, feature, or improvement across the relevant packages (contracts, server, web/clients, tests, and docs). Avoid mixing unrelated cleanups or refactors into the same PR.

### Verification

Describe how you tested your change and what you observed:

- Run `vp run check:changed -- origin/pm` before pushing (do not run full repo-wide suites unnecessarily).
- You can use the free `Replay (dev)` provider to exercise PM/Swarm flows locally without spending API quota.
- For UI changes, attach before/after screenshots (or a short recording for motion/interactions) directly in the PR description. Do not commit temporary screenshots into the repository.

### Commit titles & AI-assisted PRs

- Use plain-language conventional commit titles, e.g. `fix(swarm): keep worker model tier on failover` or `feat(pipelines): add research-spike stage`.
- PRs built with any coding agent or model (Claude, Codex, Gemini, Antigravity, etc.) are welcome. Just mention which model/harness you used if relevant and make sure you verified the result yourself.

## Local setup

```sh
vp i
vp run dev
vp run check:changed -- origin/pm
```

See [AGENTS.md](./AGENTS.md) for repository conventions and [Development notes](./docs/pm/development.md) for building, syncing with upstream, and translations.

## Forks and branding

The [MIT License](./LICENSE) covers source code only, not T3 Tools, Inc.'s trademarks or branding. If you distribute your own fork or build, use your own branding and make it clear that it is unofficial; see [TRADEMARK.md](./TRADEMARK.md).
