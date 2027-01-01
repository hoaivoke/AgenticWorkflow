import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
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
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { EMPTY_PM_INDEX, type PmIndex } from "@t3tools/pm/client";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  advanceAgentLeavingToWalking,
  completeAgentEnter,
  completeAgentExit,
  COORDINATORS_ROOM_ID,
  countRoomActiveOccupants,
  createInitialOfficeRoomsState,
  deriveAgentLiveSummary,
  formatAgentElapsed,
  formatWorktreeFolderName,
  MAX_LIVE_AGENT_PROJECTIONS,
  MAX_TOTAL_ENTER_STAGGER_MS,
  MIN_ROOM_SEATS,
  reconcileOfficeRooms,
  selectLiveProjectionKeysFromRooms,
  SOLO_ROOM_ID,
  toAgentGroups,
  type ProviderDriverRef,
} from "./agentsDashboard.logic";

const ENV_ID = EnvironmentId.make("env-local");
const PROJECT_ID = ProjectId.make("proj-1");
const PAGE_OPEN_ISO = "2026-04-01T12:00:00.000Z";
const PAGE_OPEN_MS = Date.parse(PAGE_OPEN_ISO);
const NOW = DateTime.makeUnsafe(PAGE_OPEN_ISO);
const BEFORE_OPEN = DateTime.makeUnsafe("2026-04-01T11:58:00.000Z");
const AFTER_OPEN = DateTime.makeUnsafe("2026-04-01T12:01:00.000Z");
const OLD_FINISH = DateTime.makeUnsafe("2026-04-01T11:30:00.000Z");
const RESTART_USER_MSG = DateTime.makeUnsafe("2026-04-01T12:05:00.000Z");
const RECENT_FINISH = DateTime.makeUnsafe("2026-04-01T12:06:00.000Z");
const WAKEUP_MSG = DateTime.makeUnsafe("2026-04-01T12:07:00.000Z");
const NEXT_USER_MSG = DateTime.makeUnsafe("2026-04-01T12:10:00.000Z");

const PROJECTS: ReadonlyArray<EnvironmentProject> = [
  {
    environmentId: ENV_ID,
    id: PROJECT_ID,
    title: "Agent Space",
    workspaceRoot: "/repo/agent-space",
    defaultModelSelection: null,
    scripts: [],
    createdAt: BEFORE_OPEN,
    updatedAt: BEFORE_OPEN,
    archivedAt: null,
  } as unknown as EnvironmentProject,
];

function makeShell(
  overrides: Omit<Partial<OrchestrationV2ThreadShell>, "id"> & {
    readonly id: string;
    readonly startedAfterOpen?: boolean;
    readonly createdAtIso?: string;
  },
): EnvironmentThreadShell {
  const { id, startedAfterOpen = false, createdAtIso, ...rest } = overrides;
  const threadId = ThreadId.make(id);
  const stamp = createdAtIso
    ? DateTime.makeUnsafe(createdAtIso)
    : startedAfterOpen
      ? AFTER_OPEN
      : BEFORE_OPEN;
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
    activityRunStartedAt: stamp,
    status: "running",
    pendingRuntimeRequest: null,
    latestVisibleMessage: null,
    latestUserMessageAt: stamp,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    itemCount: 3,
    visibleItemCount: 3,
    createdAt: stamp,
    updatedAt: stamp,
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

function makeSwarmIndex(
  coord: EnvironmentThreadShell,
  workers: ReadonlyArray<EnvironmentThreadShell>,
): PmIndex {
  const coordKey = scopedThreadKey({ environmentId: ENV_ID, threadId: coord.id });
  const workerIds = workers.map((shell) => shell.id);
  return {
    swarmWorkersByCoordinator: new Map([[coordKey, workerIds]]),
    swarmWorkerKeys: workerIds.map((threadId) => threadKey({ environmentId: ENV_ID, threadId })),
  };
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
      createdAtIso: "2026-04-01T12:00:00.000Z",
    });
    const errorClassWorker = makeShell({
      id: "w-errclass",
      title: "Swarm: @errored",
      status: "completed",
      lastErrorClass: "usage_limit",
      createdAtIso: "2026-04-01T12:00:00.000Z",
    });
    const limitedWorker = makeShell({
      id: "w-limited",
      title: "Swarm: @limited",
      status: "failed",
      lastErrorClass: "usage_limit",
      createdAtIso: "2026-04-01T12:00:00.000Z",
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
      createdAtIso: "2026-04-01T12:00:00.000Z",
      latestVisibleMessage: {
        id: MessageId.make("msg-done"),
        role: "assistant",
        text: "Implemented\n  all checks\n  cleanly",
        updatedAt: NOW,
      },
    });

    const workers = [
      needsInputWorker,
      failedWorker,
      errorClassWorker,
      limitedWorker,
      queuedWorker,
      blockedWaitWorker,
      parkedWorker,
      startingWorker,
      resumedWorker,
      doneWorker,
    ];
    const groups = toAgentGroups([coord, ...workers], PROJECTS, makeSwarmIndex(coord, workers));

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
      ["errored", "done"],
      ["limited", "failed"],
      ["queued", "working"],
      ["blocked", "waiting"],
      ["parked", "waiting"],
      ["starting", "working"],
      ["resumed", "working"],
      ["finished", "done"],
    ]);
    expect(swarm.workers[0]!.doing).toBe("Needs approval to run a command");
    expect(swarm.workers[1]!.doing).toBe("Rate limit hit on retry");
    expect(swarm.workers[4]!.doing).toBe("Queued");
    expect(swarm.workers[9]!.doing).toBe("Implemented all checks cleanly");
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
      { providersByEnvironment },
    );
    const skinsByKey = new Map(
      groups.map((group) => {
        const card = group.kind === "swarm" ? group.coordinator : group.agent;
        return [card.threadKey, card.skin];
      }),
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
      createdAtIso: "2026-04-01T10:05:00.000Z",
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
    const leftWorker = makeShell({
      id: "worker-left",
      title: "Swarm: @left",
      status: "running",
      createdAtIso: "2026-04-01T11:00:00.000Z",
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
        // Its coordinator is archived, so the worker shows alone.
        [scopedThreadKey({ environmentId: ENV_ID, threadId: soloArchived.id }), [leftWorker.id]],
      ]),
      swarmWorkerKeys: [activeWorker, doneWorker, archivedWorker, inactiveWorker, leftWorker].map(
        (shell) => threadKey({ environmentId: ENV_ID, threadId: shell.id }),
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
        leftWorker,
      ],
      PROJECTS,
      pmIndex,
    );

    expect(groups.map((group) => group.kind)).toEqual(["swarm", "solo", "solo"]);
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
    expect(groups[2]).toMatchObject({ kind: "solo", agent: { memberName: "left" } });
  });

  it("counts the coordinator alongside workers in the room header and caps live projections at 16 newest active seats", () => {
    const coord = makeShell({
      id: "coord-working",
      title: "Release coordinator",
      status: "running",
    });
    const doneWorker1 = makeShell({ id: "w-done-1", title: "Swarm: @alpha", status: "completed" });
    const doneWorker2 = makeShell({ id: "w-done-2", title: "Swarm: @beta", status: "completed" });

    const swarmGroups = toAgentGroups(
      [coord, doneWorker1, doneWorker2],
      PROJECTS,
      makeSwarmIndex(coord, [doneWorker1, doneWorker2]),
    );
    const swarmRooms = reconcileOfficeRooms(
      createInitialOfficeRoomsState(PAGE_OPEN_MS),
      swarmGroups,
      { reducedMotion: false, soloTitle: "Solo agents" },
    );
    expect(countRoomActiveOccupants(swarmRooms.rooms[0]!)).toEqual({ active: 1, total: 3 });

    // Coordinator + 15 workers = 16 active agents all stay live; a 17th older solo agent falls outside the cap
    // and still displays its shell status text instead of a blank desk.
    const swarmCoord = makeShell({
      id: "coord-15",
      title: "Big swarm",
      status: "running",
      createdAtIso: "2026-04-01T12:20:00.000Z",
    });
    const fifteenWorkers = Array.from({ length: 15 }, (_, index) =>
      makeShell({
        id: `w15-${String(index).padStart(2, "0")}`,
        title: `Swarm: @w${index}`,
        status: "running",
        createdAtIso: `2026-04-01T12:${String(index + 1).padStart(2, "0")}:00.000Z`,
      }),
    );
    const oldestSolo = makeShell({
      id: "solo-overflow",
      title: "Overflow task",
      status: "starting",
      createdAtIso: "2026-04-01T11:50:00.000Z",
    });
    const bigGroups = toAgentGroups(
      [swarmCoord, ...fifteenWorkers, oldestSolo],
      PROJECTS,
      makeSwarmIndex(swarmCoord, fifteenWorkers),
    );
    const bigRooms = reconcileOfficeRooms(createInitialOfficeRoomsState(PAGE_OPEN_MS), bigGroups, {
      reducedMotion: false,
      soloTitle: "Solo agents",
    });
    const liveKeys = selectLiveProjectionKeysFromRooms(bigRooms.rooms);

    expect(MAX_LIVE_AGENT_PROJECTIONS).toBe(16);
    expect(liveKeys.size).toBe(16);
    expect(liveKeys.has(scopedThreadKey({ environmentId: ENV_ID, threadId: swarmCoord.id }))).toBe(
      true,
    );
    expect(liveKeys.has(scopedThreadKey({ environmentId: ENV_ID, threadId: oldestSolo.id }))).toBe(
      false,
    );

    const overflowSummary = deriveAgentLiveSummary(
      { mood: "working", doing: "Starting run" },
      undefined,
    );
    expect(overflowSummary.step).toMatchObject({ text: "Starting run" });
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
      visibleIndex: 0,
      turnId: null,
    })),
    runtimeRequests: input.runtimeRequests ?? [],
    proposedPlans: [],
    checkpoints: [],
    pendingBackgroundTasks: [],
  } as unknown as ThreadStructure;
}

describe("deriveAgentLiveSummary", () => {
  it("derives command step, pending request detail, waiting workers, token stats, and elapsed formatting", () => {
    const runId = RunId.make("run-live");
    const commandItem = {
      id: TurnItemId.make("item-cmd"),
      runId,
      runAttemptId: null,
      providerThreadId: ProviderThreadId.make("pt-1"),
      providerTurnId: ProviderTurnId.make("turn-1"),
      ordinal: 1,
      type: "command_execution",
      status: "running",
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

  it("marks stepCountPartial for missing opening prompt or an unloaded gap after the prompt, and clears it for a whole run", () => {
    const runId = RunId.make("run-long");
    const makeCmd = (ordinal: number) =>
      ({
        id: TurnItemId.make(`cmd-${ordinal}`),
        runId,
        runAttemptId: null,
        providerThreadId: ProviderThreadId.make("pt-1"),
        providerTurnId: ProviderTurnId.make("turn-1"),
        ordinal,
        type: "command_execution",
        status: "completed",
        input: `echo ${ordinal}`,
        startedAt: NOW,
        completedAt: NOW,
        updatedAt: NOW,
      }) as unknown as ThreadStructureTurnItem;
    const promptItem = {
      id: TurnItemId.make("prompt-1"),
      runId,
      runAttemptId: null,
      providerThreadId: null,
      providerTurnId: null,
      ordinal: 1,
      type: "user_message",
      status: "completed",
      text: "Run the benchmark",
      createdBy: "user",
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
    } as unknown as ThreadStructureTurnItem;

    // 1. Whole run loaded (even when earlier turns remain unloaded before the opening prompt).
    const wholeSummary = deriveAgentLiveSummary(
      { mood: "working", doing: "Working" },
      makeStructure({
        runId: "run-long",
        turnItems: [promptItem, makeCmd(2), makeCmd(3)],
      }),
      undefined,
      { hasMoreHistory: true, historyCursor: "before-prompt" },
    );
    expect(wholeSummary.stepCount).toBe(2);
    expect(wholeSummary.stepCountPartial).toBe(false);

    // 2. Opening prompt is outside the bounded window (only latest commands loaded).
    const missingPromptSummary = deriveAgentLiveSummary(
      { mood: "working", doing: "Working" },
      makeStructure({
        runId: "run-long",
        turnItems: [makeCmd(197), makeCmd(198), makeCmd(199)],
      }),
      undefined,
      { hasMoreHistory: true, historyCursor: "before-197" },
    );
    expect(missingPromptSummary.stepCount).toBe(3);
    expect(missingPromptSummary.stepCountPartial).toBe(true);

    // 3. Opening prompt is loaded, but there is a history gap after it inside the run.
    const gapAfterPromptSummary = deriveAgentLiveSummary(
      { mood: "working", doing: "Working" },
      makeStructure({
        runId: "run-long",
        turnItems: [promptItem, makeCmd(197), makeCmd(198)],
      }),
      undefined,
      {
        hasMoreHistory: false,
        historyCursor: null,
        gaps: [
          {
            seamItemId: "cmd-197",
            ordinal: 197,
            afterOrdinal: 1,
            cursor: "gap-cursor-1",
            runId,
          },
        ],
      },
    );
    expect(gapAfterPromptSummary.stepCount).toBe(2);
    expect(gapAfterPromptSummary.stepCountPartial).toBe(true);
  });
});

describe("office room seats and presence transitions", () => {
  it("seats already-running agents immediately, walks in later arrivals, preserves seats, and reuses freed seats", () => {
    const coord = makeShell({ id: "coord", title: "Release", status: "running" });
    const w1 = makeShell({ id: "w1", title: "Swarm: @alpha", status: "running" });
    const w2 = makeShell({ id: "w2", title: "Swarm: @beta", status: "running" });
    const wDoneOnLoad = makeShell({ id: "w-old", title: "Swarm: @done", status: "completed" });
    const wFailed = makeShell({ id: "w-fail", title: "Swarm: @broken", status: "failed" });

    let state = createInitialOfficeRoomsState(PAGE_OPEN_MS);
    state = reconcileOfficeRooms(
      state,
      toAgentGroups(
        [coord, w1, w2, wDoneOnLoad, wFailed],
        PROJECTS,
        makeSwarmIndex(coord, [w1, w2, wDoneOnLoad, wFailed]),
      ),
      { reducedMotion: false, soloTitle: "Solo agents" },
    );

    expect(state.rooms).toHaveLength(1);
    const room0 = state.rooms[0]!;
    expect(room0.title).toBe("Agent Space");
    expect(room0.chatTitle).toBe("Release");
    expect(room0.coordinator?.presence).toBe("seated");
    expect(room0.seats.length).toBeGreaterThanOrEqual(MIN_ROOM_SEATS);
    expect(room0.seats.slice(0, 4).map((seat) => seat?.card.memberName ?? null)).toEqual([
      "alpha",
      "beta",
      "broken",
      null,
    ]);
    expect(room0.seats[0]?.presence).toBe("seated");
    expect(room0.seats[2]?.card.mood).toBe("failed");
    expect(room0.finished.map((card) => card.memberName)).toEqual(["done"]);
    expect(countRoomActiveOccupants(room0)).toEqual({ active: 3, total: 5 });

    // w1 finishes -> enters leaving(finishing), then walking, then exits -> frees seat 0 and moves to Finished.
    // w2 and wFailed must not move seats.
    const w1Done = makeShell({ id: "w1", title: "Swarm: @alpha", status: "completed" });
    state = reconcileOfficeRooms(
      state,
      toAgentGroups(
        [coord, w1Done, w2, wDoneOnLoad, wFailed],
        PROJECTS,
        makeSwarmIndex(coord, [w1Done, w2, wDoneOnLoad, wFailed]),
      ),
      { reducedMotion: false, soloTitle: "Solo agents" },
    );
    const w1Key = scopedThreadKey({ environmentId: ENV_ID, threadId: w1.id });
    expect(state.rooms[0]!.seats[0]).toMatchObject({
      presence: "leaving",
      leavingStage: "finishing",
      seatIndex: 0,
    });
    expect(state.rooms[0]!.seats[1]?.card.memberName).toBe("beta");
    expect(state.rooms[0]!.seats[2]?.card.memberName).toBe("broken");

    state = advanceAgentLeavingToWalking(state, room0.roomId, w1Key);
    expect(state.rooms[0]!.seats[0]?.leavingStage).toBe("walking");

    state = completeAgentExit(state, room0.roomId, w1Key);
    expect(state.rooms[0]!.seats[0]).toBeNull();
    expect(state.rooms[0]!.seats[1]?.card.memberName).toBe("beta");
    expect(state.rooms[0]!.seats[2]?.card.memberName).toBe("broken");
    expect(state.rooms[0]!.finished.map((card) => card.memberName)).toEqual(["done", "alpha"]);

    // New workers arrive after page open -> take first free seat (0), then next free seat (3), with stagger.
    const w3 = makeShell({
      id: "w3",
      title: "Swarm: @gamma",
      status: "running",
      startedAfterOpen: true,
    });
    const w4 = makeShell({
      id: "w4",
      title: "Swarm: @delta",
      status: "running",
      startedAfterOpen: true,
    });
    state = reconcileOfficeRooms(
      state,
      toAgentGroups(
        [coord, w1Done, w2, wDoneOnLoad, wFailed, w3, w4],
        PROJECTS,
        makeSwarmIndex(coord, [w1Done, w2, wDoneOnLoad, wFailed, w3, w4]),
      ),
      { reducedMotion: false, soloTitle: "Solo agents" },
    );
    expect(state.rooms[0]!.seats[0]).toMatchObject({
      presence: "entering",
      seatIndex: 0,
      staggerIndex: 0,
    });
    expect(state.rooms[0]!.seats[0]?.card.memberName).toBe("gamma");
    expect(state.rooms[0]!.seats[3]).toMatchObject({
      presence: "entering",
      seatIndex: 3,
      staggerIndex: 1,
    });
    expect(state.rooms[0]!.seats[3]?.card.memberName).toBe("delta");

    const w3Key = scopedThreadKey({ environmentId: ENV_ID, threadId: w3.id });
    state = completeAgentEnter(state, room0.roomId, w3Key);
    expect(state.rooms[0]!.seats[0]?.presence).toBe("seated");
  });

  it("turns a leaving agent back to its seat when new work arrives during finishing or walking", () => {
    const soloA = makeShell({ id: "solo-a", title: "Task A", status: "running" });
    const soloB = makeShell({ id: "solo-b", title: "Task B", status: "running" });
    let state = reconcileOfficeRooms(
      createInitialOfficeRoomsState(PAGE_OPEN_MS),
      toAgentGroups([soloA, soloB], PROJECTS, EMPTY_PM_INDEX),
      { reducedMotion: false, soloTitle: "Solo agents" },
    );

    const soloAKey = scopedThreadKey({ environmentId: ENV_ID, threadId: soloA.id });
    const soloBKey = scopedThreadKey({ environmentId: ENV_ID, threadId: soloB.id });

    state = reconcileOfficeRooms(state, [], { reducedMotion: false, soloTitle: "Solo agents" });
    expect(state.rooms[0]?.vanishing).toBe(true);
    state = advanceAgentLeavingToWalking(state, SOLO_ROOM_ID, soloBKey);
    expect(state.rooms[0]!.seats[0]?.leavingStage).toBe("finishing");
    expect(state.rooms[0]!.seats[1]?.leavingStage).toBe("walking");

    const soloAResumed = makeShell({
      id: "solo-a",
      title: "Task A",
      status: "running",
      startedAfterOpen: true,
    });
    const soloBResumed = makeShell({
      id: "solo-b",
      title: "Task B",
      status: "running",
      startedAfterOpen: true,
    });
    state = reconcileOfficeRooms(
      state,
      toAgentGroups([soloAResumed, soloBResumed], PROJECTS, EMPTY_PM_INDEX),
      { reducedMotion: false, soloTitle: "Solo agents" },
    );

    const soloRoom = state.rooms[0]!;
    expect(soloRoom.vanishing).toBe(false);
    expect(soloRoom.seats[0]).toMatchObject({ seatIndex: 0, presence: "seated" });
    expect(soloRoom.seats[0]?.card.threadKey).toBe(soloAKey);
    expect(soloRoom.seats[1]).toMatchObject({ seatIndex: 1, presence: "entering" });
    expect(soloRoom.seats[1]?.card.threadKey).toBe(soloBKey);
  });

  it("retains a vanished swarm in place until coordinator and workers finish leaving, and drops immediately under reduced motion", () => {
    const coordA = makeShell({
      id: "coord-a",
      title: "Swarm A",
      status: "running",
      createdAtIso: "2026-04-01T11:55:00.000Z",
    });
    const workerA = makeShell({ id: "worker-a", title: "Swarm: @a", status: "running" });
    const coordB = makeShell({
      id: "coord-b",
      title: "Swarm B",
      status: "running",
      createdAtIso: "2026-04-01T11:50:00.000Z",
    });
    const workerB = makeShell({ id: "worker-b", title: "Swarm: @b", status: "running" });
    const coordAKey = scopedThreadKey({ environmentId: ENV_ID, threadId: coordA.id });
    const workerAKey = scopedThreadKey({ environmentId: ENV_ID, threadId: workerA.id });
    const coordBKey = scopedThreadKey({ environmentId: ENV_ID, threadId: coordB.id });

    const pmIndex: PmIndex = {
      swarmWorkersByCoordinator: new Map([
        [coordAKey, [workerA.id]],
        [coordBKey, [workerB.id]],
      ]),
      swarmWorkerKeys: [workerA, workerB].map((shell) =>
        threadKey({ environmentId: ENV_ID, threadId: shell.id }),
      ),
    };

    const initial = reconcileOfficeRooms(
      createInitialOfficeRoomsState(PAGE_OPEN_MS),
      toAgentGroups([coordA, workerA, coordB, workerB], PROJECTS, pmIndex),
      { reducedMotion: false, soloTitle: "Solo agents" },
    );
    expect(initial.rooms.map((room) => room.roomId)).toEqual([coordAKey, coordBKey]);

    // Swarm A vanishes while Swarm B stays active -> Swarm A stays at index 0 (no jump to bottom).
    const onlyB = toAgentGroups([coordB, workerB], PROJECTS, pmIndex);
    let vanishing = reconcileOfficeRooms(initial, onlyB, {
      reducedMotion: false,
      soloTitle: "Solo agents",
    });
    expect(vanishing.rooms.map((room) => room.roomId)).toEqual([coordAKey, coordBKey]);
    expect(vanishing.rooms[0]!.vanishing).toBe(true);
    expect(vanishing.rooms[0]!.coordinator?.presence).toBe("leaving");
    expect(vanishing.rooms[0]!.seats[0]?.presence).toBe("leaving");

    // Live projection subscription excludes leaving occupants in Swarm A.
    const liveKeys = selectLiveProjectionKeysFromRooms(vanishing.rooms);
    expect(liveKeys.has(coordAKey)).toBe(false);
    expect(liveKeys.has(workerAKey)).toBe(false);
    expect(liveKeys.has(coordBKey)).toBe(true);

    vanishing = completeAgentExit(vanishing, coordAKey, workerAKey);
    expect(vanishing.rooms).toHaveLength(2);
    vanishing = completeAgentExit(vanishing, coordAKey, coordAKey);
    expect(vanishing.rooms.map((room) => room.roomId)).toEqual([coordBKey]);

    const reduced = reconcileOfficeRooms(initial, onlyB, {
      reducedMotion: true,
      soloTitle: "Solo agents",
    });
    expect(reduced.rooms.map((room) => room.roomId)).toEqual([coordBKey]);
  });

  it("keeps a failed solo agent or vanished swarm member seated with its error instead of walking out as done", () => {
    const soloRunning = makeShell({ id: "solo-fail", title: "Build check", status: "running" });
    const coordRunning = makeShell({ id: "coord-fail", title: "Swarm fail", status: "running" });
    const workerRunning = makeShell({ id: "w-ok", title: "Swarm: @ok", status: "running" });
    const pmIndex = makeSwarmIndex(coordRunning, [workerRunning]);

    const initial = reconcileOfficeRooms(
      createInitialOfficeRoomsState(PAGE_OPEN_MS),
      toAgentGroups([soloRunning, coordRunning, workerRunning], PROJECTS, pmIndex),
      {
        reducedMotion: false,
        soloTitle: "Solo agents",
        shells: [soloRunning, coordRunning, workerRunning],
      },
    );

    const soloFailed = makeShell({
      id: "solo-fail",
      title: "Build check",
      status: "failed",
      lastError: "Exit code 1",
    });
    const coordFailed = makeShell({
      id: "coord-fail",
      title: "Swarm fail",
      status: "failed",
      lastError: "Provider timeout",
    });
    const workerDone = makeShell({
      id: "w-ok",
      title: "Swarm: @ok",
      status: "completed",
    });
    const nextShells = [soloFailed, coordFailed, workerDone];
    const nextGroups = toAgentGroups(nextShells, PROJECTS, pmIndex);
    expect(nextGroups).toHaveLength(0);

    // Normal motion: failed solo & failed coordinator stay seated with red screen and error text;
    // finished worker still leaves, and the vanished room stays alive after the worker exits.
    let afterFail = reconcileOfficeRooms(initial, nextGroups, {
      reducedMotion: false,
      soloTitle: "Solo agents",
      shells: nextShells,
    });
    expect(afterFail.rooms).toHaveLength(2);
    const failedSwarm = afterFail.rooms[0]!;
    const failedSolo = afterFail.rooms[1]!;

    expect(failedSwarm.coordinator).toMatchObject({
      presence: "seated",
      card: { mood: "failed", doing: "Provider timeout" },
    });
    expect(failedSwarm.seats[0]).toMatchObject({
      presence: "leaving",
      leavingStage: "finishing",
    });
    expect(failedSolo.seats[0]).toMatchObject({
      presence: "seated",
      card: { mood: "failed", doing: "Exit code 1" },
    });

    const workerKey = scopedThreadKey({ environmentId: ENV_ID, threadId: workerDone.id });
    afterFail = completeAgentExit(afterFail, failedSwarm.roomId, workerKey);
    expect(afterFail.rooms).toHaveLength(2);
    expect(afterFail.rooms[0]!.coordinator?.card.mood).toBe("failed");

    // Even under reduced motion, failed agents stay seated while finished workers clear immediately.
    const reducedFail = reconcileOfficeRooms(initial, nextGroups, {
      reducedMotion: true,
      soloTitle: "Solo agents",
      shells: nextShells,
    });
    expect(reducedFail.rooms).toHaveLength(2);
    expect(reducedFail.rooms[0]!.coordinator?.card.mood).toBe("failed");
    expect(reducedFail.rooms[0]!.seats.every((seat) => seat === null)).toBe(true);
    expect(reducedFail.rooms[1]!.seats[0]?.card.mood).toBe("failed");
  });

  it("excludes workers completed or failed before the coordinator's latest user message, then seats the coordinator with the others", () => {
    const coord = makeShell({
      id: "coord-r",
      title: "Second round",
      status: "running",
      latestUserAuthoredMessageAt: RESTART_USER_MSG,
      // A later agent wakeup bumps latestUserMessageAt but must not move the cutoff.
      latestUserMessageAt: WAKEUP_MSG,
    });
    const oldDone = makeShell({
      id: "w-old-done",
      title: "Swarm: @old-done",
      status: "completed",
      latestRunCompletedAt: OLD_FINISH,
      updatedAt: OLD_FINISH,
    });
    const oldFailed = makeShell({
      id: "w-old-fail",
      title: "Swarm: @old-fail",
      status: "failed",
      latestRunCompletedAt: OLD_FINISH,
      updatedAt: OLD_FINISH,
    });
    const recentDone = makeShell({
      id: "w-recent-done",
      title: "Swarm: @recent-done",
      status: "completed",
      latestRunCompletedAt: RECENT_FINISH,
      updatedAt: RECENT_FINISH,
    });
    const running = makeShell({
      id: "w-live",
      title: "Swarm: @live",
      status: "running",
      startedAfterOpen: true,
    });

    const pmIndex = makeSwarmIndex(coord, [oldDone, oldFailed, recentDone, running]);
    const groups = toAgentGroups(
      [coord, oldDone, oldFailed, recentDone, running],
      PROJECTS,
      pmIndex,
    );

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ kind: "swarm" });
    const swarmGroup = groups[0] as Extract<(typeof groups)[number], { kind: "swarm" }>;
    expect(swarmGroup.workers.map((worker) => worker.memberName)).toEqual(["recent-done", "live"]);

    let state = reconcileOfficeRooms(createInitialOfficeRoomsState(PAGE_OPEN_MS), groups, {
      reducedMotion: false,
      soloTitle: "Solo agents",
    });
    expect(state.rooms).toHaveLength(1);
    expect(state.rooms[0]!.title).toBe("Agent Space");
    expect(state.rooms[0]!.chatTitle).toBe("Second round");
    expect(
      state.rooms[0]!.seats.filter((seat) => seat !== null).map((seat) => seat.card.memberName),
    ).toEqual(["live"]);
    expect(state.rooms[0]!.finished.map((card) => card.memberName)).toEqual(["recent-done"]);

    const coordNext = makeShell({
      id: "coord-r",
      title: "Second round",
      status: "running",
      latestUserAuthoredMessageAt: NEXT_USER_MSG,
      latestUserMessageAt: NEXT_USER_MSG,
    });
    const runningNowOld = makeShell({
      id: "w-live",
      title: "Swarm: @live",
      status: "completed",
      latestRunCompletedAt: RECENT_FINISH,
      updatedAt: RECENT_FINISH,
    });
    const nextGroups = toAgentGroups(
      [coordNext, oldDone, oldFailed, recentDone, runningNowOld],
      PROJECTS,
      pmIndex,
    );
    expect(nextGroups).toHaveLength(1);
    expect(nextGroups[0]).toMatchObject({ kind: "coordinator" });

    state = reconcileOfficeRooms(state, nextGroups, {
      reducedMotion: false,
      soloTitle: "Solo agents",
    });
    expect(state.rooms.map((room) => room.roomId)).toEqual([COORDINATORS_ROOM_ID]);
    expect(state.rooms[0]!.seats.map((seat) => seat?.card.title)).toEqual(["Second round"]);
    expect(state.rooms[0]!.finished).toEqual([]);
  });

  it("seats coordinators without workers together, apart from solo agents, until one gets a worker", () => {
    const first = makeShell({ id: "coord-1", title: "First" });
    const second = makeShell({ id: "coord-2", title: "Second" });
    const solo = makeShell({ id: "solo-1", title: "Solo" });
    const worker = makeShell({ id: "w-new", title: "Swarm: @new", startedAfterOpen: true });
    const keyOf = (shell: EnvironmentThreadShell) =>
      scopedThreadKey({ environmentId: ENV_ID, threadId: shell.id });
    const layout = (state: ReturnType<typeof createInitialOfficeRoomsState>) =>
      state.rooms.map((room) => ({
        roomId: room.roomId,
        coordinator: room.coordinator?.card.title,
        seats: room.seats.map((seat) => (seat === null ? null : `${seat.role}:${seat.card.title}`)),
      }));
    const options = { reducedMotion: false, soloTitle: "Solo agents" };

    let state = reconcileOfficeRooms(
      createInitialOfficeRoomsState(PAGE_OPEN_MS),
      toAgentGroups([first, second, solo], PROJECTS, {
        swarmWorkersByCoordinator: new Map([
          [keyOf(first), []],
          [keyOf(second), []],
        ]),
        swarmWorkerKeys: [],
      }),
      options,
    );
    const soloRoom = {
      roomId: SOLO_ROOM_ID,
      coordinator: undefined,
      seats: ["solo:Solo", null, null, null],
    };
    expect(layout(state)).toEqual([
      {
        roomId: COORDINATORS_ROOM_ID,
        coordinator: undefined,
        seats: ["coordinator:First", "coordinator:Second"],
      },
      soloRoom,
    ]);

    state = reconcileOfficeRooms(
      state,
      toAgentGroups([first, second, solo, worker], PROJECTS, {
        swarmWorkersByCoordinator: new Map([
          [keyOf(first), [worker.id]],
          [keyOf(second), []],
        ]),
        swarmWorkerKeys: [threadKey({ environmentId: ENV_ID, threadId: worker.id })],
      }),
      options,
    );
    expect(layout(state)).toEqual([
      {
        roomId: keyOf(first),
        coordinator: "First",
        seats: ["worker:Swarm: @new", null, null, null],
      },
      {
        roomId: COORDINATORS_ROOM_ID,
        coordinator: undefined,
        seats: ["coordinator:Second"],
      },
      soloRoom,
    ]);
  });

  it("finishes a mid-entrance walk before starting the green check, and drops the solo room when late swarm index claims its agents", () => {
    // 1. Late swarm index arrives after threads first loaded as solo agents -> no solo room remains.
    const coord = makeShell({ id: "coord-late", title: "Late index swarm", status: "running" });
    const worker = makeShell({ id: "worker-late", title: "Swarm: @late", status: "running" });
    const pmIndex = makeSwarmIndex(coord, [worker]);

    let state = reconcileOfficeRooms(
      createInitialOfficeRoomsState(PAGE_OPEN_MS),
      toAgentGroups([coord, worker], PROJECTS, EMPTY_PM_INDEX),
      { reducedMotion: false, soloTitle: "Solo agents", shells: [coord, worker] },
    );
    expect(state.rooms.map((room) => room.roomId)).toEqual([SOLO_ROOM_ID]);

    const coordKey = scopedThreadKey({ environmentId: ENV_ID, threadId: coord.id });
    state = reconcileOfficeRooms(state, toAgentGroups([coord, worker], PROJECTS, pmIndex), {
      reducedMotion: false,
      soloTitle: "Solo agents",
      shells: [coord, worker],
    });
    expect(state.rooms.map((room) => room.roomId)).toEqual([coordKey]);
    expect(state.rooms[0]!.coordinator?.presence).toBe("seated");
    expect(state.rooms[0]!.seats[0]?.presence).toBe("seated");

    // 2. A fast worker finishes while still walking in -> stays entering until arrival, then enters leaving/finishing.
    const fastWorker = makeShell({
      id: "w-fast",
      title: "Swarm: @fast",
      status: "running",
      startedAfterOpen: true,
    });
    const pmWithFast = makeSwarmIndex(coord, [worker, fastWorker]);
    state = reconcileOfficeRooms(
      state,
      toAgentGroups([coord, worker, fastWorker], PROJECTS, pmWithFast),
      { reducedMotion: false, soloTitle: "Solo agents", shells: [coord, worker, fastWorker] },
    );
    expect(state.rooms[0]!.seats[1]).toMatchObject({ presence: "entering", seatIndex: 1 });

    const fastDone = makeShell({
      id: "w-fast",
      title: "Swarm: @fast",
      status: "completed",
      startedAfterOpen: true,
    });
    state = reconcileOfficeRooms(
      state,
      toAgentGroups([coord, worker, fastDone], PROJECTS, pmWithFast),
      { reducedMotion: false, soloTitle: "Solo agents", shells: [coord, worker, fastDone] },
    );
    // Must not teleport straight to finishing while still walking in.
    expect(state.rooms[0]!.seats[1]).toMatchObject({
      presence: "entering",
      card: { mood: "done" },
    });

    const fastKey = scopedThreadKey({ environmentId: ENV_ID, threadId: fastWorker.id });
    state = completeAgentEnter(state, coordKey, fastKey);
    expect(state.rooms[0]!.seats[1]).toMatchObject({
      presence: "leaving",
      leavingStage: "finishing",
      card: { mood: "done" },
    });
  });

  it("shrinks seats to max(4, occupied) only when nobody is walking, switches compact density with hysteresis, and caps batch stagger at 2s", () => {
    const coord = makeShell({ id: "coord-crowd", title: "Crowded", status: "running" });
    const fifteen = Array.from({ length: 15 }, (_, index) =>
      makeShell({
        id: `crowd-${String(index).padStart(2, "0")}`,
        title: `Swarm: @w${index}`,
        status: "running",
        startedAfterOpen: true,
      }),
    );
    const pmIndex = makeSwarmIndex(coord, fifteen);
    const coordKey = scopedThreadKey({ environmentId: ENV_ID, threadId: coord.id });

    // 15 workers arriving at once: compact mode turns on immediately and total stagger is capped at 2s.
    let state = reconcileOfficeRooms(
      createInitialOfficeRoomsState(PAGE_OPEN_MS),
      toAgentGroups([coord, ...fifteen], PROJECTS, pmIndex),
      { reducedMotion: false, soloTitle: "Solo agents", shells: [coord, ...fifteen] },
    );
    expect(state.rooms[0]!.compact).toBe(true);
    expect(state.rooms[0]!.seats).toHaveLength(15);
    const delays = state.rooms[0]!.seats.map((seat) => seat!.enterDelayMs);
    expect(delays[0]).toBe(0);
    expect(delays[14]).toBe(MAX_TOTAL_ENTER_STAGGER_MS);
    for (let index = 1; index < delays.length; index += 1) {
      expect(delays[index]!).toBeGreaterThan(delays[index - 1]!);
    }

    // Seat all 15 workers.
    for (const worker of fifteen) {
      state = completeAgentEnter(
        state,
        coordKey,
        scopedThreadKey({ environmentId: ENV_ID, threadId: worker.id }),
      );
    }
    expect(state.rooms[0]!.seats.every((seat) => seat?.presence === "seated")).toBe(true);

    // First 14 workers finish (leaving seat 14 as the only active worker): start walking them out.
    const nextShells = [
      coord,
      ...fifteen.slice(0, 14).map((worker) =>
        makeShell({
          id: worker.id,
          title: worker.title,
          status: "completed",
          startedAfterOpen: true,
        }),
      ),
      fifteen[14]!,
    ];
    state = reconcileOfficeRooms(state, toAgentGroups(nextShells, PROJECTS, pmIndex), {
      reducedMotion: false,
      soloTitle: "Solo agents",
      shells: nextShells,
    });
    for (const worker of fifteen.slice(0, 14)) {
      state = advanceAgentLeavingToWalking(
        state,
        coordKey,
        scopedThreadKey({ environmentId: ENV_ID, threadId: worker.id }),
      );
    }

    // Complete exits for 0..12 while worker 13 is STILL walking -> seats must not shrink mid-walk.
    for (const worker of fifteen.slice(0, 13)) {
      state = completeAgentExit(
        state,
        coordKey,
        scopedThreadKey({ environmentId: ENV_ID, threadId: worker.id }),
      );
    }
    expect(state.rooms[0]!.seats).toHaveLength(15);
    expect(state.rooms[0]!.seats[14]?.card.memberName).toBe("w14");
    expect(state.rooms[0]!.compact).toBe(true);

    // Worker 13 finishes walking out -> nobody walking -> grid closes up to max(4, 1) = 4 tables,
    // w14 relocates into seat 0, and compact mode relaxes back to spacious.
    state = completeAgentExit(
      state,
      coordKey,
      scopedThreadKey({ environmentId: ENV_ID, threadId: fifteen[13]!.id }),
    );
    expect(state.rooms[0]!.seats).toHaveLength(MIN_ROOM_SEATS);
    expect(state.rooms[0]!.seats[0]).toMatchObject({
      seatIndex: 0,
      presence: "seated",
      card: { memberName: "w14" },
    });
    expect(state.rooms[0]!.seats.slice(1)).toEqual([null, null, null]);
    expect(state.rooms[0]!.compact).toBe(false);
  });
});
