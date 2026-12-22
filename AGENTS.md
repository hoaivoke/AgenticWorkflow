# T3 Code

Open-source GUI for coding agents: a Node WebSocket server (`t3`) wrapping provider CLIs/agents for **web** (local `t3` + `app.t3.codes`), **desktop** (Electron), and **mobile** (React Native + Nitro). MIT covers source only, not trademarks/branding ([TRADEMARK.md](TRADEMARK.md)).

- **Priorities:** performance without compromise (watch WS payloads, GPU-spiking CSS animations, heavy lists), remote-ready (LAN, Tailscale, T3 Connect), multi-surface parity.
- **Defaults:** prefer the smallest obvious model (YAGNI, measure twice / cut once, no scope creep). Developer preferences override defaults. Contributors often drive agents from a live T3 Code instance (often remotely)—never damage it.
- **Terms:** **you** = agent, **we/maintainers** = maintainers, **user** = T3 Code user, **agent** = coding agent inside T3 Code; domain glossary in [00_glossary.md](docs/internals/00_glossary.md).

## Safety

1. **No pattern kills.** Never `pkill -f`, `pgrep | kill`, or name/path/worktree-matched `kill` (your own argv includes this worktree, and other dev servers run here). Kill only a PID captured at spawn, or your port owner from `ss -H -ltnp` after confirming `/proc/<pid>/cwd` is this worktree.
2. **Never touch live state.** `~/.t3/userdata` is the developer's active database: read/copy only—never start a server against it, open it read-write, or clean it up.
3. **No baked origins.** Never set `VITE_HTTP_URL` or `VITE_WS_URL` in dev; Vite proxies `/api`, `/ws`, `/oauth`, and `/.well-known` single-origin.

## Setup & dev servers

- Wait while `.t3/setup-running` names a live PID (never run `vp i` concurrently); if no `.t3/setup-*` marker exists, run `vp i`.
- Before starting dev servers, sharing (`vp run dev --share`), seeding `statev2.sqlite`, or adding worktrees, read [00_development.md](docs/operations/00_development.md#agent-dev-server-rules).

## Hit every surface

Before calling feature/frontend work done, walk this list and state which applied:

- **Entry points:** chat view, Settings, command palette, keybindings.
- **Clients:** web, desktop (Electron shell/IPC), `apps/mobile`, `apps/mobile-nitro`; ship user-visible changes on all of them.
- **Shared logic:** non-rendering logic goes in `packages/client-runtime`, never a new copy in an app; fix every existing copy.
- **Providers:** explicit decision per adapter (including "not supported here").
- **Agents:** user-triggered capabilities belong in service methods reachable by MCP tools and scheduled tasks, not inline handlers.
- **Contracts:** wire changes in `packages/contracts`.
- **Reverse states:** every way in needs a way out and visibility (snooze/unsnooze, close/reopen).
- **Connection modes:** local, remote/relay, tunnel; multi-device & multi-environment.
- **Languages:** translate `apps/{web,mobile}/src/i18n/translations` (`vp run i18n:generate` / `i18n:check`) and `apps/marketing/src/i18n` ([14_i18n.md](docs/internals/14_i18n.md)).
- **Docs:** update inaccurate guidance ([Documentation](#documentation)).

## Verifying

- Before pushing, run `vp run check:changed` (`vp run check:changed -- origin/pm` on `pm`). **Never run repo-wide checks** (`vp run -r test`) unless asked—CI owns the full suite.
- Iterate with `vp test run <files>` (`-t "<name>"`) and `vp run check <paths>` (uses `effecttsgo`; plain `vp lint`/`vp check` fail). Run `node -e` from the owning package (`effect` does not resolve from root).
- Proof of a fix is not automatically a permanent test: commit new tests only when they clear the keep bar in [15_testing.md](docs/internals/15_testing.md) (zero new tests is valid; almost never a standalone file for one bug fix; follow `15_testing.md` for async draining, `await using screen = await render(...)`, and `vp run scenarios:prove`).
- User-visible frontend changes get one integrated real-client pass (`test-t3-app` web, `test-t3-mobile` mobile—primary agent only; subagents do not launch dev servers) with `Replay (dev)` unless a real provider is needed (pick cheapest model); check layout, hierarchy, and ergonomics.

## Evals

Before changing model-facing text (agent instructions, MCP tool descriptions/schemas, generated titles), read [evals/README.md](evals/README.md) and run the evals it names. For model behavior bugs, add a case that fails before the fix.

## Fork releases & pull requests

- **Fork releases (`pm`):** After verifying code updates, always commit on `pm` and push to `origin/pm` to queue `Fork Mac release` (`.github/workflows/fork-mac-release.yml`), and include the workflow run URL in your reply. As a Swarm coordinator, instruct the coding worker to commit, push to `origin/pm` after checks pass, and report the GitHub Actions run URL.
- **Pull requests:** Never open a PR unless explicitly asked. Check `git remote get-url origin` before forge commands ([Forge mirror](docs/operations/00_development.md#forge-mirror-optional)). Use plain-language conventional commit titles (`fix(web): new threads no longer spike CPU`). Before creating or babysitting a PR, follow [00_development.md](docs/operations/00_development.md#pull-requests) and [CONTRIBUTING.md](CONTRIBUTING.md#one-problem).

## Documentation

Most code changes need no internal doc change (agents read code).

- `docs/internals/`: only durable architectural decisions, cross-component constraints, and non-obvious traps (link source instead of copying). Never document every feature, enumerate fields/methods/constants/timeouts/migrations, narrate control flow, maintain file catalogs, or append PR summaries. Rewrite/remove stale text rather than appending; new pages need a distinct durable reason. Put local non-obvious reasons in a short nearby comment.
- `docs/user/`: shipped-product task voice (what it does, how to start, unintuitive details—no contributor tooling or UI button tours). `docs/operations/`: maintainer setup, release, and debugging runbooks.
- Never commit plans, research notes, or scratch files (keep outside worktree; track work in GitHub issues/projects or Ideas).

## Where code lives & area docs

- `apps/server` (WebSocket, `Orchestrator` → `EventSink` → `EffectWorker`, providers, checkpointing), `apps/{web,desktop,mobile,mobile-nitro,marketing}`, `packages/contracts` (wire schemas), `packages/shared` (subpath utils, no barrel), `packages/client-runtime` (shared client state).
- `.repos/` is vendored read-only reference; never edit or import (`vpr sync:repos`, or `git show origin/main:.repos/<path>` if sparse).
- **Before changing code in an area, read its doc** ([docs/README.md](docs/README.md#internals-in-reading-order); enforced in review): `00_glossary`/`01_architecture`, `02_effect-services` (+ `.repos/effect/LLMS.md`), `03_providers`, `04_environment-auth` (+ [SECURITY.md](SECURITY.md)), `05_remote`, `06_t3-connect`, `07_server-updates`, `08_product-analytics`, `09_connection-runtime`, `10_web-ui`, `11_mobile-layout`/`12_mobile-navigation`/`13_mobile-development`, `14_i18n`, `15_testing`, `16_performance-regressions`, `17_scripts`, `18_client-parity`.

## Taste

- Complexity belongs at the adapter boundary; keep orchestration pure and UI dumb.
- Client mutations use `createEnvironmentRpcCommand`, declare protected methods in `CLIENT_GUARDED_RPC_SCOPES`, and gate UI with `permissionAtom` (server stays authoritative); keep raw RPC clients inside `rpc/`.
- Server features are Effect services with `Effect.fn("Service.operation")` and thin transport handlers ([02_effect-services.md](docs/internals/02_effect-services.md)).
- `apps/web/src/components/ui` owns its look (`shadcn/no-restyle`; [10_web-ui.md](docs/internals/10_web-ui.md)).
- Inferred types over annotations; avoid `any`. Default to no comment; 1–4 lines only for constraints/quirks/invariants (`t3code/no-low-value-comments`).
- React effects are only for external system sync; derive in render and act in handlers; explain remaining effects via `// oxlint-disable-next-line t3code/no-unreasoned-state-sync -- <why>`.
- No continuously repainting animations. Do not over-index security triage on dev/maintainer-only features ([SECURITY.md](SECURITY.md)).
- If a rule here fights the task, say so loudly and get human sign-off before breaking it.
