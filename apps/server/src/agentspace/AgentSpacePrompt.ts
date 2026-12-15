// agentspace: the prompt-side of Agent Space modes, kept out of upstream files.
//
// A thread's first user message runs as a Swarm coordinator by default; `/solo` opts that
// thread out, and `/swarm` starts a swarm in any thread. `/boost`, `/grill-me` and `/learn` are
// small prompt templates. Every command works on every provider because it becomes plain text.
import type { AgentSpaceDefaultMode } from "@t3tools/contracts";

// A synchronous mirror of the setting, read on every turn. PmService loads it at startup (where a
// missing value means Swarm) and keeps it current; a server without the PM layer stays single.
const state: { defaultMode: AgentSpaceDefaultMode } = { defaultMode: "single" };

export const agentSpaceMode = {
  get: (): AgentSpaceDefaultMode => state.defaultMode,
  set: (mode: AgentSpaceDefaultMode) => {
    state.defaultMode = mode;
  },
};

const SWARM_COMMAND = /^\s*\/swarm(?:\s+([\s\S]*))?$/iu;
const SOLO_COMMAND = /^\s*\/solo(?:\s+([\s\S]*))?$/iu;
const BOOST_COMMAND = /^\s*\/boost(?:\s+([\s\S]*))?$/iu;
const GRILL_ME_COMMAND = /^\s*\/grill-me(?:\s+([\s\S]*))?$/iu;
const LEARN_COMMAND = /^\s*\/learn(?:\s+([\s\S]*))?$/iu;
const PIPELINE_FLAG = /^--pipeline(?:=|\s+)([a-z0-9][a-z0-9_-]*)(?:\s+([\s\S]*))?$/iu;
// A first word with a second slash is a path, not a command.
const ANY_SLASH_COMMAND = /^\s*\/[^\s/]+(?:\s|$)/u;

const AGENT_SPACE_COMMANDS = [
  SWARM_COMMAND,
  SOLO_COMMAND,
  BOOST_COMMAND,
  GRILL_ME_COMMAND,
  LEARN_COMMAND,
];

/** Whether `text` starts with one of Agent Space's own commands (not a provider's native one). */
export const isAgentSpaceCommand = (text: string): boolean =>
  AGENT_SPACE_COMMANDS.some((pattern) => pattern.test(text.trim()));

/** The coordinator brief. Short on purpose: the `swarm` tool description carries the details. */
function renderCoordinatorBrief(input: {
  readonly goal: string;
  readonly pipeline?: string | undefined;
}): string {
  const pipelineLine =
    input.pipeline === undefined
      ? ["- Use a pipeline only when the user or project requests one."]
      : [
          `- Run this with the "${input.pipeline}" pipeline: first call \`swarm\` with action "pipeline", pipeline "${input.pipeline}"${input.goal.length > 0 ? " and a concise goal for the shared board" : ""}, then follow its plan. Preserve required artifacts, checks, reviews and approvals.`,
        ];
  return [
    "[Agent Space: you are this thread's Swarm coordinator]",
    ...pipelineLine,
    "- Swarm keeps the thread's permissions and plan mode. Coordinate within those limits. Never code, edit files or review work yourself.",
    "- Give one worker end-to-end ownership of a change and its tests. Split only genuinely independent tasks. Available subscriptions never determine team size.",
    '- Use `swarm` action "add" with a name, role and brief. Delegate all coding and file edits to a builder (`role: "builder"` or "ui-builder"). Give parallel writers separate worktrees (`workspace: "worktree"`).',
    "- Send follow-ups to a known worker with `post_message @name`. Use `add` only for a new worker: outside pipelines, if one of your own live writers in the shared root has the same role and model, `add` starts nothing and names it; pass `fresh: true` for parallel work. Reviewers always start fresh.",
    '- Delegate each code or plan review and verification to a fresh worker (`role: "reviewer"`, "plan-reviewer", "security-reviewer" or "verifier") without `fork`. Let role routing choose the provider.',
    "- Give each worker only its goal, constraints, relevant artifacts and acceptance criteria. Let it choose the approach. Leave out chat logs and unrelated history. Do not fork conversations into briefs. Use `post_message` with specific @names and #seq references. Avoid broadcasts.",
    "- Call `swarm_wait` and end your turn while waiting. Worker reports, stops and idle notices wake you. Agent Space attempts account failover when quota runs out.",
    '- Before reporting, run checks and inspect results via `swarm` action "gates" or `pm_verify_app` when permitted. Report any checks you could not verify. Then call `swarm` action "done".',
    "- If your tools are deferred, search for `swarm` first.",
    "",
    "User request:",
    input.goal.length > 0 ? input.goal : "Ask the user what they want this swarm to do.",
  ].join("\n");
}

const expandSwarm = (rawArgs: string): string => {
  const args = rawArgs.trim();
  const flagged = PIPELINE_FLAG.exec(args);
  return flagged
    ? renderCoordinatorBrief({ pipeline: flagged[1]!, goal: (flagged[2] ?? "").trim() })
    : renderCoordinatorBrief({ goal: args });
};

const template =
  (heading: string, instructions: string, label: string, fallback: string) => (rest: string) =>
    [heading, instructions, "", label, rest.trim().length > 0 ? rest.trim() : fallback].join("\n");

const boost = template(
  "[Boost]",
  "Apply maximum rigor: think through the design from several angles, challenge your own assumptions, find edge cases and failure modes up front, and verify every change before you finish.",
  "User request:",
  "Analyze and carry out this task with deep reasoning and verification.",
);
const grillMe = template(
  "[Grill me]",
  "Do not implement yet. Interview the user with a few focused questions at a time to settle ambiguities, hidden assumptions, edge cases and trade-offs, until the specification is clear.",
  "Topic:",
  "Interview me to clarify requirements and design decisions.",
);
const learn = template(
  "[Learn]",
  "Turn the user's correction, preference or workflow into a short persistent rule or skill (for example under `.agents/skills/` or the project's agent instructions) so future sessions follow it. Say what you saved and where.",
  "What to keep:",
  "Capture the key lesson from this session for future reuse.",
);

/**
 * The text a provider receives for a user prompt. `startsSwarm` is true for a thread's first
 * user message when Swarm is the default mode; it wraps plain text in the coordinator brief.
 * Returns null when the text passes through unchanged.
 */
export function expandAgentSpacePrompt(input: {
  readonly text: string;
  readonly startsSwarm: boolean;
}): string | null {
  const text = input.text.trim();
  const swarm = SWARM_COMMAND.exec(text);
  if (swarm) return expandSwarm(swarm[1] ?? "");
  const solo = SOLO_COMMAND.exec(text);
  if (solo) return (solo[1] ?? "").trim() || null;
  const boosted = BOOST_COMMAND.exec(text);
  if (boosted) return boost(boosted[1] ?? "");
  const grilled = GRILL_ME_COMMAND.exec(text);
  if (grilled) return grillMe(grilled[1] ?? "");
  const learned = LEARN_COMMAND.exec(text);
  if (learned) return learn(learned[1] ?? "");
  // A provider's own command (`/compact`, `/model`, ...) is never wrapped.
  if (input.startsSwarm && text.length > 0 && !ANY_SLASH_COMMAND.test(text)) {
    return renderCoordinatorBrief({ goal: text });
  }
  return null;
}

/**
 * Whether a turn is a thread's first user message that should start as a Swarm coordinator:
 * Swarm is the default, a person typed it, and the thread is a top-level chat (not a worker,
 * subagent, side chat, fork, workflow step, delegated task or project manager).
 */
export function startsSwarmByDefault(input: {
  readonly defaultMode: AgentSpaceDefaultMode;
  readonly isProjectManager: boolean;
  readonly isFirstTurn: boolean;
  readonly message: {
    readonly createdBy: string;
    readonly scheduledTaskId?: unknown;
  };
  readonly thread: {
    readonly lineage: {
      readonly parentThreadId: string | null;
      readonly sideChat?: boolean | undefined;
      readonly workflowStep?: boolean | undefined;
    };
    readonly delegatedFrom?: unknown;
    readonly workflowRun?: unknown;
  };
}): boolean {
  return (
    input.defaultMode === "swarm" &&
    input.isFirstTurn &&
    !input.isProjectManager &&
    input.message.createdBy === "user" &&
    input.message.scheduledTaskId === undefined &&
    input.thread.lineage.parentThreadId === null &&
    input.thread.lineage.sideChat !== true &&
    input.thread.lineage.workflowStep !== true &&
    input.thread.delegatedFrom == null &&
    input.thread.workflowRun === undefined
  );
}
