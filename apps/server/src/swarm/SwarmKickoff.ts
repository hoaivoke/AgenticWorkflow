// agentspace: the kickoff a Swarm worker starts from, in pstack's form. Kept free of server
// services so evals can import it at any commit.
import { TIER_ORDER, type Tier } from "@t3tools/pipelines";

const WORKER_RESOURCES =
  'For current quota, context or elapsed time, use `swarm` action "resources". If running low, report verified progress and remaining work.';

const REVIEWER_RULES =
  "When reviewing, report only a bug this change adds that a user would hit, or a failing check. Show each one with the command and its output, or the exact inputs and the wrong result, and give the smallest fix, preferring to remove code. Leave out style, hardening, missing tests and unlikely cases. No findings is a normal result. On a re-check, look only at the fixes for earlier findings.";
const WRITER_RULES =
  "A review finding is a claim, not an order. Fix it only if you can reproduce it with inputs the code gets today, and make the smallest fix. Decline the rest with a reason, including guards for inputs no caller sends, extra tests and speed guesses. If the fixes would outgrow the original change, stop and tell the coordinator.";

/**
 * How a worker was started, kept in its member row's `role` column as words, such as
 * `poteto-agent readonly mid`, so failover and recovery can repeat its kickoff and tier.
 */
export interface WorkerProfile {
  readonly tier: Tier | null;
  readonly agent: "poteto-agent" | null;
  readonly readonly: boolean;
  /** Started with `crossCheck`: reviews, second opinions and judges. */
  readonly review: boolean;
}

export const mayEdit = (profile: WorkerProfile) => !profile.readonly && !profile.review;

export const encodeProfile = (profile: WorkerProfile): string | null =>
  [
    profile.agent,
    profile.readonly ? "readonly" : null,
    profile.review ? "review" : null,
    profile.tier,
  ]
    .filter(Boolean)
    .join(" ") || null;

export const decodeProfile = (role: string | null): WorkerProfile => {
  const words = new Set((role ?? "").split(/\s+/));
  return {
    tier: TIER_ORDER.find((tier) => words.has(tier)) ?? null,
    agent: words.has("poteto-agent") ? "poteto-agent" : null,
    readonly: words.has("readonly"),
    review: words.has("review"),
  };
};

/** pstack's kickoff lines: worker.md first, then the agent file for a `poteto-agent`. */
export const kickoffLines = (pstackRoot: string, profile: WorkerProfile): ReadonlyArray<string> => [
  `Read ${pstackRoot}/skills/poteto-mode/worker.md before anything else.`,
  ...(profile.agent === "poteto-agent"
    ? [
        `You are a poteto-agent. Read ${pstackRoot}/agents/poteto-agent.md and follow it. The poteto-mode skill is at ${pstackRoot}/skills/poteto-mode/SKILL.md, and ${pstackRoot}/docs/harness/agent-space.md maps its Cursor names to Agent Space.`,
      ]
    : []),
  ...(profile.readonly ? ["Read-only: do not edit, create or delete files."] : []),
  ...(profile.review ? [REVIEWER_RULES] : []),
  ...(mayEdit(profile) ? [WRITER_RULES] : []),
];

/** A brief may already carry the worker.md line; the kickoff puts it first exactly once. */
const withoutWorkerRulesLine = (brief: string) =>
  brief
    .split("\n")
    .filter((line) => !/^Read \S*worker\.md before anything else\.?$/u.test(line.trim()))
    .join("\n");

export function renderSwarmWorkerEnvelope(input: {
  readonly pstackRoot: string;
  readonly swarmTitle: string;
  readonly memberName: string;
  readonly coordinatorThreadId: string;
  readonly primaryChannel: string;
  readonly profile: WorkerProfile;
  readonly brief: string;
}): string {
  return [
    ...kickoffLines(input.pstackRoot, input.profile),
    "",
    `## Swarm member: @${input.memberName}`,
    input.swarmTitle
      ? `Swarm: ${input.swarmTitle}`
      : `Swarm coordinator: ${input.coordinatorThreadId}`,
    `Your primary channel is #${input.primaryChannel}.`,
    "",
    "Use `post_message` with @names and #seq references. Post `@coordinator [done]` with results and checks only when the work is complete. If you cannot finish, post `@coordinator [blocked]` with the blocker and what you need next; never mark blocked work `[done]`. Call `swarm_wait` and end your turn when waiting for peers.",
    'Use `swarm` action "progress" to checkpoint or read your own progress, and "recover" for a fresh context.',
    WORKER_RESOURCES,
    "",
    "## Assignment",
    withoutWorkerRulesLine(input.brief).trim(),
  ].join("\n");
}
