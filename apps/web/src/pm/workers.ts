import { useAtomValue } from "@effect/atom-react";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { withPmWorkers } from "@t3tools/pm/client";

import { environmentThreadShells } from "../state/threads";
import { usePmIndex } from "./state";

/** Hides swarm workers that show under their coordinator, as upstream hides delegated children. */
export function usePmWorkersUnderParent(
  shownUnderParent: ReadonlySet<string>,
): ReadonlySet<string> {
  const index = usePmIndex();
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  return withPmWorkers(
    shownUnderParent,
    index.swarmWorkersByCoordinator,
    filterVisibleThreadListThreads(threads, { delegatedUnderParent: shownUnderParent }),
  );
}
