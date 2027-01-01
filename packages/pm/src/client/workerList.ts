import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import * as Atom from "effect/reactivity/Atom";

import { type PmIndex, pmKey } from "./pmIndex.ts";

export type WorkerDot = "idle" | "working" | "finished" | "question" | "blocker";

const DOT_URGENCY: ReadonlyArray<WorkerDot> = [
  "idle",
  "working",
  "finished",
  "question",
  "blocker",
];

/** The dots' fixed colors; an idle dot takes the surface's muted color at half strength. */
export const WORKER_DOT_COLOR: Record<Exclude<WorkerDot, "idle">, string> = {
  blocker: "#f87171",
  question: "#f472b6",
  finished: "#95d7f6",
  working: "#f5a524",
};

export function workerDot(
  shell: Pick<EnvironmentThreadShell, "runtime" | "hasPendingApprovals" | "hasPendingUserInput">,
): WorkerDot {
  const status = shell.runtime?.status ?? "idle";
  if (shell.hasPendingApprovals) return "blocker";
  if (
    (status === "failed" || status === "interrupted" || status === "cancelled") &&
    shell.runtime?.lastErrorClass !== "usage_limit"
  )
    return "blocker";
  if (shell.hasPendingUserInput) return "question";
  if (status === "completed") return "finished";
  if (["preparing", "queued", "starting", "running", "waiting"].includes(status)) return "working";
  return "idle";
}

/** One dot per state present, most urgent last. */
export function dotStack(dots: Iterable<WorkerDot>): ReadonlyArray<WorkerDot> {
  const present = new Set(dots);
  if (present.has("working")) present.delete("finished");
  return DOT_URGENCY.filter((dot) => present.has(dot));
}

/** The workers shown under a coordinator's row, in swarm order: the loaded, unarchived ones. */
export function swarmWorkers(
  index: PmIndex,
  coordinator: Pick<EnvironmentThreadShell, "environmentId" | "id">,
  shells: ReadonlyArray<EnvironmentThreadShell>,
): ReadonlyArray<EnvironmentThreadShell> {
  const { environmentId } = coordinator;
  const workerIds = index.swarmWorkersByCoordinator.get(pmKey(environmentId, coordinator.id)) ?? [];
  if (workerIds.length === 0) return [];
  const keys = new Set(workerIds.map((threadId) => threadKey({ environmentId, threadId })));
  const byId = new Map(
    shells
      .filter((shell) =>
        keys.has(threadKey({ environmentId: shell.environmentId, threadId: shell.id })),
      )
      .map((shell) => [shell.id, shell]),
  );
  return workerIds.flatMap((id) => {
    const shell = byId.get(id);
    return shell !== undefined && shell.archivedAt === null ? [shell] : [];
  });
}

/** Coordinators whose workers are unfolded, by thread key. Lists recycle rows, so no row holds it. */
export const expandedSwarmsAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("pm-expanded-swarms"),
);

export const withSwarmToggled = (expanded: ReadonlySet<string>, coordinatorKey: string) => {
  const next = new Set(expanded);
  if (!next.delete(coordinatorKey)) next.add(coordinatorKey);
  return next;
};
