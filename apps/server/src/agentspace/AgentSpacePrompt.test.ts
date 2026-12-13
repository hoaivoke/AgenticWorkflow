import { describe, expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";

import { OrchestrationEffectWorkerV2 } from "../orchestration-v2/EffectWorker.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../orchestration-v2/testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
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
    expect(text).not.toContain("read-only");
    expect(text).toContain('role: "builder"');
    expect(text).toContain('role: "reviewer"');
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
    expect(text).not.toContain("read-only");
    expect(text).toContain('role: "builder"');
    expect(text).toContain('role: "reviewer"');
    expect(text).toContain("without `fork`");
    expect(text).toContain("acceptance criteria");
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

it.effect.each([
  { type: "workspaceWrite", writableRoots: [], networkAccess: false },
  { type: "readOnly", access: { type: "restricted", readableRoots: [] }, networkAccess: false },
])("preserves the $type sandbox, approvals and plan mode on a Swarm turn", (sandboxPolicy) =>
  Effect.gen(function* () {
    const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
    const threadId = ThreadId.make("swarm-policy");
    const policy = { approvalPolicy: "on-request", sandboxPolicy };
    const layer = ProviderReplayHarness.layerWithRegistry(
      { name: "swarm-policy", runtimePolicyOverride: policy },
      ProviderAdapterRegistry.layerSingle(
        makeCapturingCodexAdapter(turns, { modelSelection, response: "Done" }),
      ),
      { runEffectWorker: false },
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* OrchestratorV2;
      const worker = yield* OrchestrationEffectWorkerV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project"),
        title: "Swarm",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "plan",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start"),
        threadId,
        messageId: MessageId.make("message"),
        text: "/swarm Plan a migration",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      const [turn] = yield* Ref.get(turns);
      expect(turn?.text).toContain("Swarm coordinator");
      expect(turn?.runtimePolicy).toMatchObject({
        ...policy,
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });
    }).pipe(Effect.provide(layer));
  }),
);
