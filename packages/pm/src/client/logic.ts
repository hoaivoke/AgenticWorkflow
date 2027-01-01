import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
  type ThreadListStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import type { PmSwarmBoard, PmSwarmBoardEvent } from "@t3tools/contracts/pm";

import { type PmIndex, pmKey } from "./pmIndex.ts";

const LIVE_STATUSES: ReadonlySet<ThreadListStatus> = new Set([
  "approval",
  "input",
  "action",
  "request",
  "preparing",
  "working",
  "waiting",
]);

/**
 * Upstream's set of thread keys shown under a parent, plus swarm workers. A worker that runs or
 * needs the user while its coordinator has no row in `listedThreads` keeps its own. Finished and
 * killed ones stay hidden: a settled coordinator often is not loaded, and its workers would flood
 * the list.
 */
export function withPmWorkers(
  shownUnderParent: ReadonlySet<string>,
  index: PmIndex,
  listedThreads: ReadonlyArray<
    ThreadListStatusInput & Pick<EnvironmentThreadShell, "environmentId" | "id">
  >,
): ReadonlySet<string> {
  if (index.swarmWorkerKeys.length === 0) return shownUnderParent;
  const nested = new Set<string>();
  for (const { environmentId, id } of listedThreads) {
    for (const threadId of index.swarmWorkersByCoordinator.get(pmKey(environmentId, id)) ?? []) {
      nested.add(threadKey({ environmentId, threadId }));
    }
  }
  const onTheirOwn = new Set<string>();
  for (const thread of listedThreads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    if (!nested.has(key) && LIVE_STATUSES.has(resolveThreadListStatus(thread))) onTheirOwn.add(key);
  }
  const hidden = index.swarmWorkerKeys.filter((key) => !onTheirOwn.has(key));
  return hidden.every((key) => shownUnderParent.has(key))
    ? shownUnderParent
    : new Set([...shownUnderParent, ...hidden]);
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
