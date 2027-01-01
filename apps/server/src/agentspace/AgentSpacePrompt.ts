// agentspace: the prompt-side of Agent Space modes, kept out of upstream files.
//
// A thread's first user message runs as a Swarm coordinator by default; `/solo` opts that
// thread out, and `/swarm` starts a swarm in any thread. `/boost`, `/grill-me` and `/learn` are
// small prompt templates. Every command works on every provider because it becomes plain text.
import type { AgentSpaceDefaultMode } from "@t3tools/contracts/pm";
import * as Effect from "effect/Effect";

import { AGENT_SPACE_HARNESS, POTETO_MODE_SKILL, pstack } from "./Pstack.ts";

// A synchronous mirror of the setting, read on every turn. AgentSpaceSettings loads it at startup
// (where a missing value means Swarm) and keeps it current; a server without the layer stays single.
const state: { defaultMode: AgentSpaceDefaultMode } = { defaultMode: "single" };

export const agentSpaceMode = {
  get: (): AgentSpaceDefaultMode => state.defaultMode,
  set: (mode: AgentSpaceDefaultMode) => {
    state.defaultMode = mode;
  },
};

type RecordCoordinator = (threadId: string) => Effect.Effect<void>;
const sink: { record: RecordCoordinator } = { record: () => Effect.void };

/** Told of each thread that receives the coordinator brief. SwarmService's layer sets it. */
export const coordinatorSink = {
  record: (threadId: string): Effect.Effect<void> => sink.record(threadId),
  set: (record: RecordCoordinator) => {
    sink.record = record;
  },
};

const SWARM_COMMAND = /^\s*\/swarm(?:\s+([\s\S]*))?$/iu;
const SOLO_COMMAND = /^\s*\/solo(?:\s+([\s\S]*))?$/iu;
const BOOST_COMMAND = /^\s*\/boost(?:\s+([\s\S]*))?$/iu;
const GRILL_ME_COMMAND = /^\s*\/grill-me(?:\s+([\s\S]*))?$/iu;
const LEARN_COMMAND = /^\s*\/learn(?:\s+([\s\S]*))?$/iu;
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

const COORDINATOR_BRIEF_HEADING =
  "[Agent Space: you are this thread's coordinator. Run pstack's poteto-mode.]";

/** Whether a prompt from `expandAgentSpacePrompt` makes its thread a Swarm coordinator. */
export const isCoordinatorBrief = (prompt: string): boolean =>
  prompt.startsWith(COORDINATOR_BRIEF_HEADING);

/**
 * The coordinator brief: pstack's poteto-mode runs the loop, and Agent Space's harness file maps
 * its Cursor tool names to `swarm`. Short on purpose: both files carry the details.
 */
function renderCoordinatorBrief(goal: string): string {
  return [
    COORDINATOR_BRIEF_HEADING,
    `Read ${pstack.file(POTETO_MODE_SKILL)} in full, including its Principles section, then ${pstack.file(AGENT_SPACE_HARNESS)}, and follow them. Start workers with \`swarm\` action "add"; if your tools are deferred, search for \`swarm\` first.`,
    "Workers keep this thread's permissions and plan mode.",
    "",
    "User request:",
    goal.length > 0 ? goal : "Ask the user what they want this run to do.",
  ].join("\n");
}

const template =
  (heading: string, instructions: string, label: string, fallback: string) => (rest: string) =>
    [heading, instructions, "", label, rest.trim().length > 0 ? rest.trim() : fallback].join("\n");

const boost = template(
  "[Boost]",
  "Before you settle on a design or an answer, compare at least two approaches and say why you chose one. List the edge cases and failure modes that could break it, and say how each is handled. If you change code, run the checks that cover it and report what they showed.",
  "User request:",
  "Continue the work already under way in this thread. If there is none, ask what to work on.",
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
  if (swarm) return renderCoordinatorBrief((swarm[1] ?? "").trim());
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
    return renderCoordinatorBrief(text);
  }
  return null;
}

const WRAPPED_PROMPT =
  /^\[(?:Agent Space: [^\]\n]*|Boost|Grill me|Learn)\]\n[\s\S]*?\n(?:User request|Topic|What to keep):\n([\s\S]*)$/u;

/**
 * The user's own words, without a brief or template around them and without the command that asked
 * for one. A provider's transcript holds the expanded prompt and the app holds what was typed, so
 * this is what the two have in common.
 */
export function typedText(text: string): string {
  const trimmed = text.trim();
  const match =
    WRAPPED_PROMPT.exec(trimmed) ??
    AGENT_SPACE_COMMANDS.map((pattern) => pattern.exec(trimmed)).find((found) => found !== null);
  return match ? (match[1] ?? "").trim() : trimmed;
}

/**
 * Whether a turn is a thread's first user message that should start as a Swarm coordinator:
 * Swarm is the default, a person typed it, and the thread is a top-level chat (not a worker,
 * subagent, side chat, fork, workflow step, delegated task or a chat begun outside the app).
 */
export function startsSwarmByDefault(input: {
  readonly defaultMode: AgentSpaceDefaultMode;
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
    readonly historyOrigin?: string | undefined;
  };
}): boolean {
  return (
    input.defaultMode === "swarm" &&
    input.isFirstTurn &&
    input.message.createdBy === "user" &&
    input.message.scheduledTaskId === undefined &&
    input.thread.lineage.parentThreadId === null &&
    input.thread.lineage.sideChat !== true &&
    input.thread.lineage.workflowStep !== true &&
    input.thread.delegatedFrom == null &&
    input.thread.workflowRun === undefined &&
    input.thread.historyOrigin !== "v1_import"
  );
}
