import type { PmSwarmBoard, PmSwarmBoardEvent } from "@t3tools/contracts/pm";

/** Upstream's set of thread keys shown under a parent, plus every swarm worker. */
export function withPmWorkers(
  shownUnderParent: ReadonlySet<string>,
  workerKeys: Iterable<string>,
): ReadonlySet<string> {
  let merged: Set<string> | null = null;
  for (const key of workerKeys) {
    if (shownUnderParent.has(key)) continue;
    merged ??= new Set(shownUnderParent);
    merged.add(key);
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
