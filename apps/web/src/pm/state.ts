import { useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type PmThreadDetail,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { asPmIndex, createPmClient, type PmIndex, pmKey } from "@t3tools/pm/client";

import { connectionAtomRuntime } from "../connection/runtime";
import { useServerConfigs } from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";

export { pmKey };

const pmClient = createPmClient(connectionAtomRuntime, environmentPresentations.serverConfigsAtom);

export const {
  settingsQuery: pmSettingsQuery,
  t3StatusQuery: pmT3StatusQuery,
  commands: pmCommands,
  indexAtom: pmIndexAtom,
} = pmClient;
const pmThreadDetail = pmClient.threadDetail;
const pmSwarmBoardQuery = pmClient.swarmBoard;
const pmSwarmBoardLive = pmClient.swarmBoardLive;
const pmPipelinesSnapshotQuery = pmClient.pipelinesSnapshot;

/** Upstream tests that mock `useAtomValue` hand back their own values; those read as no PMs. */
export const usePmIndex = (): PmIndex => asPmIndex(useAtomValue(pmIndexAtom));

export function usePmSummary(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | string | null,
) {
  const index = usePmIndex();
  if (environmentId === null || threadId === null) return null;
  return index.pms.get(pmKey(environmentId, threadId)) ?? null;
}

/** Full detail of one open PM, subscribed only while a PM view shows it. */
export function usePmThreadDetail(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | string | null,
  enabled = true,
): PmThreadDetail | null {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const query = useEnvironmentQuery(
    environmentId === null || threadId === null || !enabled || !canRead
      ? null
      : pmThreadDetail({ environmentId, input: { pm: threadId as ThreadId } }),
  );
  return query.data ?? null;
}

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
  const configs = useServerConfigs();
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

/** Project roles, pipelines, live providers and discovered skills, for Pipelines Studio and the mode menu. */
export function usePipelinesSnapshot(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | string | null,
  enabled = true,
) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  return useEnvironmentQuery(
    environmentId === null || projectId === null || !enabled || !canRead
      ? null
      : pmPipelinesSnapshotQuery({ environmentId, input: { projectId: projectId as ProjectId } }),
  );
}
