import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  presentThreadShell,
  type EnvironmentProject,
  type EnvironmentThreadShell,
  type ThreadStructure,
  type ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { EMPTY_PM_INDEX, type PmIndex } from "@t3tools/pm/client";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  countSwarmActiveMembers,
  deriveAgentLiveSummary,
  formatAgentElapsed,
  formatWorktreeFolderName,
  selectLiveProjectionKeys,
  toAgentGroups,
  type ProviderDriverRef,
} from "./agentsDashboard.logic";

const ENV_ID = EnvironmentId.make("env-local");
const PROJECT_ID = ProjectId.make("proj-1");
const NOW = DateTime.makeUnsafe("2026-04-01T12:00:00.000Z");

const PROJECTS: ReadonlyArray<EnvironmentProject> = [
  {
    environmentId: ENV_ID,
    id: PROJECT_ID,
    title: "Agent Space",
    workspaceRoot: "/repo/agent-space",
    defaultModelSelection: null,
    scripts: [],
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
  } as unknown as EnvironmentProject,
];

function makeShell(
  overrides: Omit<Partial<OrchestrationV2ThreadShell>, "id"> & {
    readonly id: string;
    readonly createdAtIso?: string;
  },
): EnvironmentThreadShell {
  const { id, createdAtIso, ...rest } = overrides;
  const threadId = ThreadId.make(id);
  const createdAt = createdAtIso ? DateTime.makeUnsafe(createdAtIso) : NOW;
  const source: OrchestrationV2ThreadShell = {
    id: threadId,
    projectId: PROJECT_ID,
    title: `Thread ${id}`,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
    },
    runtimeMode: "auto",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    activeProviderThreadId: null,
    latestRunId: RunId.make(`run-${id}`),
    activeRunId: null,
    status: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: createdAt,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    itemCount: 3,
    visibleItemCount: 3,
    createdAt,
    updatedAt: createdAt,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    createdBy: "user",
    creationSource: "web",
    ...rest,
  };
  return presentThreadShell(ENV_ID, source);
}

describe("toAgentGroups", () => {
  it("derives moods in priority order: needsInput, failed, waiting, working, done", () => {
    const coord = makeShell({
      id: "coord",
      title: "Coordinator",
      status: "running",
      itemCount: 10,
      createdAtIso: "2026-04-01T12:00:00.000Z",
    });
    const needsInputWorker = makeShell({
      id: "w-input",
      title: "Swarm: @input",
      status: "running",
      lastErrorClass: "provider_error",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        createdAt: NOW,
      },
      latestVisibleMessage: {
        id: MessageId.make("msg-1"),
        role: "assistant",
        text: "Should be overridden by pending request",
        updatedAt: NOW,
      },
    });
    const failedWorker = makeShell({
      id: "w-failed",
      title: "Swarm: @broken",
      status: "failed",
      lastError: "Rate limit hit\non retry",
    });
    const errorClassWorker = makeShell({
      id: "w-errclass",
      title: "Swarm: @errored",
      status: "completed",
      lastErrorClass: "usage_limit",
    });
    const queuedWorker = makeShell({
      id: "w-queued",
      title: "Swarm: @queued",
      status: "queued",
    });
    const blockedWaitWorker = makeShell({
      id: "w-wait",
      title: "Swarm: @blocked",
      status: "running",
      blockedOnThreadWait: true,
    });
    const parkedWorker = makeShell({
      id: "w-parked",
      title: "Swarm: @parked",
      status: "idle",
      pendingBackgroundTasks: [
        {
          id: "bg-1",
          kind: "subagent",
          label: "Waiting on subagent",
          holdsCompletion: true,
        } as unknown as NonNullable<OrchestrationV2ThreadShell["pendingBackgroundTasks"]>[number],
      ],
    });
    const startingWorker = makeShell({
      id: "w-starting",
      title: "Swarm: @starting",
      status: "starting",
    });
    const resumedWorker = makeShell({
      id: "w-resumed",
      title: "Swarm: @resumed",
      status: "running",
      lastErrorClass: "usage_limit",
    });
    const doneWorker = makeShell({
      id: "w-done",
      title: "Swarm: @finished",
      status: "completed",
      latestVisibleMessage: {
        id: MessageId.make("msg-done"),
        role: "assistant",
        text: "Implemented\n  all checks\n  cleanly",
        updatedAt: NOW,
      },
    });

    const coordKey = scopedThreadKey({ environmentId: ENV_ID, threadId: coord.id });
    const workerIds = [
      needsInputWorker,
      failedWorker,
      errorClassWorker,
      queuedWorker,
      blockedWaitWorker,
      parkedWorker,
      startingWorker,
      resumedWorker,
      doneWorker,
    ].map((shell) => shell.id);
    const pmIndex: PmIndex = {
      swarmWorkersByCoordinator: new Map([[coordKey, workerIds]]),
      swarmWorkerKeys: workerIds.map((threadId) =>
        scopedThreadKey({ environmentId: ENV_ID, threadId }),
      ),
    };

    const groups = toAgentGroups(
      [
        coord,
        needsInputWorker,
        failedWorker,
        errorClassWorker,
        queuedWorker,
        blockedWaitWorker,
        parkedWorker,
        startingWorker,
        resumedWorker,
        doneWorker,
      ],
      PROJECTS,
      pmIndex,
    );

    expect(groups).toHaveLength(1);
    const swarm = groups[0]!;
    expect(swarm.kind).toBe("swarm");
    if (swarm.kind !== "swarm") return;

    expect(swarm.coordinator.mood).toBe("working");
    expect(swarm.coordinator.activityTick).toBe(10);
    expect(swarm.coordinator.projectName).toBe("Agent Space");
    expect(swarm.workers.map((w) => [w.memberName, w.mood])).toEqual([
      ["input", "needsInput"],
      ["broken", "failed"],
      ["errored", "failed"],
      ["queued", "waiting"],
      ["blocked", "waiting"],
      ["parked", "waiting"],
      ["starting", "working"],
      ["resumed", "working"],
      ["finished", "done"],
    ]);
    expect(swarm.workers[0]!.doing).toBe("Needs approval to run a command");
    expect(swarm.workers[1]!.doing).toBe("Rate limit hit on retry");
    expect(swarm.workers[8]!.doing).toBe("Implemented all checks cleanly");
  });

  it("colors skins by provider driver rather than model name", () => {
    const claudeOnAgy = makeShell({
      id: "agy-claude",
      status: "running",
      providerInstanceId: ProviderInstanceId.make("agy-custom"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("agy-custom"),
        model: "claude-opus-4-6",
      },
    });
    const claudeNative = makeShell({
      id: "claude",
      status: "running",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
      },
    });
    const codex = makeShell({
      id: "codex",
      status: "running",
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
    });
    const other = makeShell({
      id: "pi",
      status: "running",
      providerInstanceId: ProviderInstanceId.make("pi"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("pi"),
        model: "pi-model",
      },
    });

    const providersByEnvironment = new Map<EnvironmentId, ReadonlyArray<ProviderDriverRef>>([
      [
        ENV_ID,
        [
          {
            instanceId: ProviderInstanceId.make("agy-custom"),
            driver: ProviderDriverKind.make("antigravity"),
          },
          {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            driver: ProviderDriverKind.make("claudeAgent"),
          },
          {
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
          },
          {
            instanceId: ProviderInstanceId.make("pi"),
            driver: ProviderDriverKind.make("pi"),
          },
        ],
      ],
    ]);

    const groups = toAgentGroups(
      [claudeOnAgy, claudeNative, codex, other],
      PROJECTS,
      EMPTY_PM_INDEX,
      {
        providersByEnvironment,
      },
    );
    const skinsByKey = new Map(
      groups.map((group) => [
        group.kind === "solo" ? group.agent.threadKey : group.coordinator.threadKey,
        group.kind === "solo" ? group.agent.skin : group.coordinator.skin,
      ]),
    );

    expect(
      skinsByKey.get(scopedThreadKey({ environmentId: ENV_ID, threadId: claudeOnAgy.id })),
    ).toBe("antigravity");
    expect(
      skinsByKey.get(scopedThreadKey({ environmentId: ENV_ID, threadId: claudeNative.id })),
    ).toBe("claude");
    expect(skinsByKey.get(scopedThreadKey({ environmentId: ENV_ID, threadId: codex.id }))).toBe(
      "codex",
    );
    expect(skinsByKey.get(scopedThreadKey({ environmentId: ENV_ID, threadId: other.id }))).toBe(
      "other",
    );
  });

  it("places swarms before solo agents, excludes archived/idle threads, and keeps active worker swarms", () => {
    const parkedCoord = makeShell({
      id: "coord-parked",
      title: "Parked coordinator",
      status: "completed",
      createdAtIso: "2026-04-01T10:00:00.000Z",
    });
    const activeWorker = makeShell({
      id: "worker-live",
      title: "Swarm: @dashboard",
      status: "running",
      worktreePath: "/tmp/worktrees/t3-dashboard",
      branch: null,
    });
    const doneWorker = makeShell({
      id: "worker-done",
      title: "Swarm: @tests",
      status: "completed",
    });
    const archivedWorker = makeShell({
      id: "worker-archived",
      title: "Swarm: @old",
      status: "running",
      archivedAt: NOW,
    });
    const inactiveCoord = makeShell({
      id: "coord-done",
      title: "Finished swarm",
      status: "completed",
    });
    const inactiveWorker = makeShell({
      id: "worker-inactive",
      title: "Swarm: @idle",
      status: "completed",
    });
    const soloActive = makeShell({
      id: "solo-live",
      title: "Solo refactor",
      status: "preparing",
      createdAtIso: "2026-04-01T12:00:00.000Z",
    });
    const soloArchived = makeShell({
      id: "solo-archived",
      title: "Archived live",
      status: "running",
      archivedAt: NOW,
    });
    const soloCompleted = makeShell({
      id: "solo-done",
      title: "Done thread",
      status: "completed",
    });

    const parkedCoordKey = scopedThreadKey({ environmentId: ENV_ID, threadId: parkedCoord.id });
    const inactiveCoordKey = scopedThreadKey({ environmentId: ENV_ID, threadId: inactiveCoord.id });
    const pmIndex: PmIndex = {
      swarmWorkersByCoordinator: new Map([
        [parkedCoordKey, [activeWorker.id, doneWorker.id, archivedWorker.id]],
        [inactiveCoordKey, [inactiveWorker.id]],
      ]),
      swarmWorkerKeys: [activeWorker, doneWorker, archivedWorker, inactiveWorker].map((shell) =>
        scopedThreadKey({ environmentId: ENV_ID, threadId: shell.id }),
      ),
    };

    const groups = toAgentGroups(
      [
        soloActive,
        soloArchived,
        soloCompleted,
        parkedCoord,
        activeWorker,
        doneWorker,
        archivedWorker,
        inactiveCoord,
        inactiveWorker,
      ],
      PROJECTS,
      pmIndex,
    );

    expect(groups.map((group) => group.kind)).toEqual(["swarm", "solo"]);
    const swarm = groups[0]!;
    if (swarm.kind === "swarm") {
      expect(swarm.coordinator.mood).toBe("waiting");
      expect(swarm.workers.map((worker) => [worker.memberName, worker.mood])).toEqual([
        ["dashboard", "working"],
        ["tests", "done"],
      ]);
      expect(formatWorktreeFolderName(swarm.workers[0]!.worktreePath)).toBe("t3-dashboard");
    }
    const solo = groups[1]!;
    if (solo.kind === "solo") {
      expect(solo.agent.title).toBe("Solo refactor");
      expect(solo.agent.mood).toBe("working");
    }
  });

  it("counts the coordinator alongside workers in the swarm header", () => {
    const coord = makeShell({
      id: "coord-working",
      title: "Release coordinator",
      status: "running",
    });
    const doneWorker1 = makeShell({
      id: "w-done-1",
      title: "Swarm: @alpha",
      status: "completed",
    });
    const doneWorker2 = makeShell({
      id: "w-done-2",
      title: "Swarm: @beta",
      status: "completed",
    });

    const coordKey = scopedThreadKey({ environmentId: ENV_ID, threadId: coord.id });
    const pmIndex: PmIndex = {
      swarmWorkersByCoordinator: new Map([[coordKey, [doneWorker1.id, doneWorker2.id]]]),
      swarmWorkerKeys: [doneWorker1, doneWorker2].map((shell) =>
        scopedThreadKey({ environmentId: ENV_ID, threadId: shell.id }),
      ),
    };

    const groups = toAgentGroups([coord, doneWorker1, doneWorker2], PROJECTS, pmIndex);
    expect(groups).toHaveLength(1);
    const swarm = groups[0]!;
    expect(swarm.kind).toBe("swarm");
    if (swarm.kind !== "swarm") return;

    expect(countSwarmActiveMembers(swarm)).toEqual({ active: 1, total: 3 });
  });

  it("caps live projections to newest active cards and excludes done or failed", () => {
    const activeShells = Array.from({ length: 14 }, (_, index) =>
      makeShell({
        id: `live-${String(index).padStart(2, "0")}`,
        status: "running",
        createdAtIso: `2026-04-01T12:${String(index).padStart(2, "0")}:00.000Z`,
      }),
    );
    const groups = toAgentGroups(activeShells, PROJECTS, EMPTY_PM_INDEX);
    const liveKeys = selectLiveProjectionKeys(groups, 12);

    expect(liveKeys.size).toBe(12);
    expect(
      liveKeys.has(scopedThreadKey({ environmentId: ENV_ID, threadId: ThreadId.make("live-13") })),
    ).toBe(true);
    expect(
      liveKeys.has(scopedThreadKey({ environmentId: ENV_ID, threadId: ThreadId.make("live-00") })),
    ).toBe(false);
  });
});

function makeStructure(input: {
  readonly runId?: string;
  readonly turnItems?: ReadonlyArray<ThreadStructureTurnItem>;
  readonly runtimeRequests?: ThreadStructure["runtimeRequests"];
  readonly providerTurns?: ThreadStructure["providerTurns"];
}): ThreadStructure {
  const runId = RunId.make(input.runId ?? "run-live");
  const providerThreadId = ProviderThreadId.make("pt-1");
  return {
    thread: {
      id: ThreadId.make("t-1"),
      projectId: PROJECT_ID,
      title: "Agent",
      providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-sonnet-4-6",
      },
      runtimeMode: "auto",
      interactionMode: "default",
      branch: "main",
      worktreePath: null,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: ThreadId.make("t-1"),
      },
      forkedFrom: null,
      activeProviderThreadId: providerThreadId,
      createdAt: NOW,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      deletedAt: null,
      createdBy: "user",
      creationSource: "web",
    },
    runs: [
      {
        id: runId,
        status: "running",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: null,
      },
    ],
    attempts: [],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make("claudeAgent"),
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
        contextUsage: null,
        updatedAt: NOW,
      },
    ],
    providerTurns: input.providerTurns ?? [],
    turnItems: input.turnItems ?? [],
    visibleTurnItems: (input.turnItems ?? []).map((item) => ({
      item,
      visibility: "visible" as const,
      sourceThreadId: ThreadId.make("t-1"),
    })),
    runtimeRequests: input.runtimeRequests ?? [],
    contextTransfers: [],
  } as unknown as ThreadStructure;
}

describe("deriveAgentLiveSummary", () => {
  it("formats command items in monospace, pending requests as alerts, and provider turn token stats", () => {
    const runId = RunId.make("run-live");
    const commandItem: ThreadStructureTurnItem = {
      id: TurnItemId.make("item-cmd"),
      runId,
      runAttemptId: null,
      providerThreadId: ProviderThreadId.make("pt-1"),
      providerTurnId: ProviderTurnId.make("turn-1"),
      ordinal: 1,
      type: "command_execution",
      status: "running",
      title: "Run command",
      input: '/bin/zsh -lc "vp run check:changed -- origin/pm"',
      startedAt: NOW,
      completedAt: null,
      updatedAt: NOW,
    } as unknown as ThreadStructureTurnItem;

    const structure = makeStructure({
      runId: "run-live",
      turnItems: [commandItem],
      providerTurns: [
        {
          id: ProviderTurnId.make("turn-1"),
          providerThreadId: ProviderThreadId.make("pt-1"),
          runAttemptId: null,
          status: "running",
          tokenUsage: {
            usedTokens: 45_200,
            maxTokens: 200_000,
            outputTokens: 3_400,
            updatedAt: "2026-04-01T12:04:00.000Z",
          },
        } as unknown as ThreadStructure["providerTurns"][number],
      ],
    });

    const runningSummary = deriveAgentLiveSummary({ mood: "working", doing: "Working" }, structure);
    expect(runningSummary.step).toMatchObject({
      kind: "command",
      text: "$ vp run check:changed -- origin/pm",
    });
    expect(runningSummary.stepCount).toBe(1);
    expect(runningSummary.tokens).toEqual({
      usedTokens: 45_200,
      maxTokens: 200_000,
      usedPercentage: 23,
      outputTokens: 3_400,
    });

    const pendingReqId = RuntimeRequestId.make("req-approval");
    const commandAlertSummary = deriveAgentLiveSummary(
      { mood: "needsInput", doing: "Needs approval to run a command" },
      makeStructure({
        runId: "run-live",
        turnItems: [
          commandItem,
          {
            id: TurnItemId.make("item-req"),
            runId,
            runAttemptId: null,
            providerThreadId: ProviderThreadId.make("pt-1"),
            providerTurnId: ProviderTurnId.make("turn-1"),
            ordinal: 2,
            type: "approval_request",
            status: "waiting",
            requestId: pendingReqId,
            requestKind: "command",
            prompt: '/bin/zsh -lc "rm -rf dist"',
            startedAt: NOW,
            completedAt: null,
            updatedAt: NOW,
          } as unknown as ThreadStructureTurnItem,
        ],
        runtimeRequests: [
          {
            id: pendingReqId,
            nodeId: NodeId.make("node-1"),
            providerTurnId: ProviderTurnId.make("turn-1"),
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: NOW,
            resolvedAt: null,
          },
        ],
      }),
    );
    expect(commandAlertSummary.step).toMatchObject({
      kind: "alert",
      text: "Needs approval to run a command",
      detail: "rm -rf dist",
      detailMono: true,
    });

    const fileReqId = RuntimeRequestId.make("req-file-edit");
    const fileAlertSummary = deriveAgentLiveSummary(
      { mood: "needsInput", doing: "Needs approval to edit files" },
      makeStructure({
        runId: "run-live",
        turnItems: [
          {
            id: TurnItemId.make("item-file-req"),
            runId,
            runAttemptId: null,
            providerThreadId: ProviderThreadId.make("pt-1"),
            providerTurnId: ProviderTurnId.make("turn-1"),
            ordinal: 1,
            type: "approval_request",
            status: "waiting",
            requestId: fileReqId,
            requestKind: "file-change",
            prompt: "/Users/hoai/AgenticWorkflow/src/math.ts",
            startedAt: NOW,
            completedAt: null,
            updatedAt: NOW,
          } as unknown as ThreadStructureTurnItem,
        ],
        runtimeRequests: [
          {
            id: fileReqId,
            nodeId: NodeId.make("node-2"),
            providerTurnId: ProviderTurnId.make("turn-1"),
            nativeRequestRef: null,
            kind: "file-change",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: NOW,
            resolvedAt: null,
          },
        ],
      }),
    );
    expect(fileAlertSummary.step).toMatchObject({
      kind: "alert",
      text: "Needs approval to edit files",
      detail: "src/math.ts",
    });
    expect(fileAlertSummary.step?.detailMono).toBeUndefined();

    const waitingCoordSummary = deriveAgentLiveSummary(
      {
        mood: "waiting",
        doing: "Waiting for swarm workers",
        waitingForWorkers: ["@dashboard", "@tests"],
      },
      null,
    );
    expect(waitingCoordSummary.step).toMatchObject({
      kind: "waiting",
      text: "Waiting for @dashboard, @tests",
    });

    expect(
      formatAgentElapsed("2026-04-01T12:00:00.000Z", Date.parse("2026-04-01T12:04:00.000Z")),
    ).toBe("4m");
    expect(
      formatAgentElapsed("2026-04-01T12:00:00.000Z", Date.parse("2026-04-01T12:00:20.000Z")),
    ).toBe("<1m");
  });
});
