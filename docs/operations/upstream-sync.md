# Upstream sync

Agent Space (`hoaivoke/AgenticWorkflow`) tracks upstream T3 Code (`pingdotgg/t3code` `main`) directly by merging `upstream/main` into `sync/upstream` and promoting to `pm` once checks pass.

## Automatic

`.github/workflows/sync-upstream.yml` runs daily and on demand (Actions, Sync upstream, Run workflow). When `pingdotgg/t3code` `main` has new commits, it:

1. merges `upstream/main` into `sync/upstream` from `origin/pm`, regenerating `pnpm-lock.yaml` when that is the only conflict;
2. runs `vp run check:changed upstream/main`, `node scripts/pm-i18n.ts check`, and the fork regression test suite;
3. comments on the open "Upstream sync" issue (or opens one) and writes a Job Summary with recent upstream commits, check results, or conflicting files.

It never changes `pm` on a schedule. To test-drive a big update before promoting, run the workflow with **build_preview** ticked to get a downloadable Apple Silicon `.dmg` artifact from `sync/upstream` without publishing a release. To take the update, run the workflow with **promote** ticked: it saves the old tip as `backup/pm-pre-sync-<timestamp>-<run_id>` and updates `pm`. Because workflow pushes with `GITHUB_TOKEN` do not trigger other workflows, run **Actions → Fork Mac release → Run workflow** on `pm` (or `gh workflow run fork-mac-release.yml --ref pm`) afterward to publish a Mac release (and **Fork Android release** the same way for the Android APK).

## By hand

For a conflict the workflow reported:

```sh
git fetch origin
git remote add upstream https://github.com/pingdotgg/t3code.git 2>/dev/null || true
git fetch --no-tags upstream main
git switch -c sync/manual origin/pm
git merge upstream/main
# resolve conflicts, git add them, git commit
vp i && vp run check:changed upstream/main
```

- `pnpm-lock.yaml`: take upstream's (`git checkout --theirs pnpm-lock.yaml`), then `vp install --lockfile-only`.
- Keep fork edits marked `// agentspace:`, `// pipelines:`, or `// t3code-pm:` alongside upstream's new code.
- Keep fork SQLite migrations in `apps/server/src/pm/PmMigrations.ts` under the separate `pm_migrations` ledger at high IDs (`>= 100`).
