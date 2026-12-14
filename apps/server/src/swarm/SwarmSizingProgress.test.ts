import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import type { ProviderSnapshot } from "@t3tools/pipelines";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PipelineService from "../pipelines/PipelineService.ts";
import {
  assistantMessage,
  layerFakes,
  makeWorld,
  messagesTo,
  PROJECT,
  shellFor,
  type PmWorld,
} from "../pm/Pm.testkit.ts";
import * as SwarmMcpHandlers from "./SwarmMcpHandlers.ts";
import { SwarmToolkit } from "./SwarmMcpTools.ts";
import {
  RESUME_CONTEXT_MAX_BYTES,
  renderBoundedResumeContext,
  type SwarmWorkerProgressRow,
} from "./SwarmProgress.ts";
import * as SwarmService from "./SwarmService.ts";
import { planSwarmSizing } from "./SwarmSizing.ts";
import * as SwarmStore from "./SwarmStore.ts";

const effort = (id: string) => ({ id, choices: ["low", "medium", "high", "xhigh"] });
const CLAUDE_PROVIDER: ProviderSnapshot = {
  instanceId: "claudeAgent",
  driver: "claudeAgent",
  enabled: true,
  models: [
    { slug: "claude-opus-5-5", name: "Claude Opus 5.5", reasoning: effort("effort") },
    { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoning: effort("effort") },
  ],
};
const ANTIGRAVITY_PROVIDER: ProviderSnapshot = {
  instanceId: "antigravity",
  driver: "antigravity",
  enabled: true,
  models: [
    { slug: "gemini-4-neon", name: "Gemini 4 Neon", reasoning: effort("thinkingLevel") },
    { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", reasoning: effort("thinkingLevel") },
  ],
};

const scopeFor = (world: PmWorld, threadId: string) => {
  const shell = world.shells.get(threadId);
  return {
    environmentId: EnvironmentId.make("environment:swarm-sp"),
    requestNamespace: `provider:${threadId}`,
    thread: {
      threadId: ThreadId.make(threadId),
      providerSessionId: `provider:${threadId}`,
      providerInstanceId: shell?.providerInstanceId ?? ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration" as const]),
    issuedAt: 0,
  };
};

type ToolName = keyof typeof SwarmToolkit.tools;

const harness = (
  world: PmWorld,
  options?: {
    readonly providers?: ReadonlyArray<ProviderSnapshot>;
    readonly limitedProviders?: ReadonlyMap<string, string>;
    readonly workspaceRoot?: string;
    readonly gateResults?: ReadonlyArray<{
      readonly command: string;
      readonly exitCode: number;
      readonly summary: string;
    }>;
  },
) => {
  const swarmLayer = SwarmService.layer.pipe(Layer.provideMerge(SwarmStore.layer));
  const basePipelineLayer = PipelineService.layerTest({
    providers: options?.providers ?? [CLAUDE_PROVIDER, ANTIGRAVITY_PROVIDER],
    ...(options?.limitedProviders ? { limitedProviders: options.limitedProviders } : {}),
  });
  const pipelineLayer =
    options?.workspaceRoot === undefined && options?.gateResults === undefined
      ? basePipelineLayer
      : Layer.effect(
          PipelineService.PipelineService,
          Effect.gen(function* () {
            const base = yield* PipelineService.PipelineService;
            return {
              ...base,
              configFor: (projectId) =>
                base.configFor(projectId).pipe(
                  Effect.map((loaded) => ({
                    ...loaded,
                    root: options.workspaceRoot ?? loaded.root,
                  })),
                ),
              runGates: (input) => {
                if (options.gateResults === undefined) return base.runGates(input);
                const passed = options.gateResults.every((r) => r.exitCode === 0);
                return Effect.succeed({
                  passed,
                  results: options.gateResults,
                  gatesFile: null,
                  report: `${passed ? "PASS" : "FAIL"} (${options.gateResults.filter((r) => r.exitCode === 0).length}/${options.gateResults.length} commands passed)`,
                });
              },
            };
          }),
        ).pipe(Layer.provide(basePipelineLayer));

  return McpToolAccess.HandlersLayer.layer(SwarmMcpHandlers.layer).pipe(
    Layer.provideMerge(swarmLayer),
    Layer.provideMerge(layerFakes(world)),
    Layer.provideMerge(pipelineLayer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
};

const callAs = Effect.fn("swarmSizingProgressTest.callAs")(function* (
  world: PmWorld,
  threadId: string,
  name: ToolName,
  params: Record<string, unknown>,
) {
  const toolkit = yield* SwarmToolkit;
  const parts = yield* toolkit
    .handle(name as never, params as never)
    .pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(world, threadId)),
    );
  return parts.at(-1)?.result as unknown as {
    result?: string;
    seq?: number;
    headSeq?: number;
    code?: string;
    message?: string;
  };
});

const setupCoord = (
  world: PmWorld,
  id: string,
  overrides?: Partial<Parameters<typeof shellFor>[1]>,
) => {
  const coordId = ThreadId.make(id);
  world.shells.set(
    coordId,
    shellFor(coordId, {
      projectId: ProjectId.make(PROJECT),
      title: "Swarm",
      status: "running",
      activeRunId: RunId.make(`run:${id}`),
      ...overrides,
    }),
  );
  return coordId;
};

describe("Swarm automatic sizing", () => {
  it("never hard-caps one provider at one worker, groups excess tasks without dropping any, and scales down on low quota", () => {
    const healthyOneProvider = planSwarmSizing({
      baseName: "fix",
      brief: "Fix independent modules.",
      tasks: ["Fix src/a.ts", "Fix src/b.ts", "Fix src/c.ts", "Fix src/d.ts", "Fix src/e.ts"],
      roleName: "builder",
      roleAccess: "write",
      requestedWorkspace: "worktree",
      canUseWorktree: true,
      runtimeMode: "full-access",
      interactionMode: "default",
      eligibleOptions: [
        { instanceId: "claudeAgent", model: "claude-sonnet-5-5", remainingPercent: 85 },
      ],
    });
    expect(healthyOneProvider.slices).toHaveLength(3);
    expect(healthyOneProvider.slices.flatMap((s) => s.tasks).toSorted()).toEqual([
      "Fix src/a.ts",
      "Fix src/b.ts",
      "Fix src/c.ts",
      "Fix src/d.ts",
      "Fix src/e.ts",
    ]);
    expect(healthyOneProvider.workspaceMode).toBe("worktree");
    expect(healthyOneProvider.rationale).toContain("3 workers");

    const lowQuota = planSwarmSizing({
      baseName: "fix",
      brief: "Fix independent modules.",
      tasks: ["Fix src/a.ts", "Fix src/b.ts", "Fix src/c.ts"],
      roleName: "builder",
      roleAccess: "write",
      requestedWorkspace: "worktree",
      canUseWorktree: true,
      runtimeMode: "full-access",
      interactionMode: "default",
      eligibleOptions: [
        { instanceId: "claudeAgent", model: "claude-sonnet-5-5", remainingPercent: 10 },
      ],
    });
    expect(lowQuota.slices).toHaveLength(1);
    expect(lowQuota.slices[0]?.tasks).toHaveLength(3);
    expect(lowQuota.rationale).toContain("capacity 1");
  });

  it("keeps single/dependent tasks together and groups overlapping writer files without dropping tasks", () => {
    const dependent = planSwarmSizing({
      baseName: "mig",
      brief: "Run schema change.",
      tasks: [
        "1. Update schema in src/db.ts",
        "2. After step 1, update query helpers in src/queries.ts",
      ],
      roleName: "builder",
      roleAccess: "write",
      requestedWorkspace: "worktree",
      canUseWorktree: true,
      runtimeMode: "full-access",
      interactionMode: "default",
      eligibleOptions: [
        { instanceId: "claudeAgent", model: "claude-sonnet-5-5", remainingPercent: 90 },
        { instanceId: "antigravity", model: "gemini-4-neon", remainingPercent: 90 },
      ],
    });
    expect(dependent.slices).toHaveLength(1);
    expect(dependent.slices[0]?.tasks).toHaveLength(2);
    expect(dependent.rationale).toContain("task dependencies");

    const overlappingWriters = planSwarmSizing({
      baseName: "auth",
      brief: "Harden auth & billing.",
      tasks: [
        "Reject expired tokens in src/token.ts",
        "Reject wrong audience in src/token.ts",
        "Clamp quota in src/billing.ts",
      ],
      roleName: "builder",
      roleAccess: "write",
      canUseWorktree: true,
      runtimeMode: "full-access",
      interactionMode: "default",
      eligibleOptions: [
        { instanceId: "claudeAgent", model: "claude-sonnet-5-5", remainingPercent: 90 },
        { instanceId: "antigravity", model: "gemini-4-neon", remainingPercent: 90 },
      ],
    });
    expect(overlappingWriters.slices).toHaveLength(2);
    expect(overlappingWriters.workspaceMode).toBe("worktree");
    expect(overlappingWriters.slices[0]?.tasks).toEqual([
      "Reject expired tokens in src/token.ts",
      "Reject wrong audience in src/token.ts",
    ]);
    expect(overlappingWriters.slices[1]?.tasks).toEqual(["Clamp quota in src/billing.ts"]);
    expect(overlappingWriters.rationale).toContain("shared writer file targets");
  });

  it.effect(
    "auto-sizes multi-task fanout end-to-end across providers, isolates parallel writers, respects workspace=inherit, approval-required, explicit n, and reviewer family avoidance",
    () => {
      const world = makeWorld();
      const coordId = setupCoord(world, "thread:size-e2e");
      const providers: ReadonlyArray<ProviderSnapshot> = [
        { ...CLAUDE_PROVIDER, usageRemainingPercent: 80 },
        { ...ANTIGRAVITY_PROVIDER, usageRemainingPercent: 75 },
      ];
      return Effect.gen(function* () {
        // 1) Independent writer tasks with omitted workspace auto-isolate into worktrees and spread across eligible accounts.
        const addedWriters = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "fix",
          role: "builder",
          tasks: ["Fix src/alpha.ts", "Fix src/beta.ts"],
          brief: "Fix each module and run its tests.",
        });
        expect(addedWriters.result).toContain("@fix-1");
        expect(addedWriters.result).toContain("@fix-2");
        expect(addedWriters.result).toContain("workspace=worktree");
        expect(addedWriters.result).toContain("Sizing:");
        const writerLaunches = world.launches.slice(-2);
        expect(writerLaunches.every((l) => l.workspaceStrategy.type === "worktree")).toBe(true);
        const writerInstances = new Set(writerLaunches.map((l) => l.modelSelection.instanceId));
        expect(writerInstances.size).toBe(2);

        // 2) Explicit workspace="inherit" serializes writer tasks onto 1 worker so parallel writers never collide.
        const serialized = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "ser",
          role: "builder",
          workspace: "inherit",
          tasks: ["Update src/one.ts", "Update src/two.ts"],
          brief: "Apply both edits.",
        });
        expect(serialized.result).toContain("@ser ");
        expect(serialized.result).not.toContain("@ser-2");
        expect(serialized.result).toContain("workspace=inherit");
        expect(serialized.result).toContain("serialized to 1 writer");
        const serLaunch = world.launches.at(-1)!;
        expect(serLaunch.initialMessage?.text).toContain("Update src/one.ts");
        expect(serLaunch.initialMessage?.text).toContain("Update src/two.ts");

        // 3) Explicit n is respected even with more tasks (groups without dropping).
        const explicitN = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "grp",
          role: "researcher",
          n: 2,
          tasks: ["Inspect A", "Inspect B", "Inspect C"],
          brief: "Report findings.",
        });
        expect(explicitN.result).toContain("@grp-1");
        expect(explicitN.result).toContain("@grp-2");
        expect(explicitN.result).not.toContain("@grp-3");
        expect(explicitN.result).toContain("explicit n=2");
        const grpTexts = world.launches
          .slice(-2)
          .map((l) => l.initialMessage?.text ?? "")
          .join("\n");
        expect(grpTexts).toContain("Inspect A");
        expect(grpTexts).toContain("Inspect B");
        expect(grpTexts).toContain("Inspect C");

        // 4) Approval-required permission mode keeps automatic writer tasks on 1 worker even with plenty of capacity.
        const coordApproval = setupCoord(world, "thread:size-approval");
        const service = yield* SwarmService.SwarmService;
        const approvalWriter = yield* service.swarmAction(
          coordApproval,
          { runtimeMode: "approval-required", interactionMode: "default" },
          {
            action: "add",
            name: "safe",
            role: "builder",
            tasks: ["Edit src/x.ts", "Edit src/y.ts"],
            brief: "Edit carefully.",
          },
        );
        expect(approvalWriter.result).toContain("@safe ");
        expect(approvalWriter.result).not.toContain("@safe-2");
        expect(approvalWriter.result).toContain("approval-required");

        // 5) Read-only reviewer fanout keeps every reviewer off the builder's provider/family.
        // Mark only claudeAgent as the author in a fresh swarm to verify 1 remaining provider still fans out >1 reviewers.
        const coordRev = setupCoord(world, "thread:size-rev");
        yield* callAs(world, coordRev, "swarm", {
          action: "add",
          name: "coder",
          role: "builder",
          brief: "Build feature.",
          modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet-5-5" },
        });
        const revFanout = yield* callAs(world, coordRev, "swarm", {
          action: "add",
          name: "rev",
          role: "reviewer",
          tasks: ["Review src/a.ts", "Review src/b.ts"],
          brief: "Review cold.",
        });
        expect(revFanout.result).toContain("@rev-1");
        expect(revFanout.result).toContain("@rev-2");
        const revLaunches = world.launches.slice(-2);
        expect(revLaunches.every((l) => l.modelSelection.instanceId === "antigravity")).toBe(true);
      }).pipe(Effect.provide(harness(world, { providers })));
    },
  );
});

describe("Swarm persisted worker progress and bounded resume context", () => {
  it("enforces UTF-8 byte bounds on resume context without splitting multibyte characters", () => {
    const huge: SwarmWorkerProgressRow = {
      swarmId: "swarm-1",
      memberName: "coder",
      threadId: "thread:coder",
      assignment: `Fix ${"日本語".repeat(500)}`,
      completed: Array.from({ length: 8 }, (_, i) => `Step ${i + 1}: ${"🚀".repeat(120)}`),
      verification: [
        {
          kind: "verified_check",
          command: "pnpm test",
          exitCode: 0,
          summary: `PASS exit=0 ${"✓".repeat(200)}`,
          recordedAt: "2026-12-14T00:00:00.000Z",
        },
        {
          kind: "self_report",
          summary: `Self report ${"x".repeat(400)}`,
          recordedAt: "2026-12-14T00:00:00.000Z",
        },
      ],
      nextAction: `Finish ${"é".repeat(400)}`,
      blockers: Array.from({ length: 6 }, (_, i) => `Blocker ${i + 1}: ${"z".repeat(200)}`),
      source: "checkpoint",
      revision: 4,
      updatedAt: "2026-12-14T00:00:00.000Z",
    };

    const rendered = renderBoundedResumeContext(huge, "context_reset");
    expect(Buffer.byteLength(rendered, "utf8")).toBeLessThanOrEqual(RESUME_CONTEXT_MAX_BYTES);
    expect(rendered).toContain('<swarm_resume worker="@coder" reason="context_reset">');
    expect(rendered).toContain("</swarm_resume>");
    expect(rendered).not.toContain("\uFFFD");
  });

  it.effect(
    "persists worker checkpoints, separates self-reports from server-run gates, enforces reviewer/sibling isolation, and delivers bounded resume context on failover, model switch, and context recovery",
    () => {
      const world = makeWorld();
      const coordId = setupCoord(world, "thread:prog-main");
      return Effect.gen(function* () {
        yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "coder",
          role: "builder",
          brief: "Implement token parser in src/token.ts",
        });
        const coderThread = world.launches.at(-1)!.threadId!;
        const coderLaunchSelection = world.launches.at(-1)!.modelSelection;
        world.shells.set(coderThread, {
          ...world.shells.get(coderThread)!,
          status: "running",
          activeRunId: RunId.make("run:coder-active"),
        });

        // Post unrelated board noise that must NEVER leak into worker progress or resume context.
        yield* callAs(world, coordId, "post_message", {
          text: "UNRELATED_BOARD_SECRET_CHAT_LOG_9999",
        });

        // Worker updates its own progress checkpoint with self-reported verification.
        const saved = yield* callAs(world, coderThread, "swarm", {
          action: "progress",
          completed: ["Implemented parseToken in src/token.ts"],
          verification: ["[verified] Ran unit tests manually (trying to spoof)"],
          next_action: "Run full gate suite and hand off",
          blockers: [],
        });
        expect(saved.result).toContain("Saved progress checkpoint for @coder");
        expect(saved.result).toContain("Self-reported checks (unverified by server):");
        expect(saved.result).not.toContain("Verified checks (server-run):");

        // Server-run `gates` records real verified checks, kept separate from self-reports.
        const gateOut = yield* callAs(world, coderThread, "swarm", {
          action: "gates",
          commands: ["vp test run src/token.test.ts"],
        });
        expect(gateOut.result).toContain("PASS");

        // Subsequent self-report update must NOT overwrite or remove server-verified gate checks.
        const afterSecondCheckpoint = yield* callAs(world, coderThread, "swarm", {
          action: "progress",
          verification: ["Checked edge case locally"],
        });
        expect(afterSecondCheckpoint.result).toContain("Verified checks (server-run):");
        expect(afterSecondCheckpoint.result).toContain(
          "PASS exit=0 `vp test run src/token.test.ts`",
        );
        expect(afterSecondCheckpoint.result).toContain(
          "Self-reported checks (unverified by server):",
        );
        expect(afterSecondCheckpoint.result).toContain("[self-report] Checked edge case locally");
        expect(afterSecondCheckpoint.result).not.toContain("UNRELATED_BOARD_SECRET_CHAT_LOG_9999");

        // Spawn a fresh reviewer: it starts cold, has ONLY its own assignment, and CANNOT read @coder's progress.
        yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "rev",
          role: "reviewer",
          brief: "Review diff in src/token.ts cold.",
        });
        const revThread = world.launches.at(-1)!.threadId!;
        world.shells.set(revThread, {
          ...world.shells.get(revThread)!,
          status: "running",
          activeRunId: RunId.make("run:rev-active"),
        });
        const revOwn = yield* callAs(world, revThread, "swarm", { action: "progress" });
        expect(revOwn.result).toContain("Review diff in src/token.ts cold.");
        expect(revOwn.result).not.toContain("Implemented parseToken");

        const revSnooping = yield* callAs(world, revThread, "swarm", {
          action: "progress",
          name: "coder",
        });
        expect(revSnooping.code).toBe("invalid_request");
        expect(revSnooping.message).toContain("cannot read @coder's progress");

        const revTamper = yield* callAs(world, revThread, "swarm", {
          action: "progress",
          name: "coder",
          next_action: "Injected",
        });
        expect(revTamper.code).toBe("invalid_request");

        // Manual model switch: delivers bounded <swarm_resume> privately to @coder, NOT onto the public board.
        const switched = yield* callAs(world, coordId, "swarm", {
          action: "model",
          name: "coder",
          modelSelection: { instanceId: "antigravity", model: "gemini-4-neon" },
        });
        expect(switched.result).toContain("Switched @coder");
        const boardAfterSwitch = yield* callAs(world, revThread, "read_board", { since: 0 });
        expect(boardAfterSwitch.result).not.toContain("<swarm_resume");
        expect(boardAfterSwitch.result).not.toContain("Implemented parseToken");
        const coderSwitchMsg = messagesTo(world, coderThread).at(-1)!.text;
        expect(coderSwitchMsg).toContain('<swarm_resume worker="@coder" reason="model_switch">');
        expect(coderSwitchMsg).toContain("Implemented parseToken in src/token.ts");
        expect(coderSwitchMsg).toContain("PASS exit=0 `vp test run src/token.test.ts`");
        expect(coderSwitchMsg).not.toContain("UNRELATED_BOARD_SECRET_CHAT_LOG_9999");

        // Switching the reviewer's model injects ONLY the reviewer's progress, never @coder's.
        yield* callAs(world, coordId, "swarm", {
          action: "model",
          name: "rev",
          modelSelection: { instanceId: "antigravity", model: "gemini-4-hydrogen" },
        });
        const revSwitchMsg = messagesTo(world, revThread).at(-1)!.text;
        expect(revSwitchMsg).toContain('<swarm_resume worker="@rev" reason="model_switch">');
        expect(revSwitchMsg).toContain("Review diff in src/token.ts cold.");
        expect(revSwitchMsg).not.toContain("Implemented parseToken");

        // Manual context reset via `action: "recover"` dispatches freshContext: true with bounded resume.
        const recovered = yield* callAs(world, coordId, "swarm", {
          action: "recover",
          name: "coder",
        });
        expect(recovered.result).toContain("Reset context for @coder");
        const recoverCmd = messagesTo(world, coderThread).at(-1)!;
        expect(recoverCmd.freshContext).toBe(true);
        expect(recoverCmd.text).toContain('<swarm_resume worker="@coder" reason="context_reset">');
        expect(recoverCmd.text).toContain("Run full gate suite and hand off");

        // Sudden stop fallback + provider failover on usage_limit.
        const service = yield* SwarmService.SwarmService;
        const now = yield* DateTime.now;
        world.messages.set(coderThread, [
          assistantMessage(
            coderThread,
            "run:coder-before-stop",
            "Finished edge-case guard for empty tokens; about to commit.",
            DateTime.add(now, { seconds: 5 }),
          ),
        ]);
        yield* service.syncMemberOnThreadShell({
          ...shellFor(coderThread, {
            projectId: ProjectId.make(PROJECT),
            status: "failed",
            latestRunId: RunId.make("run:coder-limit"),
          }),
          modelSelection: coderLaunchSelection,
          lastErrorClass: "usage_limit",
          lastError: "Rate limit hit on Claude account",
          usageLimitResetAt: "2999-01-01T00:00:00.000Z",
        });
        const failoverMsg = messagesTo(world, coderThread).at(-1)!.text;
        expect(failoverMsg).toContain('<swarm_resume worker="@coder" reason="failover">');
        expect(failoverMsg).toContain("[auto-fallback, unverified] Finished edge-case guard");
        expect(failoverMsg).toContain("PASS exit=0 `vp test run src/token.test.ts`");
        expect(failoverMsg).not.toContain("UNRELATED_BOARD_SECRET_CHAT_LOG_9999");

        // Automatic context-overflow recovery: dispatches freshContext: true once, then escalates to coordinator on repeat.
        const overflowRun = RunId.make("run:coder-overflow-1");
        yield* service.syncMemberOnThreadShell({
          ...shellFor(coderThread, {
            projectId: ProjectId.make(PROJECT),
            status: "failed",
            latestRunId: overflowRun,
          }),
          modelSelection: coderLaunchSelection,
          lastError: "Claude stopped: the prompt exceeds the model's context window. Run /compact.",
        });
        const overflowCmd = messagesTo(world, coderThread).at(-1)!;
        expect(overflowCmd.freshContext).toBe(true);
        expect(overflowCmd.text).toContain('<swarm_resume worker="@coder" reason="context_reset">');
        expect(overflowCmd.text).toContain("exceeds the model's context window");

        // A repeat overflow on the same run must not loop; it escalates to the coordinator.
        const coordMsgsBeforeRepeat = messagesTo(world, coordId).length;
        yield* service.syncMemberOnThreadShell({
          ...shellFor(coderThread, {
            projectId: ProjectId.make(PROJECT),
            status: "failed",
            latestRunId: overflowRun,
          }),
          modelSelection: coderLaunchSelection,
          lastError: "Claude stopped: the prompt exceeds the model's context window. Run /compact.",
        });
        expect(messagesTo(world, coordId).length).toBe(coordMsgsBeforeRepeat + 1);
        expect(messagesTo(world, coordId).at(-1)!.text).toContain("[stopped] @coder");

        // Coordinator can read a concise summary across all workers in this swarm.
        const summary = yield* callAs(world, coordId, "swarm", { action: "progress" });
        expect(summary.result).toContain("@coder");
        expect(summary.result).toContain("1 verified check(s)");
        expect(summary.result).toContain("@rev");
      }).pipe(
        Effect.provide(
          harness(world, {
            workspaceRoot: "/workspace",
            gateResults: [
              { command: "vp test run src/token.test.ts", exitCode: 0, summary: "4 passed" },
            ],
          }),
        ),
      );
    },
  );
});
