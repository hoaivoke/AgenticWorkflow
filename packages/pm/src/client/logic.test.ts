import { type PmSwarmBoard } from "@t3tools/contracts/pm";
import { describe, expect, it } from "@effect/vitest";

import { applySwarmBoardEvent, LIVE_SWARM_BOARD_POSTS, withPmWorkers } from "./logic.ts";

describe("withPmWorkers", () => {
  it("adds worker keys and keeps the set's identity when nothing changes", () => {
    const shown = new Set(["delegated"]);
    expect([...withPmWorkers(shown, ["w1", "w2"])].toSorted()).toEqual(["delegated", "w1", "w2"]);
    expect(withPmWorkers(shown, ["delegated"])).toBe(shown);
    expect(withPmWorkers(shown, [])).toBe(shown);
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
