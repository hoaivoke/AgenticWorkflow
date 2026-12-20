# Contributing to Agent Space

Agent Space is an unofficial fork of [T3 Code](https://github.com/pingdotgg/t3code), focused on running many coding agents at once: **Swarm mode** (the default), running [pstack](https://github.com/backnotprop/pstack)'s poteto-mode with tier routing across accounts.

Because this is an active fork, please report Agent Space bugs and open pull requests [here](https://github.com/hoaivoke/AgenticWorkflow/issues) against the `pm` branch rather than upstream T3 Code. For bugs in core T3 Code behavior unrelated to Agent Space features, please check or file upstream.

## Ways to help

- **Bug reports:** Open an [issue](https://github.com/hoaivoke/AgenticWorkflow/issues) with your app version, steps to reproduce, and which provider/model was active.
- **Fixes & improvements:** Pull requests for bug fixes, Swarm and routing improvements, and UI polish are welcome.
- **Screenshots & docs:** Clear screenshots of Swarm mode, and the swarm board, or clearer documentation in `README.md` and `docs/`, are always appreciated.

## Where fork code lives

Agent Space keeps its additions separated from upstream T3 Code wherever possible:

- `packages/pm` & `packages/pipelines` — Fork identity/client atoms and tier routing.
- `apps/server/src/agentspace/pstack.generated.ts` — the bundled pstack copy. Regenerate it with `vp run pstack:sync`; never edit it by hand.
- `apps/server/src/agentspace` — Swarm-by-default, Agent Space settings, and the `/swarm`, `/solo`, `/boost`, `/grill-me`, `/learn` commands.
- `apps/server/src/pm`, `apps/server/src/swarm`, `apps/server/src/pipelines` — Swarm coordinator & board, stall monitor and usage-limit failover, and gates and app verification.
- `apps/web/src/pm` — Swarm board, end4 themes, and the composer's mode button.
- Small edits to upstream files are marked with `// agentspace:`, `// pipelines:`, or `// t3code-pm:`.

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

- Use plain-language conventional commit titles, e.g. `fix(swarm): keep worker model tier on failover` or `feat(swarm): route read-only workers to the small tier`.
- PRs built with any coding agent or model (Claude, Codex, Gemini, Antigravity, etc.) are welcome. Just mention which model/harness you used if relevant and make sure you verified the result yourself.

## Local setup

```sh
vp i
vp run dev
vp run check:changed -- origin/pm
```

See [AGENTS.md](./AGENTS.md) for repository conventions and [Upstream sync](./docs/operations/upstream-sync.md) for keeping the fork on T3 Code main.

## Forks and branding

The [MIT License](./LICENSE) covers source code only, not T3 Tools, Inc.'s trademarks or branding. If you distribute your own fork or build, use your own branding and make it clear that it is unofficial; see [TRADEMARK.md](./TRADEMARK.md).
