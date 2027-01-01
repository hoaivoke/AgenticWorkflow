import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";
import type { AuthMcpClientAccess } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ThreadHandoffDestination, ThreadHandoffOption } from "@t3tools/contracts/rpc";

import type { LinkableMachine } from "./linkRequest.ts";

export type HandoffRequestItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "handoff_request" }
>;

export type HandoffRequestDisplay =
  | { readonly kind: "pending" }
  /** Inherited by a fork: only the thread that asked can move. */
  | { readonly kind: "pending-elsewhere"; readonly label: string }
  | { readonly kind: "answered"; readonly accepted: boolean; readonly label: string };

export function handoffRequestDisplay(
  item: Pick<HandoffRequestItem, "handoffStatus" | "acceptedLabel">,
  visibility: "local" | "inherited" | "synthetic",
  resolve: M = mSource,
): HandoffRequestDisplay {
  switch (item.handoffStatus) {
    case "pending":
      return visibility === "local"
        ? { kind: "pending" }
        : { kind: "pending-elsewhere", label: resolve(msg("Waiting in the original thread")) };
    case "accepted":
      return {
        kind: "answered",
        accepted: true,
        label:
          item.acceptedLabel === undefined
            ? resolve(msg("Accepted"))
            : resolve(msg`Accepted for ${{ machine: item.acceptedLabel }}`),
      };
    case "declined":
      return { kind: "answered", accepted: false, label: resolve(msg("Declined")) };
    case "cancelled":
      return { kind: "answered", accepted: false, label: resolve(msg("Closed")) };
  }
}

/** What a link made from the move card lets agents here do there, until the user picks. */
export const HANDOFF_LINK_DEFAULT_ACCESS: AuthMcpClientAccess = "approval-required";

/**
 * Machines the thread's environment has no link to yet, which this client is connected to and
 * knows an address for: it can link them and then move the thread there. Whether its session
 * there may create the link is the caller's check.
 */
export const handoffLinkCandidates = (
  machines: ReadonlyArray<LinkableMachine>,
): ReadonlyArray<LinkableMachine> =>
  machines.filter((machine) => !machine.linked && machine.connected && machine.urls.length > 0);

/**
 * The machine the card starts on: the user's pick, else the agent's suggestion, while it can
 * take the thread. With neither the choice starts blank, since the card may also offer machines
 * to link.
 */
export const handoffRequestTarget = <
  Option extends {
    readonly environmentId: EnvironmentId;
    readonly reason: string | null;
    readonly projectSelectionRequired?: boolean;
  },
>(
  options: ReadonlyArray<Option>,
  wanted: EnvironmentId | null | undefined,
): Option | undefined =>
  options.find(
    (option) =>
      option.environmentId === wanted &&
      (option.reason === null || option.projectSelectionRequired),
  );

/** A server from before `destination` tells the same in the fields beside it. */
const destinationOf = (option: ThreadHandoffOption): ThreadHandoffDestination | undefined => {
  if (option.destination !== undefined) return option.destination;
  if (option.projectId !== null) return { _tag: "existing", projectId: option.projectId };
  if (option.projectChoices) return { _tag: "choose", projects: option.projectChoices };
  if (option.reason === null) return undefined;
  return {
    _tag: option.projectSelectionRequired ? "clone" : "blocked",
    reason: option.reason,
  };
};

export interface HandoffProjectPick {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

/**
 * What the user still settles about the project before a move to `option`. `projects` are
 * checkouts of the thread's own repository to pick from, and `project` the one picked. `clone`
 * is set when none is there and the repository can be cloned from its remote first.
 */
export const handoffProjectStep = (
  option: ThreadHandoffOption | undefined,
  picked: HandoffProjectPick | undefined,
  suggested?: ProjectId,
) => {
  const destination = option && destinationOf(option);
  const projects = destination?._tag === "choose" ? destination.projects : [];
  const wanted = picked?.environmentId === option?.environmentId ? picked?.projectId : suggested;
  const project = projects.find(({ id }) => id === wanted);
  const clone = destination?._tag === "clone";
  return { projects, project, clone, needsProject: clone || (projects.length > 0 && !project) };
};

/** The line under a machine: why it cannot take the thread, or what the move adds there. */
export const handoffOptionNote = (option: ThreadHandoffOption, resolve: M = mSource) =>
  option.destination?._tag === "add"
    ? resolve(
        msg`${{ project: option.destination.title }} is not on ${{ machine: option.label }} yet. It will be added with its files.`,
      )
    : option.reason;
