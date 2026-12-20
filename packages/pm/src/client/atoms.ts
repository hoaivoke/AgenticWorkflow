import {
  type EnvironmentId,
  PM_WS_METHODS,
  type PmSwarmBoard,
  type ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import * as Stream from "effect/Stream";
import { AsyncResult, Atom } from "effect/reactivity";

import { applySwarmBoardEvent } from "./logic.ts";
import { EMPTY_PM_INDEX, type PmIndex, pmKey } from "./pmIndex.ts";

type ServerConfigs = ReadonlyMap<
  EnvironmentId,
  { readonly environment: { readonly capabilities: { readonly pm?: boolean } } }
>;

/** The Agent Space subscriptions, commands and cross-environment swarm index. */
export function createPmClient<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  serverConfigsAtom: Atom.Atom<ServerConfigs>,
) {
  const summaries = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pm:subscribe",
    tag: PM_WS_METHODS.subscribe,
    idleTtlMs: 0,
  });
  const settingsQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pm:settings",
    tag: PM_WS_METHODS.settingsGet,
    staleTimeMs: 0,
    idleTtlMs: 60_000,
  });
  const swarmBoard = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pm:swarm-board",
    tag: PM_WS_METHODS.swarmGet,
    staleTimeMs: 0,
    idleTtlMs: 30_000,
  });
  /** The board pushed on change, for servers with `pmSwarmSubscribe`; others poll `swarmBoard`. */
  const swarmBoardLive = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pm:swarm-subscribe",
    tag: PM_WS_METHODS.swarmSubscribe,
    idleTtlMs: 30_000,
    transform: (stream) =>
      stream.pipe(
        Stream.mapAccum(
          (): PmSwarmBoard | null => null,
          (previous, event) => {
            const board = applySwarmBoardEvent(previous, event);
            return [board, [board]] as const;
          },
        ),
      ),
  });
  const pipelinesSnapshot = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pm:pipelines-get",
    tag: PM_WS_METHODS.pipelinesGet,
    staleTimeMs: 5_000,
    idleTtlMs: 60_000,
  });
  const commands = {
    settingsSet: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:settings-set",
      tag: PM_WS_METHODS.settingsSet,
    }),
    swarmPostsBefore: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:swarm-posts-before",
      tag: PM_WS_METHODS.swarmGet,
    }),
    swarmPost: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:swarm-post",
      tag: PM_WS_METHODS.swarmPost,
    }),
    roleSave: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:role-save",
      tag: PM_WS_METHODS.roleSave,
    }),
    roleDelete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:role-delete",
      tag: PM_WS_METHODS.roleDelete,
    }),
    pipelineSave: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:pipeline-save",
      tag: PM_WS_METHODS.pipelineSave,
    }),
    pipelineDelete: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:pipeline-delete",
      tag: PM_WS_METHODS.pipelineDelete,
    }),
  };

  /** Every connected environment's swarms in one index: a thread list's single read. */
  const indexAtom = Atom.make((get): PmIndex => {
    const swarmWorkersByCoordinator = new Map<string, ReadonlyArray<ThreadId>>();
    const swarmWorkerKeys: Array<string> = [];
    for (const [environmentId, config] of get(serverConfigsAtom)) {
      if (config.environment.capabilities.pm !== true) continue;
      const event = AsyncResult.getOrElse(get(summaries({ environmentId, input: {} })), () => null);
      if (event === null) continue;
      for (const swarm of event.swarms ?? []) {
        if (swarm.workerThreadIds.length === 0) continue;
        const coordKey = pmKey(environmentId, swarm.coordinatorThreadId);
        swarmWorkersByCoordinator.set(coordKey, swarm.workerThreadIds);
        for (const workerId of swarm.workerThreadIds) {
          swarmWorkerKeys.push(threadKey({ environmentId, threadId: workerId }));
        }
      }
    }
    return swarmWorkersByCoordinator.size === 0
      ? EMPTY_PM_INDEX
      : { swarmWorkersByCoordinator, swarmWorkerKeys };
  }).pipe(Atom.withLabel("pm-index"));

  return {
    summaries,
    settingsQuery,
    swarmBoard,
    swarmBoardLive,
    pipelinesSnapshot,
    commands,
    indexAtom,
  };
}
