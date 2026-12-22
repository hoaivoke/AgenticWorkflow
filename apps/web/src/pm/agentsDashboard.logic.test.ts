import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  presentThreadShell,
  type EnvironmentProject,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { EMPTY_PM_INDEX, type PmIndex } from "@t3tools/pm/client";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  advanceAgentLeavingToWalking,
  completeAgentEnter,
  completeAgentExit,
  countRoomActiveOccupants,
  createInitialOfficeRoomsState,
  MIN_ROOM_SEATS,
  reconcileOfficeRooms,
  selectLiveProjectionKeysFromRooms,
  SOLO_ROOM_ID,
  toAgentGroups,
} from "./agentsDashboard.logic";

const ENV_ID = EnvironmentId.make("env-local");
const PROJECT_ID = ProjectId.make("proj-1");
const PAGE_OPEN_ISO = "2026-04-01T12:00:00.000Z";
const PAGE_OPEN_MS = Date.parse(PAGE_OPEN_ISO);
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
  },
): EnvironmentThreadShell {
  const { id, startedAfterOpen = false, ...rest } = overrides;
  const threadId = ThreadId.make(id);
  const stamp = startedAfterOpen ? AFTER_OPEN : BEFORE_OPEN;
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
    swarmWorkerKeys: workerIds.map((threadId) =>
      scopedThreadKey({ environmentId: ENV_ID, threadId }),
    ),
  };
}

describe("office room seats and presence transitions", () => {
  it("seats already-running agents immediately, walks in later arrivals, preserves seats, and reuses freed seats", () => {
    const coord = makeShell({ id: "coord", title: "Release", status: "running" });
    const w1 = makeShell({ id: "w1", title: "Swarm: @alpha", status: "running" });
    const w2 = makeShell({ id: "w2", title: "Swarm: @beta", status: "running" });
    const wDoneOnLoad = makeShell({ id: "w-old", title: "Swarm: @done", status: "completed" });
    const wFailed = makeShell({ id: "w-fail", title: "Swarm: @broken", status: "failed" });

    // Initial load: agents active before page open start seated; already-done workers start in Finished;
    // failed workers stay seated.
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
    // Coordinator + alpha + beta are active (3); broken (failed) and done are inactive out of 5 total.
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

    // Completing arrival transitions entering -> seated.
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

    // Both finish; soloA stays in finishing, soloB advances to walking.
    state = reconcileOfficeRooms(state, [], { reducedMotion: false, soloTitle: "Solo agents" });
    expect(state.rooms[0]?.vanishing).toBe(true);
    state = advanceAgentLeavingToWalking(state, SOLO_ROOM_ID, soloBKey);
    expect(state.rooms[0]!.seats[0]?.leavingStage).toBe("finishing");
    expect(state.rooms[0]!.seats[1]?.leavingStage).toBe("walking");

    // Both receive new work before exiting:
    // finishing -> immediately seated again; walking -> entering (turns back to same seat).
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

  it("retains a vanished swarm until coordinator and workers finish leaving, and drops immediately under reduced motion", () => {
    const coord = makeShell({ id: "coord-v", title: "Swarm V", status: "running" });
    const worker = makeShell({ id: "worker-v", title: "Swarm: @solo", status: "running" });
    const coordKey = scopedThreadKey({ environmentId: ENV_ID, threadId: coord.id });
    const workerKey = scopedThreadKey({ environmentId: ENV_ID, threadId: worker.id });

    const initial = reconcileOfficeRooms(
      createInitialOfficeRoomsState(PAGE_OPEN_MS),
      toAgentGroups([coord, worker], PROJECTS, makeSwarmIndex(coord, [worker])),
      { reducedMotion: false, soloTitle: "Solo agents" },
    );

    // Swarm vanishes from live groups -> retained with both coordinator and worker leaving.
    let vanishing = reconcileOfficeRooms(initial, [], {
      reducedMotion: false,
      soloTitle: "Solo agents",
    });
    expect(vanishing.rooms).toHaveLength(1);
    expect(vanishing.rooms[0]!.vanishing).toBe(true);
    expect(vanishing.rooms[0]!.coordinator?.presence).toBe("leaving");
    expect(vanishing.rooms[0]!.seats[0]?.presence).toBe("leaving");

    // Live projection subscription excludes leaving occupants.
    expect(selectLiveProjectionKeysFromRooms(vanishing.rooms).size).toBe(0);

    // Worker exits first -> room stays until coordinator also exits.
    vanishing = completeAgentExit(vanishing, coordKey, workerKey);
    expect(vanishing.rooms).toHaveLength(1);
    expect(vanishing.rooms[0]!.coordinator?.presence).toBe("leaving");

    // Coordinator exits -> vanished room is removed.
    vanishing = completeAgentExit(vanishing, coordKey, coordKey);
    expect(vanishing.rooms).toHaveLength(0);

    // Under prefers-reduced-motion, vanished rooms disappear immediately with no leaving phase.
    const reduced = reconcileOfficeRooms(initial, [], {
      reducedMotion: true,
      soloTitle: "Solo agents",
    });
    expect(reduced.rooms).toHaveLength(0);
  });

  it("excludes workers completed or failed before the coordinator's latest user message and keeps the coordinator's room", () => {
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

    // Only the swarm room exists (no excluded workers leak into solo); only recentDone and running appear.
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

    // When a newer user message restarts the chat and no workers pass the cutoff,
    // the coordinator keeps its own swarm room with empty desks and old finished workers drop immediately.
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
    expect(nextGroups[0]).toMatchObject({ kind: "swarm", workers: [] });

    state = reconcileOfficeRooms(state, nextGroups, {
      reducedMotion: false,
      soloTitle: "Solo agents",
    });
    expect(state.rooms).toHaveLength(1);
    expect(state.rooms[0]!.coordinator?.card.title).toBe("Second round");
    expect(state.rooms[0]!.seats.every((seat) => seat === null)).toBe(true);
    expect(state.rooms[0]!.finished).toEqual([]);
  });
});
