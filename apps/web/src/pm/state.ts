import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { asPmIndex, createPmClient, type PmIndex, pmKey } from "@t3tools/pm/client";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "../state/presentation";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";

export { pmKey };

const pmClient = createPmClient(
  connectionAtomRuntime,
  environmentPresentations.serverConfigsAtom,
  environmentCatalog.catalogValueAtom,
);

const pmIndexAtom = pmClient.indexAtom;
export const { settingsQuery: pmSettingsQuery, commands: pmCommands } = pmClient;
const pmSwarmBoardQuery = pmClient.swarmBoard;
const pmSwarmBoardLive = pmClient.swarmBoardLive;

/** Upstream tests that mock `useAtomValue` hand back their own values; those read as empty. */
export const usePmIndex = (): PmIndex => asPmIndex(useAtomValue(pmIndexAtom));

/**
 * Shared Swarm board for either the coordinator thread or one of its member threads. Pushed on
 * change where the server streams it; `live: false` means the caller has to poll `refresh`.
 */
export function useSwarmBoard(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | string | null,
  enabled = true,
) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const configs = useAtomValue(environmentPresentations.serverConfigsAtom);
  const live =
    environmentId !== null &&
    configs.get(environmentId)?.environment.capabilities.pmSwarmSubscribe === true;
  const target =
    environmentId === null || threadId === null || !enabled || !canRead
      ? null
      : { environmentId, input: { threadId: threadId as ThreadId } };
  const pushed = useEnvironmentQuery(target !== null && live ? pmSwarmBoardLive(target) : null);
  const polled = useEnvironmentQuery(target !== null && !live ? pmSwarmBoardQuery(target) : null);
  return { ...(live ? pushed : polled), live };
}
