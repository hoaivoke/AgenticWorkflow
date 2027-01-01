import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { PM_WS_METHODS, PmSubscribeEvent, type PmSwarmBoard } from "@t3tools/contracts/pm";
import {
  type EnvironmentRegistry,
  EnvironmentSupervisor,
} from "@t3tools/client-runtime/connection";
import {
  arrayElementsEqual,
  parseThreadKey,
  threadKey,
} from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { persistQuery } from "@t3tools/client-runtime/state/query-persistence";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { applySwarmBoardEvent, withPmWorkers } from "./logic.ts";
import { EMPTY_PM_INDEX, type PmIndex, pmKey } from "./pmIndex.ts";
import { swarmWorkers } from "./workerList.ts";

type ServerConfigs = ReadonlyMap<
  EnvironmentId,
  { readonly environment: { readonly capabilities: { readonly pm?: boolean } } }
>;

const NO_KEYS: ReadonlySet<string> = new Set();
const NO_WORKERS: ReadonlyArray<EnvironmentThreadShell> = [];

const savedSummary = persistQuery(PmSubscribeEvent);
const SAVED_SUMMARY_KEY = "pm-summary";
// Lists hold an environment's first rows for this read, so one that hangs must not hide them.
const SAVED_SUMMARY_LIMIT = "1 second";

/**
 * Starts with the swarms of the last session, or null when none are saved, so the cached rows of a
 * launch (or of an offline server) already know which threads are workers.
 */
const startFromSavedSummary = <E, R>(live: Stream.Stream<PmSubscribeEvent, E, R>) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const { target } = yield* EnvironmentSupervisor.EnvironmentSupervisor;
      const saved = yield* savedSummary
        .load(target.environmentId, SAVED_SUMMARY_KEY)
        .pipe(Effect.timeoutOption(SAVED_SUMMARY_LIMIT), Effect.map(Option.flatten));
      return Stream.concat(
        Stream.succeed(Option.getOrNull(saved)),
        live.pipe(
          // A newer event replaces a save still running, so one that hangs holds nothing back.
          Stream.switchMap((event) =>
            Stream.concat(
              Stream.succeed(event),
              Stream.drain(
                Stream.fromEffect(
                  savedSummary.save(target.environmentId, SAVED_SUMMARY_KEY, event),
                ),
              ),
            ),
          ),
        ),
      );
    }),
  );

/**
 * The settled rows of an unfiltered list: what the server's older-settled count is checked against,
 * swarm workers included. Settled rows only, so a working thread's updates do not reach its readers.
 */
export const settledThreadsAtom = (threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>) =>
  Atom.make((get) => get(threadsAtom).filter((thread) => thread.settledAt !== null)).pipe(
    Atom.withEquality(arrayElementsEqual<EnvironmentThreadShell>),
    Atom.withLabel("pm-settled-threads"),
  );

/** The Agent Space subscriptions, commands and cross-environment swarm index. */
export function createPmClient<R, ER>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry.EnvironmentRegistry | R, ER>,
  serverConfigsAtom: Atom.Atom<ServerConfigs>,
) {
  const summaries = createEnvironmentRpcSubscriptionAtomFamily(runtime, {
    label: "environment-data:pm:subscribe",
    tag: PM_WS_METHODS.subscribe,
    idleTtlMs: 0,
    transform: startFromSavedSummary,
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
  };

  const summaryAtom = (environmentId: EnvironmentId) => summaries({ environmentId, input: {} });

  /** Environments whose saved swarms are still being read: their workers are not known yet. */
  const unreadEnvironmentIdsAtom = Atom.make((get): ReadonlySet<EnvironmentId> => {
    const unread = new Set<EnvironmentId>();
    for (const [environmentId, config] of get(serverConfigsAtom)) {
      if (
        config.environment.capabilities.pm === true &&
        AsyncResult.isInitial(get(summaryAtom(environmentId)))
      ) {
        unread.add(environmentId);
      }
    }
    return unread;
  }).pipe(Atom.withLabel("pm-unread-environments"));
  const summariesReadAtom = Atom.map(unreadEnvironmentIdsAtom, (unread) => unread.size === 0);

  /**
   * Every connected environment's swarms in one index: a thread list's single read. Kept alive
   * because a phone's list stops listening while a thread covers it.
   */
  const indexAtom = Atom.make((get): PmIndex => {
    const swarmWorkersByCoordinator = new Map<string, ReadonlyArray<ThreadId>>();
    const swarmWorkerKeys: Array<string> = [];
    for (const [environmentId, config] of get(serverConfigsAtom)) {
      if (config.environment.capabilities.pm !== true) continue;
      const event = AsyncResult.getOrElse(get(summaryAtom(environmentId)), () => null);
      if (event === null) continue;
      for (const swarm of event.swarms ?? []) {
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
  }).pipe(Atom.keepAlive, Atom.withLabel("pm-index"));

  /**
   * The rows of a thread list: `threadsAtom` without the workers shown under a coordinator. Rows
   * of an environment whose saved swarms are still being read wait for them, unless they already
   * showed.
   */
  const listedThreadsAtom = (threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>) =>
    Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
      const threads = get(threadsAtom);
      const hidden = withPmWorkers(NO_KEYS, get(indexAtom), threads);
      const unread = get(unreadEnvironmentIdsAtom);
      if (hidden.size === 0 && unread.size === 0) return threads;
      const previous = Option.getOrElse(
        get.self<ReadonlyArray<EnvironmentThreadShell>>(),
        (): ReadonlyArray<EnvironmentThreadShell> => [],
      );
      const shown = new Set(
        unread.size === 0 ? [] : previous.map(({ environmentId }) => environmentId),
      );
      const listed = threads.filter(
        ({ environmentId, id }) =>
          !hidden.has(threadKey({ environmentId, threadId: id })) &&
          (!unread.has(environmentId) || shown.has(environmentId)),
      );
      return arrayElementsEqual(previous, listed) ? previous : listed;
    }).pipe(Atom.withLabel("pm-listed-threads"));

  /** Each coordinator's nested workers, by its thread key, read from every shell in `shellsAtom`. */
  const swarmWorkersAtomFamily = (shellsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>) =>
    Atom.family((coordinatorKey: string) => {
      const { environmentId, threadId } = parseThreadKey(coordinatorKey);
      return Atom.make((get): ReadonlyArray<EnvironmentThreadShell> => {
        const index = get(indexAtom);
        // Most rows coordinate nothing; those never listen to the shells.
        if (!index.swarmWorkersByCoordinator.get(pmKey(environmentId, threadId))?.length) {
          return NO_WORKERS;
        }
        const workers = swarmWorkers(index, { environmentId, id: threadId }, get(shellsAtom));
        const previous = Option.getOrElse(
          get.self<ReadonlyArray<EnvironmentThreadShell>>(),
          () => NO_WORKERS,
        );
        return arrayElementsEqual(previous, workers) ? previous : workers;
      }).pipe(Atom.withLabel(`pm-swarm-workers:${coordinatorKey}`));
    });

  return {
    summaries,
    settingsQuery,
    swarmBoard,
    swarmBoardLive,
    commands,
    indexAtom,
    summariesReadAtom,
    listedThreadsAtom,
    swarmWorkersAtomFamily,
  };
}
