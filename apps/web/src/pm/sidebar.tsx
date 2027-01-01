import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import {
  dotStack,
  type PmIndex,
  swarmWorkers,
  WORKER_DOT_COLOR,
  workerDot,
  type WorkerDot,
} from "@t3tools/pm/client";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { part, plural, useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";

import { resolveThreadStatusPresentation } from "../components/sidebar/SidebarThreadRow";
import { cn } from "../lib/utils";
import { buildThreadRouteParams, isThreadRoutePathname } from "../threadRoutes";
import { m } from "./i18n/m";
import { pmKey, usePmIndex } from "./state";
import { useThreadShells } from "./threadShells";

type SidebarThread = Pick<EnvironmentThreadShell, "environmentId" | "id">;

const dotColor = (dot: WorkerDot) => (dot === "idle" ? undefined : WORKER_DOT_COLOR[dot]);

function workerStatus(
  shell: EnvironmentThreadShell,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly className: string } {
  return (
    resolveThreadStatusPresentation(gt, {
      status: resolveThreadListStatus(shell),
      goal: false,
      woke: false,
      unread: false,
    }) ?? {
      label: formatCompactRelativeTime(shell.updatedAt, m),
      className: "text-muted-foreground",
    }
  );
}

function WorkerDotStack(props: { readonly dots: ReadonlyArray<WorkerDot> }) {
  return (
    <span aria-hidden className="ms-auto flex items-center">
      {props.dots.map((dot, index) => (
        <span
          key={dot}
          className={cn(
            "size-2 rounded-full ring-2 ring-sidebar",
            dot === "idle" && "bg-muted-foreground/50",
            index > 0 && "-ms-1",
          )}
          style={{ backgroundColor: dotColor(dot) }}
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
  // Most rows coordinate nothing, and the list below reads every shell.
  if ((index.swarmWorkersByCoordinator.get(key)?.length ?? 0) === 0) return null;
  return <SwarmWorkerList coordinator={props.coordinator} index={index} />;
}

function SwarmWorkerList(props: { readonly coordinator: SidebarThread; readonly index: PmIndex }) {
  const gt = useGT();
  const navigate = useNavigate();
  const router = useRouter();
  const key = pmKey(props.coordinator.environmentId, props.coordinator.id);
  const [expanded, setExpanded] = useState(() => expandedSwarms.has(key));
  const workers = swarmWorkers(props.index, props.coordinator, useThreadShells());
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
