import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

/** Upstream's key for a thread across environments. */
export const pmKey = (environmentId: EnvironmentId, threadId: ThreadId | string) =>
  scopedThreadKey({ environmentId, threadId: threadId as ThreadId });

export interface PmIndex {
  /** Worker thread IDs by coordinator thread key; empty for a coordinator with no workers yet. */
  readonly swarmWorkersByCoordinator: ReadonlyMap<string, ReadonlyArray<ThreadId>>;
  /** Every swarm worker's scoped thread key, so thread lists hide them under their coordinator. */
  readonly swarmWorkerKeys: ReadonlyArray<string>;
}

export const EMPTY_PM_INDEX: PmIndex = {
  swarmWorkersByCoordinator: new Map(),
  swarmWorkerKeys: [],
};

/** Reads a value a hook returned as the swarm index; anything else (a test's mock) reads as empty. */
export const asPmIndex = (value: unknown): PmIndex =>
  value !== null &&
  typeof value === "object" &&
  (value as PmIndex).swarmWorkersByCoordinator instanceof Map
    ? (value as PmIndex)
    : EMPTY_PM_INDEX;
