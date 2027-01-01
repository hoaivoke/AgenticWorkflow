import { type PmSwarmBoard } from "@t3tools/contracts/pm";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";

import { applySwarmBoardEvent, LIVE_SWARM_BOARD_POSTS, withPmWorkers } from "./logic.ts";
import { EMPTY_PM_INDEX, pmKey } from "./pmIndex.ts";

describe("withPmWorkers", () => {
  const environmentId = EnvironmentId.make("env");
  const workerKey = (id: string) => threadKey({ environmentId, threadId: ThreadId.make(id) });
  const thread = (id: string, over?: { status?: "running"; hasPendingApprovals?: true }) => ({
    environmentId,
    id: ThreadId.make(id),
    hasPendingApprovals: over?.hasPendingApprovals ?? false,
    hasPendingUserInput: false,
    connectionPhase: "connected" as const,
    remoteWorking: false,
    runtime:
      over?.status === undefined
        ? null
        : ({ status: over.status, lastErrorClass: null } as EnvironmentThreadShell["runtime"]),
  });
  const workers = ["w1", "w2"];
  const index = {
    swarmWorkersByCoordinator: new Map([
      [pmKey(environmentId, "coordinator"), workers.map((id) => ThreadId.make(id))],
    ]),
    swarmWorkerKeys: workers.map(workerKey),
  };
  const shown = new Set(["delegated"]);
  const hidden = (threads: Parameters<typeof withPmWorkers>[2]) =>
    [...withPmWorkers(shown, index, threads)].toSorted();

  it("hides workers under a listed coordinator and keeps the set's identity without any", () => {
    const threads = [thread("coordinator"), thread("w1", { status: "running" }), thread("w2")];
    expect(hidden(threads)).toEqual(["delegated", ...workers.map(workerKey)].toSorted());
    expect(withPmWorkers(shown, EMPTY_PM_INDEX, threads)).toBe(shown);
  });

  it("without the coordinator's row, lists only the workers that run or need the user", () => {
    expect(hidden([thread("w1", { status: "running" }), thread("w2")])).toEqual(
      ["delegated", workerKey("w2")].toSorted(),
    );
    expect(hidden([thread("w1", { hasPendingApprovals: true }), thread("w2")])).toEqual(
      ["delegated", workerKey("w2")].toSorted(),
    );
    expect(hidden([thread("w1"), thread("w2")])).toEqual(
      ["delegated", ...workers.map(workerKey)].toSorted(),
    );
  });
});

describe("applySwarmBoardEvent", () => {
  const post = (seq: number) => ({
    swarmId: "s",
    seq,
    channel: "main",
    sender: "w",
    text: `post ${seq}`,
    mentions: [],
    createdAt: "2026-12-01T00:00:00.000Z",
  });
  const board = (seqs: ReadonlyArray<number>): PmSwarmBoard => ({
    swarm: {
      swarmId: "s",
      projectId: "p",
      coordinatorThreadId: "c",
      title: "Swarm",
      status: "active",
      nextSeq: (seqs.at(-1) ?? 0) + 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    },
    members: [],
    channels: [],
    posts: seqs.map(post),
    viewerRole: "coordinator",
    viewerName: "coordinator",
  });

  it("replaces on a full board and appends after postsAfter without duplicates", () => {
    const first = applySwarmBoardEvent(null, board([1, 2, 3]));
    const appended = applySwarmBoardEvent(first, { ...board([3, 4]), postsAfter: 3 });
    expect(appended?.posts.map((p) => p.seq)).toEqual([1, 2, 3, 4]);
    expect(applySwarmBoardEvent(appended, board([9]))?.posts.map((p) => p.seq)).toEqual([9]);
    expect(applySwarmBoardEvent(appended, null)).toBeNull();
  });

  it("keeps only the newest posts and says older ones exist", () => {
    const seqs = Array.from({ length: LIVE_SWARM_BOARD_POSTS }, (_, index) => index + 1);
    const full = applySwarmBoardEvent(null, board(seqs));
    const next = applySwarmBoardEvent(full, {
      ...board([LIVE_SWARM_BOARD_POSTS + 1]),
      postsAfter: LIVE_SWARM_BOARD_POSTS,
    });
    expect(next?.posts).toHaveLength(LIVE_SWARM_BOARD_POSTS);
    expect(next?.posts[0]?.seq).toBe(2);
    expect(next?.hasOlderPosts).toBe(true);
  });
});
