import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { PmSwarmBoard, PmSwarmBoardEvent } from "@t3tools/contracts/pm";

import { type PmIndex, pmKey } from "./pmIndex.ts";

/**
 * Upstream's set of thread keys shown under a parent, plus the workers of every coordinator in
 * `listedThreads`. A worker whose coordinator has no row keeps its own, so it stays reachable.
 */
export function withPmWorkers(
  shownUnderParent: ReadonlySet<string>,
  workersByCoordinator: PmIndex["swarmWorkersByCoordinator"],
  listedThreads: Iterable<{ readonly environmentId: EnvironmentId; readonly id: ThreadId }>,
): ReadonlySet<string> {
  if (workersByCoordinator.size === 0) return shownUnderParent;
  let merged: Set<string> | null = null;
  for (const { environmentId, id } of listedThreads) {
    for (const workerId of workersByCoordinator.get(pmKey(environmentId, id)) ?? []) {
      // Thread lists look rows up by `threadKey`, which is not the format of `pmKey`.
      const key = threadKey({ environmentId, threadId: workerId });
      if (shownUnderParent.has(key)) continue;
      merged ??= new Set(shownUnderParent);
      merged.add(key);
    }
  }
  return merged ?? shownUnderParent;
}

/** Newest posts a live board keeps; older ones stay reachable through `pm.swarm.get` pages. */
export const LIVE_SWARM_BOARD_POSTS = 300;

/** Folds one `pm.swarm.subscribe` value into the board it updates. */
export function applySwarmBoardEvent(
  previous: PmSwarmBoard | null,
  event: PmSwarmBoardEvent | null,
): PmSwarmBoard | null {
  if (event === null) return null;
  const { postsAfter, ...board } = event;
  if (postsAfter === undefined || previous === null) return board;
  const merged = [
    ...previous.posts.filter((post) => post.seq <= postsAfter),
    ...board.posts.filter((post) => post.seq > postsAfter),
  ];
  const trimmed = merged.length > LIVE_SWARM_BOARD_POSTS;
  return {
    ...board,
    posts: trimmed ? merged.slice(-LIVE_SWARM_BOARD_POSTS) : merged,
    hasOlderPosts: trimmed || previous.hasOlderPosts === true,
  };
}
