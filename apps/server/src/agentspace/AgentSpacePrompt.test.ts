import { describe, expect, it } from "@effect/vitest";

import {
  expandAgentSpacePrompt,
  isAgentSpaceCommand,
  startsSwarmByDefault,
} from "./AgentSpacePrompt.ts";

const topLevel = {
  lineage: { parentThreadId: null },
  delegatedFrom: undefined,
  workflowRun: undefined,
};

const firstUserTurn = {
  defaultMode: "swarm" as const,
  isProjectManager: false,
  isFirstTurn: true,
  message: { createdBy: "user" },
  thread: topLevel,
};

describe("expandAgentSpacePrompt", () => {
  it("wraps a first message in the coordinator brief when Swarm is the default", () => {
    const text = expandAgentSpacePrompt({ text: "Add dark mode", startsSwarm: true }) ?? "";
    expect(text).toContain("Swarm coordinator");
    expect(text).toContain("Do small or single-step work yourself");
    expect(text.endsWith("Add dark mode")).toBe(true);
  });

  it("leaves later messages and provider commands alone", () => {
    expect(expandAgentSpacePrompt({ text: "Add dark mode", startsSwarm: false })).toBeNull();
    expect(expandAgentSpacePrompt({ text: "/compact", startsSwarm: true })).toBeNull();
    expect(expandAgentSpacePrompt({ text: "/model opus", startsSwarm: true })).toBeNull();
  });

  it("/solo opts a first message out, and /swarm starts one anywhere", () => {
    expect(expandAgentSpacePrompt({ text: "/solo fix the typo", startsSwarm: true })).toBe(
      "fix the typo",
    );
    expect(expandAgentSpacePrompt({ text: "/swarm ship it", startsSwarm: false })).toContain(
      "Swarm coordinator",
    );
  });

  it("/swarm --pipeline binds the pipeline before anything else", () => {
    const text =
      expandAgentSpacePrompt({
        text: "/swarm --pipeline scorched-earth verify the counters",
        startsSwarm: false,
      }) ?? "";
    expect(text).toContain('pipeline "scorched-earth"');
    expect(text).not.toContain("Do small or single-step work yourself");
    expect(text.endsWith("verify the counters")).toBe(true);
  });

  it("knows its own commands from a provider's", () => {
    expect(isAgentSpaceCommand("/swarm x")).toBe(true);
    expect(isAgentSpaceCommand("/grill-me")).toBe(true);
    expect(isAgentSpaceCommand("/compact")).toBe(false);
    // Removed commands go to the provider untouched.
    expect(isAgentSpaceCommand("/plan x")).toBe(false);
    expect(isAgentSpaceCommand("/smart x")).toBe(false);
  });
});

describe("startsSwarmByDefault", () => {
  it("starts a swarm only for a person's first message in a top-level thread", () => {
    expect(startsSwarmByDefault(firstUserTurn)).toBe(true);
    expect(startsSwarmByDefault({ ...firstUserTurn, defaultMode: "single" })).toBe(false);
    expect(startsSwarmByDefault({ ...firstUserTurn, isFirstTurn: false })).toBe(false);
    expect(startsSwarmByDefault({ ...firstUserTurn, isProjectManager: true })).toBe(false);
    expect(startsSwarmByDefault({ ...firstUserTurn, message: { createdBy: "agent" } })).toBe(false);
    expect(
      startsSwarmByDefault({
        ...firstUserTurn,
        message: { createdBy: "user", scheduledTaskId: "task-1" },
      }),
    ).toBe(false);
  });

  it("never turns side chats, forks, subagents or workflow steps into coordinators", () => {
    for (const thread of [
      { ...topLevel, lineage: { parentThreadId: "thread-1" } },
      { ...topLevel, lineage: { parentThreadId: null, sideChat: true } },
      { ...topLevel, lineage: { parentThreadId: null, workflowStep: true } },
      { ...topLevel, delegatedFrom: { environmentId: "env" } },
      { ...topLevel, workflowRun: { runId: "run-1" } },
    ]) {
      expect(startsSwarmByDefault({ ...firstUserTurn, thread })).toBe(false);
    }
  });
});
