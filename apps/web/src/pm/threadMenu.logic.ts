// Pure: upstream's thread menu logic imports this, and its tests run without React.
import type { ContextMenuItem, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import { m } from "./i18n/m";

export type PmThreadActionMenuId = "pm:new" | "pm:edit-mission" | "pm:make" | "pm:revert";

export interface PmThreadMenuState {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly projectLabel: string | null;
  /** PMs are on where this thread lives. */
  readonly enabled: boolean;
  readonly isPm: boolean;
  /** Works for a PM: it cannot become one until unlinked. */
  readonly isWorker: boolean;
  /** Running workers keep a PM from turning back. */
  readonly runningWorkers: number;
}

/** "New PM in <project>" beside Filter by project, plus the ways into and out of being a PM. */
export function pmThreadMenuItems(
  state: PmThreadMenuState | undefined,
  resolve: MessageResolver = m,
): ReadonlyArray<ContextMenuItem<PmThreadActionMenuId>> {
  if (state === undefined || !state.enabled) return [];
  const { isPm } = state;
  return [
    ...(isPm
      ? [
          { id: "pm:edit-mission" as const, label: resolve(msg("Edit mission…")), icon: "pencil" },
          {
            id: "pm:revert" as const,
            label: resolve(msg("Turn back into a normal thread")),
            icon: "undo-2",
            disabled: state.runningWorkers > 0,
          },
        ]
      : state.isWorker
        ? []
        : [{ id: "pm:make" as const, label: resolve(msg("Make this a PM")), icon: "briefcase" }]),
    {
      id: "pm:new" as const,
      label: state.projectLabel
        ? resolve(msg`New PM in ${{ project: state.projectLabel }}`)
        : resolve(msg("New PM")),
      icon: "briefcase",
    },
  ];
}

const PM_WORDING: Record<string, string> = {
  pin: msg("Pin PM"),
  unpin: msg("Unpin PM"),
  rename: msg("Rename PM"),
  archive: msg("Archive PM"),
  delete: msg("Delete PM…"),
};

/**
 * A PM's row keeps upstream's menu, worded for the PM where the item acts on it. A worker always
 * stays under its PM, so its menu offers no Pin or Snooze; Unpin and Wake stay (Ghostex 4e483cd6f).
 */
export function pmRelabel<I extends string>(
  state: PmThreadMenuState | undefined,
  items: ReadonlyArray<ContextMenuItem<I>>,
  resolve: MessageResolver = m,
): ReadonlyArray<ContextMenuItem<I>> {
  if (state?.isWorker === true && state.enabled)
    return items.filter((item) => item.id !== "pin" && item.id !== "snooze");
  if (state?.isPm !== true) return items;
  return items.map((item) => {
    const wording = PM_WORDING[item.id];
    return wording === undefined ? item : { ...item, label: String(resolve(wording)) };
  });
}
