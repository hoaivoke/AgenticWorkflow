// agentspace: pstack (https://github.com/backnotprop/pstack, MIT) runs Agent Space's coordinator
// loop and worker rules. The pinned copy ships inside the server and is written under the state
// dir at startup, so every provider reads the same files by absolute path.
import { BUILTIN_TIERS, RESERVED_DRIVERS, type Tier } from "@t3tools/pipelines";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { ServerConfig } from "../config.ts";
import { PSTACK_COMMIT, PSTACK_FILES, PSTACK_VERSION } from "./pstack.generated.ts";

const HARNESS_DOC = "docs/harness/agent-space.md";
const COMPLETE_MARKER = ".complete";

// A synchronous mirror read on every turn and worker launch; the layer sets it at startup.
const state: { root: string } = { root: "<pstack>" };

export const pstack = {
  root: (): string => state.root,
  /** The absolute path of a file in the pstack folder, such as `skills/poteto-mode/SKILL.md`. */
  file: (relative: string): string => `${state.root}/${relative}`,
  setRoot: (root: string) => {
    state.root = root;
  },
};

export const POTETO_MODE_SKILL = "skills/poteto-mode/SKILL.md";
export const AGENT_SPACE_HARNESS = HARNESS_DOC;

const describeTier = (tier: Tier) =>
  BUILTIN_TIERS[tier]
    .filter((candidate) => tier === "small" || !RESERVED_DRIVERS.includes(candidate.provider))
    .map((candidate) =>
      [candidate.provider, candidate.model, candidate.effort].filter(Boolean).join(" "),
    )
    .join(", ");

/** pstack's harness mapping for Agent Space, in the format of its `docs/harness/*.md` files. */
const renderAgentSpaceHarness = (root: string): string =>
  [
    "# pstack in Agent Space",
    "",
    `pstack skills use Cursor names. In Agent Space you work inside T3 Code as a Swarm coordinator or a Swarm worker, on whichever provider runs your thread. Read this file once per session, then map each Cursor name in a skill with the tables below. \`<pstack>\` means \`${root}\`. Where this file and another harness file disagree, this file wins. If a Cursor field has no row, drop it and say so. Never pass a field or value the tool schema rejects.`,
    "",
    "## Tools",
    "",
    "| Cursor | Agent Space |",
    "| --- | --- |",
    '| `Task` | `swarm` action `"add"` with a `name` and a `brief`, plus the fields below. For N workers on one brief pass `n`. For one worker per slice pass `tasks`. Never use your provider\'s own subagent tool: Swarm workers show on the board, run on any vendor, and move to another account when one hits its usage limit. |',
    "| Wait for a background subagent | `swarm_wait`, then end your turn. Worker posts, stops and idle notices wake you. |",
    "| A subagent's result | Its `@coordinator [done]` or `[blocked]` post. Use `read_board` for the full text. |",
    '| Stop a subagent | `swarm` action `"kill"` with its `name`. |',
    "| `AskQuestion` | Your provider's question tool. Without one, ask in chat with numbered options. |",
    "| Open a todolist, or copy steps into the todolist tool | Your provider's todo tool. Without one, keep the list in your reply and update it at each phase. |",
    '| Run another pstack skill (`/name` or "the **name** skill") | Read `<pstack>/skills/<name>/SKILL.md` and follow it. |',
    "",
    "## Subagent fields",
    "",
    "| Cursor | Agent Space |",
    "| --- | --- |",
    '| `subagent_type: generalPurpose`, `readonly: false`, `run_in_background: true`, `environment: "local"` | Omit. Workers always run in the background and share your checkout, so give parallel writers their own worktrees. |',
    '| `subagent_type: "poteto-agent"` | `agent: "poteto-agent"`. Agent Space puts the agent file and this skill\'s path in the kickoff. |',
    "| `comment-sicko` | Omit `agent` and start the brief with `Read <pstack>/agents/comment-sicko.md in full before any work.` |",
    "| `readonly: true` | `readonly: true`. The worker shares your checkout and its kickoff says not to edit files. Check `git status` afterward. |",
    '| `environment: "cloud"`, `cloud_base_branch: <b>` | `workspace: "worktree"`. Name the branch or commit the worker checks out first. |',
    "| `resume` | `post_message @name` for a follow-up, fix round or re-check of the same work. Add a fresh worker only when that worker is near its context limit, the task needs independence from it, or it is stuck. This overrides poteto-mode's fresh-subagent default. |",
    "| `file_attachments` | List the paths in the brief. |",
    "",
    "Agent Space starts every worker's kickoff with `Read <pstack>/skills/poteto-mode/worker.md before anything else.` and adds the board rules, so leave both out of the brief.",
    "",
    "## Models",
    "",
    "Agent Space routes each worker by tier to this swarm's primary provider (the Claude or Antigravity account with the most dollars of usage left) and skips accounts at their usage limit. Codex is kept for coordinating and code review: the only worker jobs it takes are `small` ones, in turns with the primary while it has more than 15% of its usage left, unless it is the only account that can work or you pin it with `modelSelection`. Pass `tier`, not a Cursor slug. Use `crossCheck: true` for a review or second opinion: it runs on Codex while Codex has usage left, then on a different model family than the primary provider.",
    "",
    "| Cursor | Agent Space |",
    "| --- | --- |",
    `| \`swarm workers\`, trivial mechanical edits, verification, light research | \`tier: "small"\` (${describeTier("small")}) |`,
    `| Code, prose and judgment: \`feature, refactoring\`, \`bug-fix\`, \`perf-issue\`, \`hillclimb\`, \`judgment and prose\` | \`tier: "mid"\` (${describeTier("mid")}) |`,
    `| A role raised for the hardest or subtlest work, and Fable's two-failed-runs exception | \`tier: "frontier"\` (${describeTier("frontier")}) |`,
    '| A diverse review or design panel | Pass `tier: "frontier"` with `crossCheck: true`. For one seat per vendor, call `swarm` action `"models"` and pass `modelSelection` (`instanceId`, `model`) per seat. |',
    "| A second opinion | The same brief with `tier` and `crossCheck: true`. |",
    "| `auto`, `inherit-parent` | Omit `tier` and `modelSelection`. The worker runs on your model, or on the `mid` tier if you are on Codex. |",
    "| The pstack settings file, `/setup-pstack` model lines | Not used. These tiers replace them. |",
    '| Raise a running worker one level | `swarm` action `"model"` with its `name` and `escalate: 1`. |',
    "",
    "## Reviews",
    "",
    "- Ask for one review, with `crossCheck: true`.",
    "- Forward only findings that come with proof and that you agree with.",
    "- Have the same reviewer re-check those fixes once, then decide yourself. No third round.",
    "",
    "## Decisions",
    "",
    "Use these when the choice comes up or the user names one. Skip them for a small fix.",
    "",
    "| Name | Do this |",
    "| --- | --- |",
    "| `/design-principles` | Before you pick a design, default or scope, read the project's `design-principles` skill, or its `AGENTS.md` if it has none. Say which principle decided. |",
    "| `/project-goals` | Name the number the work should move, from the project's `project-goals` skill if it has one. Measure it before and after. |",
    "| `/empirical-research` | When the user asks whether an idea is worth it, restate it as a claim that can fail and write down the result that would reject it. Run the cheapest test that could, with today's behavior as the control. Report VERIFIED, NOT VERIFIED or INCONCLUSIVE with the numbers. |",
    "",
    "## Bugs",
    "",
    "For bug reports only, not ordinary changes. Keep every proven bug in `.t3/bugs.md` in the main checkout, one line each: `open | file:line | what goes wrong | cause`. Never commit it. Only the coordinator writes it.",
    "",
    "1. Except in a review, tell workers to post every bug they can prove, and to fix only the ones in their brief.",
    "2. Before any fix, read the whole file and group the lines by cause. One cause gets one fix, at the cause, from one worker. Sharing a file or a symptom does not prove a shared cause.",
    "3. Before a bug fix changes a limit, default, flag or condition, run `git log -S'<current text>' -- <file>`. If an earlier fix set it, do not switch it back. Find a change that satisfies both bugs, and check both.",
    "4. Replace `open` with the fixing commit and keep the line. Bugs outside the user's request stay open, so list them in your report.",
    "",
    "## Board",
    "",
    "- Send a follow-up to a known worker with `post_message @name` and `#seq` references. Avoid broadcasts.",
    "- Workers keep your thread's permissions and plan mode.",
    '- Before you report, run checks with `swarm` action `"gates"` and `commands`, or `pm_verify_app` for an app. Then call `swarm` action `"done"`.',
    "",
    "## Paths",
    "",
    "| Cursor | Agent Space |",
    "| --- | --- |",
    "| `.cursor/skills/`, `~/.cursor/skills/` | Your provider's skill folders, as poteto-mode's Harness section lists them. |",
    "| `.cursor/rules/*.mdc`, always-applied rules | The project's `AGENTS.md` or `CLAUDE.md`. |",
    "| `https://github.com/cursor/plugins/blob/main/pstack/<path>` | `<pstack>/<path>` when that file exists. Read the local copy and never fetch it. Give the user the URL when they need a link. |",
    "",
    "## Cursor-only features",
    "",
    "Agent Space has no Cursor Automations, Bugbot setup, or Cursor cloud agents. When a step needs one, put one line in your reply, `Skipped in Agent Space: <step>. <reason>.`, then go on to the next step. Do not stop, ask, or retry. When a later step needs what the skipped step made, such as a URL or a key, leave a placeholder and name it in the line.",
    "",
    "| Cursor | Agent Space |",
    "| --- | --- |",
    "| Cursor Automations: routines, `update_state` routine calls, `api2.cursor.sh/automations` webhooks, routine wakes, and `SendToUser` secret requests | Skip with the line. |",
    "| Bugbot | Bugbot comments on a GitHub PR are ordinary review threads, so triage them with the forge command that the step gives. Skip a step that starts, waits for, or configures Bugbot when the PR has no Bugbot check or comment. |",
    '| Cursor cloud agents | `environment: "cloud"` maps to a worktree, as in Subagent fields. Skip a step that needs the cloud agent itself. |',
    "| A built-in PR tool | T3 Code's pull request tools when your thread lists them, else the forge command that the step gives. That is not a skip, so write no line. |",
    "",
  ].join("\n");

/**
 * Writes the bundled pstack to `<stateDir>/pstack/<commit>/` once per pinned commit, refreshes
 * the Agent Space harness doc, and prunes older copies. Returns the folder.
 */
export const materializePstack = Effect.fn("Pstack.materialize")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = path.join(stateDir, "pstack");
  const name = PSTACK_COMMIT.slice(0, 12);
  const root = path.join(base, name);
  yield* fs.makeDirectory(base, { recursive: true });
  if (!(yield* fs.exists(path.join(root, COMPLETE_MARKER)))) {
    const staging = yield* fs.makeTempDirectory({ directory: base, prefix: ".staging-" });
    for (const [file, text, executable] of PSTACK_FILES) {
      const target = path.join(staging, file);
      yield* fs.makeDirectory(path.dirname(target), { recursive: true });
      yield* fs.writeFileString(target, text);
      if (executable) yield* fs.chmod(target, 0o755);
    }
    yield* fs.writeFileString(path.join(staging, COMPLETE_MARKER), `${PSTACK_VERSION}\n`);
    yield* fs.remove(root, { recursive: true, force: true });
    yield* fs.rename(staging, root);
  }
  // The harness doc comes from this server, not the pin, so it is rewritten on every start.
  const harness = path.join(root, HARNESS_DOC);
  const next = `${harness}.next`;
  yield* fs.makeDirectory(path.dirname(harness), { recursive: true });
  yield* fs.writeFileString(next, renderAgentSpaceHarness(root));
  yield* fs.rename(next, harness);
  for (const entry of yield* fs.readDirectory(base)) {
    if (entry !== name) yield* fs.remove(path.join(base, entry), { recursive: true, force: true });
  }
  return root;
});

/** Writes pstack under the server's state dir and points the prompt mirror at it. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    yield* materializePstack(config.stateDir).pipe(
      Effect.tap((root) => Effect.sync(() => pstack.setRoot(root))),
      Effect.catch((error) => Effect.logWarning("Could not write pstack", error)),
    );
  }),
);
