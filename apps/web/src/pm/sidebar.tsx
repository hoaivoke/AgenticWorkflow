import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { part, plural, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../lib/utils";
import { buildThreadRouteParams, isThreadRoutePathname } from "../threadRoutes";
import { m } from "./i18n/m";
import { pmKey, usePmIndex } from "./state";
import { useThreadShells } from "./threadShells";

type SidebarThread = Pick<EnvironmentThreadShell, "environmentId" | "id">;

type WorkerDot = "idle" | "working" | "finished" | "question" | "blocker";
const DOT_URGENCY: ReadonlyArray<WorkerDot> = [
  "idle",
  "working",
  "finished",
  "question",
  "blocker",
];
const DOT_COLOR: Record<WorkerDot, string> = {
  blocker: "bg-[#f87171]",
  question: "bg-[#f472b6]",
  finished: "bg-[#95d7f6]",
  working: "bg-[#f5a524]",
  idle: "bg-muted-foreground/50",
};

function workerDot(shell: EnvironmentThreadShell): WorkerDot {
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

function dotStack(dots: Iterable<WorkerDot>): ReadonlyArray<WorkerDot> {
  const present = new Set(dots);
  if (present.has("working")) present.delete("finished");
  return DOT_URGENCY.filter((dot) => present.has(dot));
}

function workerStatus(
  shell: EnvironmentThreadShell,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly className: string } {
  if (shell.hasPendingApprovals)
    return {
      label: gt({ context: "thread status: needs approval" })`Approval`,
      className: "text-warning-foreground",
    };
  if (shell.hasPendingUserInput)
    return {
      label: gt({ context: "thread status: needs user input" })`Input`,
      className: "text-indigo-600 dark:text-indigo-300",
    };
  if (threadRuntimeIsActive(shell.runtime))
    return {
      label: gt({ context: "thread status" })`Working`,
      className: "text-info-foreground",
    };
  return {
    label: formatCompactRelativeTime(shell.updatedAt, m),
    className: "text-muted-foreground",
  };
}

function WorkerDotStack(props: { readonly dots: ReadonlyArray<WorkerDot> }) {
  return (
    <span aria-hidden className="ms-auto flex items-center">
      {props.dots.map((dot, index) => (
        <span
          key={dot}
          className={cn(
            "size-2 rounded-full ring-2 ring-sidebar",
            DOT_COLOR[dot],
            index > 0 && "-ms-1",
          )}
        />
      ))}
    </span>
  );
}

const expandedSwarms = new Set<string>();

/** A Swarm coordinator's workers, nested under its row; one call per sidebar row. */
export const pmWorkerRows = (coordinator: SidebarThread) => (
  <SwarmWorkerRows
    key={`pm-workers:${pmKey(coordinator.environmentId, coordinator.id)}`}
    coordinator={coordinator}
  />
);

function SwarmWorkerRows(props: { readonly coordinator: SidebarThread }) {
  const index = usePmIndex();
  const key = pmKey(props.coordinator.environmentId, props.coordinator.id);
  const swarmWorkerIds = index.swarmWorkersByCoordinator.get(key) ?? null;
  if (swarmWorkerIds === null || swarmWorkerIds.length === 0) return null;
  return <SwarmWorkerList coordinator={props.coordinator} workerThreadIds={swarmWorkerIds} />;
}

function SwarmWorkerList(props: {
  readonly coordinator: SidebarThread;
  readonly workerThreadIds: ReadonlyArray<ThreadId>;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const shells = useThreadShells();
  const key = pmKey(props.coordinator.environmentId, props.coordinator.id);
  const [expanded, setExpanded] = useState(() => expandedSwarms.has(key));
  const workers = props.workerThreadIds
    .map((threadId) =>
      shells.find(
        (shell) => shell.environmentId === props.coordinator.environmentId && shell.id === threadId,
      ),
    )
    .filter(
      (shell): shell is EnvironmentThreadShell => shell !== undefined && shell.archivedAt === null,
    );
  if (workers.length === 0) return null;
  const toggle = () => {
    if (expanded) expandedSwarms.delete(key);
    else expandedSwarms.add(key);
    setExpanded(!expanded);
    const pathname = router.state.location.pathname;
    if (
      expanded &&
      workers.some((worker) =>
        isThreadRoutePathname(pathname, scopeThreadRef(worker.environmentId, worker.id)),
      )
    ) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(
          scopeThreadRef(props.coordinator.environmentId, props.coordinator.id),
        ),
      });
    }
  };
  return (
    <div className="ms-3 border-border/60 border-s ps-1" data-swarm-workers={key}>
      <button
        type="button"
        className="flex h-6 w-full items-center gap-1 rounded-md px-1.5 text-2xs text-muted-foreground hover:bg-accent"
        aria-expanded={expanded}
        onClick={toggle}
      >
        {expanded ? (
          <ChevronDownIcon aria-hidden className="size-3" />
        ) : (
          <ChevronRightIcon aria-hidden className="size-3" />
        )}
        <UsersRoundIcon aria-hidden className="size-3 text-primary/80" />
        {gt`${plural({ count: workers.length }, { one: part`${{ count: workers.length }} swarm worker`, other: part`${{ count: workers.length }} swarm workers` })}`}
        {expanded ? null : <WorkerDotStack dots={dotStack(workers.map(workerDot))} />}
      </button>
      {expanded
        ? workers.map((worker) => {
            const status = workerStatus(worker, gt);
            const ref = scopeThreadRef(worker.environmentId, worker.id);
            return (
              <button
                key={worker.id}
                type="button"
                data-sidebar-row={pmKey(worker.environmentId, worker.id)}
                data-sidebar-parent={key}
                className="flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-sm text-foreground/90 hover:bg-accent"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(ref),
                  })
                }
              >
                <span className="min-w-0 flex-1 truncate">{worker.title}</span>
                <span className={cn("shrink-0 text-2xs", status.className)}>{status.label}</span>
              </button>
            );
          })
        : null}
    </div>
  );
}
