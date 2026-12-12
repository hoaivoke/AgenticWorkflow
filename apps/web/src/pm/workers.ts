import { pmWorkerListKeys, withPmWorkers } from "@t3tools/pm/client";
import { usePmIndex } from "./state";

/** Hides every PM worker and swarm worker from the thread lists, as upstream hides delegated children. */
export function usePmWorkersUnderParent(
  shownUnderParent: ReadonlySet<string>,
): ReadonlySet<string> {
  const index = usePmIndex();
  return withPmWorkers(shownUnderParent, [
    ...pmWorkerListKeys(index.pms.values()),
    ...index.swarmWorkerKeys,
  ]);
}
