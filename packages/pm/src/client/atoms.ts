import {
  type EnvironmentId,
  PM_WS_METHODS,
  type PmSummary,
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
import { EMPTY_PM_INDEX, type PmIndex, pmIndexSnapshot, pmKey } from "./pmIndex.ts";

type ServerConfigs = ReadonlyMap<
  EnvironmentId,
  { readonly environment: { readonly capabilities: { readonly pm?: boolean } } }
>;

/** The PM subscriptions, commands and cross-environment index, on an app's connection runtime. */
export function createPmClient<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  serverConfigsAtom: Atom.Atom<ServerConfigs>,
) {
  const summaries = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pm:subscribe",
    tag: PM_WS_METHODS.subscribe,
    idleTtlMs: 0,
  });
  const threadDetail = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pm:subscribe-thread",
    tag: PM_WS_METHODS.subscribeThread,
  });
  const settingsQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pm:settings",
    tag: PM_WS_METHODS.settingsGet,
    staleTimeMs: 0,
    idleTtlMs: 60_000,
  });
  const t3StatusQuery = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:pm:t3-status",
    tag: PM_WS_METHODS.t3Status,
    staleTimeMs: 0,
    idleTtlMs: 0,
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
    create: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:create",
      tag: PM_WS_METHODS.create,
    }),
    setMission: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:set-mission",
      tag: PM_WS_METHODS.setMission,
    }),
    setInstructions: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:set-instructions",
      tag: PM_WS_METHODS.setInstructions,
    }),
    remember: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:remember",
      tag: PM_WS_METHODS.remember,
    }),
    forget: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:forget",
      tag: PM_WS_METHODS.forget,
    }),
    editMemory: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:edit-memory",
      tag: PM_WS_METHODS.editMemory,
    }),
    askAnswer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:ask-answer",
      tag: PM_WS_METHODS.askAnswer,
    }),
    askSnooze: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:ask-snooze",
      tag: PM_WS_METHODS.askSnooze,
    }),
    askWake: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:ask-wake",
      tag: PM_WS_METHODS.askWake,
    }),
    askDismiss: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:ask-dismiss",
      tag: PM_WS_METHODS.askDismiss,
    }),
    askUndoDismiss: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:ask-undo-dismiss",
      tag: PM_WS_METHODS.askUndoDismiss,
    }),
    pageGet: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:page-get",
      tag: PM_WS_METHODS.pageGet,
    }),
    pageAnswer: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:page-answer",
      tag: PM_WS_METHODS.pageAnswer,
    }),
    pageMarkSeen: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:page-mark-seen",
      tag: PM_WS_METHODS.pageMarkSeen,
    }),
    pageOpen: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:page-open",
      tag: PM_WS_METHODS.pageOpen,
    }),
    pageSnooze: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:page-snooze",
      tag: PM_WS_METHODS.pageSnooze,
    }),
    pageReopen: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:page-reopen",
      tag: PM_WS_METHODS.pageReopen,
    }),
    itemArchive: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:item-archive",
      tag: PM_WS_METHODS.itemArchive,
    }),
    settingsSet: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:settings-set",
      tag: PM_WS_METHODS.settingsSet,
    }),
    convert: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:convert",
      tag: PM_WS_METHODS.convert,
    }),
    revert: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:revert",
      tag: PM_WS_METHODS.revert,
    }),
    t3SetSync: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:t3-set-sync",
      tag: PM_WS_METHODS.t3SetSync,
    }),
    t3Import: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:pm:t3-import",
      tag: PM_WS_METHODS.t3Import,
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

  /** Every connected environment's PMs and swarms in one index: a thread list's single read. */
  const indexAtom = Atom.make((get): PmIndex => {
    const pms = new Map<string, PmSummary & { readonly environmentId: EnvironmentId }>();
    const workerOf = new Map<string, string>();
    const swarmWorkersByCoordinator = new Map<string, ReadonlyArray<ThreadId>>();
    const swarmWorkerKeys: Array<string> = [];
    const enabled = new Set<EnvironmentId>();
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
      if (!event.enabled) continue;
      enabled.add(environmentId);
      for (const pm of event.pms) {
        const key = pmKey(environmentId, pm.threadId);
        pms.set(key, { ...pm, environmentId });
        for (const worker of pm.workerThreadIds) workerOf.set(pmKey(environmentId, worker), key);
      }
    }
    const index =
      pms.size === 0 && enabled.size === 0 && swarmWorkersByCoordinator.size === 0
        ? EMPTY_PM_INDEX
        : { pms, workerOf, swarmWorkersByCoordinator, swarmWorkerKeys, enabled };
    pmIndexSnapshot.current = index;
    return index;
  }).pipe(Atom.withLabel("pm-index"));

  return {
    summaries,
    threadDetail,
    settingsQuery,
    t3StatusQuery,
    swarmBoard,
    swarmBoardLive,
    pipelinesSnapshot,
    commands,
    indexAtom,
  };
}
