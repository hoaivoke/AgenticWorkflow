# Subagents and delegation

For parallel edits, ask the agent to delegate each task in a separate Git worktree. **Uncommitted edits stay behind.** Without isolation, agents can edit the same files.

- **Same machine**. The worktree starts at the parent thread's commit. Commit any required edits first.
- **[Linked machine](./remote-access.md#link-another-environment)**. The worktree uses the target project's remote default branch when available. If it needs changes from your feature branch, give the agent a patch or a commit it can fetch.

When you ask for a subagent in the same environment without naming a provider or model, T3 Code uses
the [task's tier](./swarm.md#how-a-model-is-picked): research runs on `small`, design on
`frontier`, and everything else on `mid`. Within that tier
it favors the account with the most quota left for the model. Reviews prefer a different model
family from the parent. If routing is unavailable, the subagent inherits the parent's selection.

Use `@` to suggest another model. A delegated agent can't exceed the parent's [permissions](./permission-modes.md).

Expand the work duration or tap the mobile agent count. Open a delegated thread to send instructions or approve work. Provider-native agents are read-only here. Message their parent instead.

Stopping the parent also stops delegated work. Finish or cancel it before archiving. Ask the parent to [watch PRs](./source-control.md#linked-pull-requests-and-watching).
