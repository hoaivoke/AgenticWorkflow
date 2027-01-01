import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  deriveLatestContextWindowSnapshot,
  keptProviderTurns,
  latestProviderTurnTokenUsage,
} from "@t3tools/client-runtime/state/context-window";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import type { ThreadHistoryMeta } from "@t3tools/client-runtime/state/thread-history-merge";
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  toolItemForDisplay,
  workEntryFileLabel,
  type WorkLogPresentationEntry,
  type WorkLogToolLifecycleStatus,
} from "@t3tools/client-runtime/work-log/presentation";
import { workEntryRowLabel } from "@t3tools/client-runtime/work-log/thread-feed";
import { extractToolActivityPresentation } from "@t3tools/client-runtime/work-log/tool-presentation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2PendingRuntimeRequestSummary,
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemStatus,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { PmIndex } from "@t3tools/pm/client";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import { dynamicToolTitle, formatSearchToolLabel } from "@t3tools/shared/toolActivityCopy";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

export type AgentMood = "working" | "waiting" | "needsInput" | "done" | "failed";
export type ProviderSkin = "claude" | "codex" | "antigravity" | "other";

interface AgentCard {
  threadKey: string;
  title: string;
  memberName?: string;
  skin: ProviderSkin;
  model: string;
  mood: AgentMood;
  projectName: string;
  branch: string | null;
  worktreePath: string | null;
  doing: string;
  activityTick: number;
  updatedAt: string;
  activityStartedAt: string | null;
  waitingForWorkers?: ReadonlyArray<string>;
}

export type AgentGroup =
  | { kind: "swarm"; coordinator: AgentCard; workers: AgentCard[] }
  | { kind: "coordinator"; agent: AgentCard }
  | { kind: "solo"; agent: AgentCard };

export interface ProviderDriverRef {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
}

interface AgentGroupsOptions {
  readonly providersByEnvironment?: ReadonlyMap<EnvironmentId, ReadonlyArray<ProviderDriverRef>>;
  readonly resolve?: MessageResolver;
}

type AgentStepKind = "command" | "alert" | "thinking" | "waiting" | "tool" | "failed";

export interface AgentStep {
  readonly text: string;
  readonly detail?: string;
  readonly detailMono?: boolean;
  readonly kind: AgentStepKind;
  readonly key: string;
}

export interface AgentTokenStats {
  readonly usedTokens: number;
  readonly maxTokens: number | null;
  readonly usedPercentage: number | null;
  readonly outputTokens: number | null;
}

interface AgentLiveSummary {
  readonly step: AgentStep | null;
  readonly tokens: AgentTokenStats | null;
  readonly stepCount: number;
  readonly stepCountPartial: boolean;
}

type AgentPresence = "entering" | "seated" | "leaving" | "away";
type LeavingStage = "finishing" | "walking";

export interface RoomOccupant {
  readonly card: AgentCard;
  readonly role: "coordinator" | "worker" | "solo";
  /** -1 for a swarm room's own coordinator table; 0+ for a seat in the grid. */
  readonly seatIndex: number;
  readonly presence: AgentPresence;
  readonly leavingStage?: LeavingStage;
  readonly staggerIndex: number;
  readonly enterDelayMs: number;
}

export interface OfficeRoomState {
  readonly roomId: string;
  readonly kind: "swarm" | "coordinators" | "solo";
  readonly title: string;
  readonly chatTitle?: string;
  readonly coordinator: RoomOccupant | null;
  readonly seats: ReadonlyArray<RoomOccupant | null>;
  readonly finished: ReadonlyArray<AgentCard>;
  readonly vanishing: boolean;
  readonly compact: boolean;
}

export interface OfficeRoomsState {
  readonly pageOpenedAtMs: number;
  readonly rooms: ReadonlyArray<OfficeRoomState>;
}

export const SOLO_ROOM_ID = "solo";
export const COORDINATORS_ROOM_ID = "coordinators";
export const MIN_ROOM_SEATS = 4;
export const MAX_LIVE_AGENT_PROJECTIONS = 16;
const ENTER_STAGGER_MS = 350;
export const MAX_TOTAL_ENTER_STAGGER_MS = 2_000;
const COMPACT_ENTER_SEATS = 9;
const COMPACT_EXIT_SEATS = 6;

const SWARM_WORKER_TITLE_RE = /^Swarm:\s*@([a-z0-9][a-z0-9_-]*)$/i;
const MAX_DOING_CHARS = 240;

const REQUEST_KIND_LABELS: Record<OrchestrationV2PendingRuntimeRequestSummary["kind"], string> = {
  command: msg("Needs approval to run a command"),
  "file-read": msg("Needs approval to read a file"),
  "file-change": msg("Needs approval to edit files"),
  "mcp-elicitation": msg("Needs input for a tool request"),
  permission: msg("Needs permission to continue"),
  dynamic_tool_call: msg("Needs approval for a tool call"),
  user_input: msg("Waiting for your answer"),
  auth_refresh: msg("Needs sign-in to continue"),
};

const LABEL_COORDINATORS = msg("Coordinators");
const LABEL_NEEDS_APPROVAL = msg("Needs approval");
const LABEL_WAITING_FOR_INPUT = msg("Waiting for input");
const LABEL_PREPARING = msg("Preparing workspace");
const LABEL_STARTING = msg("Starting run");
const LABEL_WORKING = msg("Working");
const LABEL_THINKING = msg("Thinking…");
const LABEL_QUEUED = msg("Queued");
const LABEL_WAITING = msg("Waiting");
const LABEL_WAITING_ON_WORKERS = msg("Waiting for swarm workers");
const LABEL_FAILED = msg("Run failed");
const LABEL_DONE = msg("Done");
const LABEL_RUNNING_SUBAGENT = msg("Running subagent");
const LABEL_CREATED_THREAD = msg("Created thread");

const waitingForWorkersMsg = (workers: string) => msg`Waiting for ${{ workers }}`;

function collapseToSingleLine(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_DOING_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_DOING_CHARS - 1).trimEnd()}…`;
}

function effectiveShellStatus(shell: EnvironmentThreadShell) {
  return shell.runtime?.status ?? shell.source.activityRunStatus ?? shell.source.status;
}

function isParkedOnBackgroundWork(shell: EnvironmentThreadShell): boolean {
  return (
    backgroundWorkHoldsCompletion(shell.pendingBackgroundTasks) && shell.source.status !== "failed"
  );
}

function hasPendingRequest(shell: EnvironmentThreadShell): boolean {
  return (
    shell.source.pendingRuntimeRequest !== null ||
    shell.hasPendingApprovals ||
    shell.hasPendingUserInput
  );
}

function isActiveStatus(status: string): boolean {
  return (
    status === "running" ||
    status === "starting" ||
    status === "preparing" ||
    status === "queued" ||
    status === "waiting"
  );
}

export function isAgentMoodActive(mood: AgentMood): boolean {
  return mood === "working" || mood === "waiting" || mood === "needsInput";
}

function isOccupantSubscribable(occupant: RoomOccupant): boolean {
  return occupant.presence !== "leaving" && isAgentMoodActive(occupant.card.mood);
}

export function countRoomActiveOccupants(room: OfficeRoomState): {
  readonly active: number;
  readonly total: number;
} {
  let active = 0;
  let total = room.finished.length;
  if (room.coordinator !== null) {
    total += 1;
    if (room.coordinator.presence !== "leaving" && isAgentMoodActive(room.coordinator.card.mood)) {
      active += 1;
    }
  }
  for (const seat of room.seats) {
    if (seat === null) continue;
    total += 1;
    if (seat.presence !== "leaving" && isAgentMoodActive(seat.card.mood)) {
      active += 1;
    }
  }
  return { active, total };
}

export function selectLiveProjectionKeysFromRooms(
  rooms: ReadonlyArray<OfficeRoomState>,
  limit = MAX_LIVE_AGENT_PROJECTIONS,
): ReadonlySet<string> {
  const activeCards: Array<AgentCard> = [];
  for (const room of rooms) {
    if (room.coordinator !== null && isOccupantSubscribable(room.coordinator)) {
      activeCards.push(room.coordinator.card);
    }
    for (const seat of room.seats) {
      if (seat !== null && isOccupantSubscribable(seat)) {
        activeCards.push(seat.card);
      }
    }
  }
  activeCards.sort((left, right) => {
    if (left.updatedAt === right.updatedAt) return left.threadKey.localeCompare(right.threadKey);
    return right.updatedAt.localeCompare(left.updatedAt);
  });
  return new Set(activeCards.slice(0, Math.max(0, limit)).map((card) => card.threadKey));
}

function startedAfterPageOpen(
  card: Pick<AgentCard, "activityStartedAt" | "updatedAt">,
  pageOpenedAtMs: number,
): boolean {
  const activityMs = card.activityStartedAt ? Date.parse(card.activityStartedAt) : Number.NaN;
  if (Number.isFinite(activityMs)) return activityMs > pageOpenedAtMs;
  const updatedMs = Date.parse(card.updatedAt);
  return Number.isFinite(updatedMs) && updatedMs > pageOpenedAtMs;
}

function computeEnterStaggerDelayMs(staggerIndex: number, batchSize: number): number {
  if (staggerIndex <= 0) return 0;
  const maxIndex = Math.max(staggerIndex, batchSize - 1);
  const stepMs =
    maxIndex * ENTER_STAGGER_MS <= MAX_TOTAL_ENTER_STAGGER_MS
      ? ENTER_STAGGER_MS
      : MAX_TOTAL_ENTER_STAGGER_MS / maxIndex;
  return Math.round(staggerIndex * stepMs);
}

function isOccupantWalking(occupant: RoomOccupant): boolean {
  return (
    occupant.presence === "entering" ||
    (occupant.presence === "leaving" && occupant.leavingStage === "walking")
  );
}

function roomHasWalkingOccupant(
  coordinator: RoomOccupant | null,
  seats: ReadonlyArray<RoomOccupant | null>,
): boolean {
  if (coordinator !== null && isOccupantWalking(coordinator)) return true;
  return seats.some((seat) => seat !== null && isOccupantWalking(seat));
}

function countOccupiedSeats(seats: ReadonlyArray<RoomOccupant | null>): number {
  let count = 0;
  for (const seat of seats) {
    if (seat !== null) count += 1;
  }
  return count;
}

function deriveRoomCompact(prevCompact: boolean, occupiedSeats: number, walking: boolean): boolean {
  if (occupiedSeats >= COMPACT_ENTER_SEATS) return true;
  if (prevCompact && (occupiedSeats > COMPACT_EXIT_SEATS || walking)) return true;
  return false;
}

/**
 * Keeps tables = max(MIN_ROOM_SEATS, occupied seats), or just the occupied ones in the coordinators
 * room, relocating only occupants past the target bound into the earliest free slots so existing
 * seats barely shift. Never removes seats while anyone in the room is walking (walks target measured
 * seat rects).
 */
function compactSeats(
  seats: ReadonlyArray<RoomOccupant | null>,
  allowShrink: boolean,
  kind: OfficeRoomState["kind"],
): Array<RoomOccupant | null> {
  const minSeats = kind === "coordinators" ? 0 : MIN_ROOM_SEATS;
  const result: Array<RoomOccupant | null> = [...seats];
  if (!allowShrink) {
    while (result.length < minSeats) {
      result.push(null);
    }
    return result;
  }

  const targetLen = Math.max(minSeats, countOccupiedSeats(result));
  if (result.length <= targetLen) {
    while (result.length < targetLen) {
      result.push(null);
    }
    return result;
  }

  const next = result.slice(0, targetLen);
  for (let index = targetLen; index < result.length; index += 1) {
    const occupant = result[index];
    if (!occupant) continue;
    const freeIndex = next.indexOf(null);
    if (freeIndex === -1) break;
    next[freeIndex] = { ...occupant, seatIndex: freeIndex };
  }
  return next;
}

function applyEnterBatchDelays(
  coordinator: RoomOccupant | null,
  seats: Array<RoomOccupant | null>,
  newEnterKeys: ReadonlySet<string>,
  batchSize: number,
): { readonly coordinator: RoomOccupant | null; readonly seats: Array<RoomOccupant | null> } {
  if (batchSize === 0) return { coordinator, seats };
  const nextCoordinator =
    coordinator !== null && newEnterKeys.has(coordinator.card.threadKey)
      ? {
          ...coordinator,
          enterDelayMs: computeEnterStaggerDelayMs(coordinator.staggerIndex, batchSize),
        }
      : coordinator;
  const nextSeats = seats.map((seat) =>
    seat !== null && newEnterKeys.has(seat.card.threadKey)
      ? { ...seat, enterDelayMs: computeEnterStaggerDelayMs(seat.staggerIndex, batchSize) }
      : seat,
  );
  return { coordinator: nextCoordinator, seats: nextSeats };
}

function roomHasAnyOccupants(room: OfficeRoomState): boolean {
  return room.coordinator !== null || room.seats.some((seat) => seat !== null);
}

function transitionToLeaving(occupant: RoomOccupant, doneCard?: AgentCard): RoomOccupant {
  const nextCard = doneCard ?? { ...occupant.card, mood: "done" };
  if (occupant.presence === "entering") {
    // Finish walking to the desk first; completeAgentEnter transitions it into finishing.
    return {
      ...occupant,
      card: nextCard,
    };
  }
  if (occupant.presence === "leaving") {
    return doneCard ? { ...occupant, card: doneCard } : occupant;
  }
  return {
    ...occupant,
    card: nextCard,
    presence: "leaving",
    leavingStage: "finishing",
    staggerIndex: 0,
    enterDelayMs: 0,
  };
}

function resumeOccupantWithCard(occupant: RoomOccupant, card: AgentCard): RoomOccupant {
  if (occupant.presence === "leaving") {
    // Still at desk during the 1.5s green check -> sit right back down;
    // already walking toward the door -> turn back to the same seat.
    const nextPresence: AgentPresence = occupant.leavingStage === "walking" ? "entering" : "seated";
    return {
      card,
      role: occupant.role,
      seatIndex: occupant.seatIndex,
      presence: nextPresence,
      staggerIndex: 0,
      enterDelayMs: 0,
    };
  }
  return {
    ...occupant,
    card,
  };
}

export function createInitialOfficeRoomsState(pageOpenedAtMs: number): OfficeRoomsState {
  return {
    pageOpenedAtMs,
    rooms: [],
  };
}

function movedToAnotherRoom(
  threadKey: string,
  currentRoomId: string,
  nextActiveRoomByAgent: ReadonlyMap<string, string>,
): boolean {
  const targetRoomId = nextActiveRoomByAgent.get(threadKey);
  return targetRoomId !== undefined && targetRoomId !== currentRoomId;
}

function resolveMissingOccupant(
  occupant: RoomOccupant,
  shellByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  resolve: MessageResolver,
  reducedMotion: boolean,
): RoomOccupant | null {
  const shell = shellByKey.get(occupant.card.threadKey);
  if (shell && shell.archivedAt === null && shell.deletedAt === null) {
    if (deriveAgentMood(shell) === "failed") {
      // Failed runs drop out of active groups, so keep them seated with red screen and error text.
      const failedCard: AgentCard = {
        ...occupant.card,
        mood: "failed",
        doing: resolveDoing(shell, "failed", resolve, false),
        activityTick: shell.itemCount,
        updatedAt: shell.updatedAt,
      };
      if (!reducedMotion && occupant.presence === "entering") {
        return { ...occupant, card: failedCard };
      }
      return {
        card: failedCard,
        role: occupant.role,
        seatIndex: occupant.seatIndex,
        presence: "seated",
        staggerIndex: 0,
        enterDelayMs: 0,
      };
    }
  }
  if (reducedMotion) return null;
  return transitionToLeaving(occupant);
}

export function reconcileOfficeRooms(
  prev: OfficeRoomsState,
  groups: ReadonlyArray<AgentGroup>,
  options: {
    readonly reducedMotion: boolean;
    readonly soloTitle: string;
    readonly shells?: ReadonlyArray<EnvironmentThreadShell>;
    readonly resolve?: MessageResolver;
  },
): OfficeRoomsState {
  const resolve = options.resolve ?? mSource;
  const shellByKey = new Map<string, EnvironmentThreadShell>();
  if (options.shells) {
    for (const shell of options.shells) {
      shellByKey.set(
        scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id }),
        shell,
      );
    }
  }

  const prevById = new Map<string, OfficeRoomState>(prev.rooms.map((room) => [room.roomId, room]));
  const activeRoomIds = new Set<string>();
  const nextActiveRoomByAgent = new Map<string, string>();
  for (const group of groups) {
    if (group.kind === "swarm") {
      const roomId = group.coordinator.threadKey;
      nextActiveRoomByAgent.set(group.coordinator.threadKey, roomId);
      for (const worker of group.workers) {
        nextActiveRoomByAgent.set(worker.threadKey, roomId);
      }
    } else if (group.agent.mood !== "done") {
      nextActiveRoomByAgent.set(
        group.agent.threadKey,
        group.kind === "coordinator" ? COORDINATORS_ROOM_ID : SOLO_ROOM_ID,
      );
    }
  }
  const nextRoomsById = new Map<string, OfficeRoomState>();
  const newRoomOrder: Array<string> = [];
  const coordinatorCards: Array<AgentCard> = [];
  const soloCards: Array<AgentCard> = [];

  for (const group of groups) {
    if (group.kind !== "swarm") {
      (group.kind === "solo" ? soloCards : coordinatorCards).push(group.agent);
      continue;
    }

    const roomId = group.coordinator.threadKey;
    activeRoomIds.add(roomId);
    const prevRoom = prevById.get(roomId) ?? null;
    if (prevRoom === null) newRoomOrder.push(roomId);
    let enterStagger = 0;
    const newEnterKeys = new Set<string>();

    // Reconcile coordinator at its executive table (seatIndex = -1).
    let nextCoordinator: RoomOccupant | null;
    const prevCoord = prevRoom?.coordinator ?? null;
    if (group.coordinator.mood === "done") {
      if (
        options.reducedMotion ||
        prevCoord === null ||
        movedToAnotherRoom(prevCoord.card.threadKey, roomId, nextActiveRoomByAgent)
      ) {
        nextCoordinator = null;
      } else {
        nextCoordinator = transitionToLeaving(prevCoord, group.coordinator);
      }
    } else if (prevCoord !== null) {
      nextCoordinator = options.reducedMotion
        ? {
            ...prevCoord,
            card: group.coordinator,
            presence: "seated",
            staggerIndex: 0,
            enterDelayMs: 0,
          }
        : resumeOccupantWithCard(prevCoord, group.coordinator);
    } else {
      const shouldWalkIn =
        !options.reducedMotion && startedAfterPageOpen(group.coordinator, prev.pageOpenedAtMs);
      if (shouldWalkIn) newEnterKeys.add(group.coordinator.threadKey);
      nextCoordinator = {
        card: group.coordinator,
        role: "coordinator",
        seatIndex: -1,
        presence: shouldWalkIn ? "entering" : "seated",
        staggerIndex: shouldWalkIn ? enterStagger++ : 0,
        enterDelayMs: 0,
      };
    }

    // Separate workers: active + failed stay seated; done workers either exit or sit in Finished.
    const seatWorthyByKey = new Map<string, AgentCard>();
    const doneByKey = new Map<string, AgentCard>();
    for (const worker of group.workers) {
      if (worker.mood === "done") doneByKey.set(worker.threadKey, worker);
      else seatWorthyByKey.set(worker.threadKey, worker);
    }

    const prevFinishedKeys = new Set((prevRoom?.finished ?? []).map((card) => card.threadKey));
    const placedKeys = new Set<string>();
    const seats: Array<RoomOccupant | null> = [...(prevRoom?.seats ?? [])];

    for (let index = 0; index < seats.length; index += 1) {
      const occupant = seats[index];
      if (!occupant) continue;
      const key = occupant.card.threadKey;
      const activeCard = seatWorthyByKey.get(key);
      if (activeCard) {
        placedKeys.add(key);
        seats[index] = options.reducedMotion
          ? {
              card: activeCard,
              role: "worker",
              seatIndex: index,
              presence: "seated",
              staggerIndex: 0,
              enterDelayMs: 0,
            }
          : resumeOccupantWithCard(occupant, activeCard);
        continue;
      }
      const doneCard = doneByKey.get(key);
      // Workers dropped entirely from the swarm (e.g. old failed workers after a restart) or moved
      // to another room clear immediately without playing a finish walk-out into Finished.
      if (
        options.reducedMotion ||
        doneCard === undefined ||
        movedToAnotherRoom(key, roomId, nextActiveRoomByAgent)
      ) {
        seats[index] = null;
      } else {
        seats[index] = transitionToLeaving(occupant, doneCard);
      }
    }

    for (const worker of group.workers) {
      if (worker.mood === "done" || placedKeys.has(worker.threadKey)) continue;
      let freeIndex = seats.indexOf(null);
      if (freeIndex === -1) {
        freeIndex = seats.length;
        seats.push(null);
      }
      const wasFinished = prevFinishedKeys.has(worker.threadKey);
      const shouldWalkIn =
        !options.reducedMotion &&
        (wasFinished || startedAfterPageOpen(worker, prev.pageOpenedAtMs));
      if (shouldWalkIn) newEnterKeys.add(worker.threadKey);
      seats[freeIndex] = {
        card: worker,
        role: "worker",
        seatIndex: freeIndex,
        presence: shouldWalkIn ? "entering" : "seated",
        staggerIndex: shouldWalkIn ? enterStagger++ : 0,
        enterDelayMs: 0,
      };
    }

    const withDelays = applyEnterBatchDelays(nextCoordinator, seats, newEnterKeys, enterStagger);
    const walking = roomHasWalkingOccupant(withDelays.coordinator, withDelays.seats);
    const compactedSeats = compactSeats(withDelays.seats, !walking, "swarm");
    const seatedKeys = new Set<string>();
    for (const seat of compactedSeats) {
      if (seat !== null) seatedKeys.add(seat.card.threadKey);
    }
    const finished = group.workers.filter(
      (worker) => worker.mood === "done" && !seatedKeys.has(worker.threadKey),
    );

    nextRoomsById.set(roomId, {
      roomId,
      kind: "swarm",
      title: group.coordinator.projectName.trim() || group.coordinator.title,
      chatTitle: group.coordinator.title,
      coordinator: withDelays.coordinator,
      seats: compactedSeats,
      finished,
      vanishing: false,
      compact: deriveRoomCompact(
        prevRoom?.compact ?? false,
        countOccupiedSeats(compactedSeats),
        walking,
      ),
    });
  }

  const reconcileSharedRoom = (
    room: Pick<OfficeRoomState, "roomId" | "title"> & { readonly kind: "solo" | "coordinators" },
    role: "solo" | "coordinator",
    cards: ReadonlyArray<AgentCard>,
  ): void => {
    if (cards.length === 0) return;
    const { roomId } = room;
    activeRoomIds.add(roomId);
    const prevRoom = prevById.get(roomId) ?? null;
    const cardByKey = new Map(cards.map((card) => [card.threadKey, card]));
    const placedKeys = new Set<string>();
    const seats: Array<RoomOccupant | null> = [...(prevRoom?.seats ?? [])];
    let enterStagger = 0;
    const newEnterKeys = new Set<string>();

    for (let index = 0; index < seats.length; index += 1) {
      const occupant = seats[index];
      if (!occupant) continue;
      const key = occupant.card.threadKey;
      const liveCard = cardByKey.get(key);
      if (liveCard && liveCard.mood !== "done") {
        placedKeys.add(key);
        seats[index] = options.reducedMotion
          ? {
              card: liveCard,
              role,
              seatIndex: index,
              presence: "seated",
              staggerIndex: 0,
              enterDelayMs: 0,
            }
          : resumeOccupantWithCard(occupant, liveCard);
      } else if (movedToAnotherRoom(key, roomId, nextActiveRoomByAgent)) {
        seats[index] = null;
      } else {
        seats[index] = resolveMissingOccupant(occupant, shellByKey, resolve, options.reducedMotion);
      }
    }

    for (const card of cards) {
      if (card.mood === "done" || placedKeys.has(card.threadKey)) continue;
      let freeIndex = seats.indexOf(null);
      if (freeIndex === -1) {
        freeIndex = seats.length;
        seats.push(null);
      }
      const shouldWalkIn =
        !options.reducedMotion && startedAfterPageOpen(card, prev.pageOpenedAtMs);
      if (shouldWalkIn) newEnterKeys.add(card.threadKey);
      seats[freeIndex] = {
        card,
        role,
        seatIndex: freeIndex,
        presence: shouldWalkIn ? "entering" : "seated",
        staggerIndex: shouldWalkIn ? enterStagger++ : 0,
        enterDelayMs: 0,
      };
    }

    const withDelays = applyEnterBatchDelays(null, seats, newEnterKeys, enterStagger);
    const walking = roomHasWalkingOccupant(null, withDelays.seats);
    const compactedSeats = compactSeats(withDelays.seats, !walking, room.kind);

    nextRoomsById.set(roomId, {
      ...room,
      coordinator: null,
      seats: compactedSeats,
      finished: [],
      vanishing: false,
      compact: deriveRoomCompact(
        prevRoom?.compact ?? false,
        countOccupiedSeats(compactedSeats),
        walking,
      ),
    });
  };
  reconcileSharedRoom(
    { roomId: COORDINATORS_ROOM_ID, kind: "coordinators", title: resolve(LABEL_COORDINATORS) },
    "coordinator",
    coordinatorCards,
  );
  reconcileSharedRoom(
    { roomId: SOLO_ROOM_ID, kind: "solo", title: options.soloTitle },
    "solo",
    soloCards,
  );

  // Retain vanished rooms in place while any occupant is still leaving or seated in a failed state.
  const vanishedById = new Map<string, OfficeRoomState>();
  for (const prevRoom of prev.rooms) {
    if (activeRoomIds.has(prevRoom.roomId)) continue;
    // A swarm room's id is its coordinator's key. Once that coordinator sits in another room, its
    // old workers were dropped, so they clear without a walk-out, as in a room that stays.
    if (movedToAnotherRoom(prevRoom.roomId, prevRoom.roomId, nextActiveRoomByAgent)) continue;
    const nextCoordinator =
      prevRoom.coordinator !== null &&
      !movedToAnotherRoom(
        prevRoom.coordinator.card.threadKey,
        prevRoom.roomId,
        nextActiveRoomByAgent,
      )
        ? resolveMissingOccupant(prevRoom.coordinator, shellByKey, resolve, options.reducedMotion)
        : null;
    const rawSeats = prevRoom.seats.map((seat) =>
      seat !== null &&
      !movedToAnotherRoom(seat.card.threadKey, prevRoom.roomId, nextActiveRoomByAgent)
        ? resolveMissingOccupant(seat, shellByKey, resolve, options.reducedMotion)
        : null,
    );
    const walking = roomHasWalkingOccupant(nextCoordinator, rawSeats);
    const nextSeats = compactSeats(rawSeats, !walking, prevRoom.kind);
    const vanished: OfficeRoomState = {
      ...prevRoom,
      coordinator: nextCoordinator,
      seats: nextSeats,
      vanishing: true,
      compact: deriveRoomCompact(prevRoom.compact, countOccupiedSeats(nextSeats), walking),
    };
    if (roomHasAnyOccupants(vanished)) {
      vanishedById.set(prevRoom.roomId, vanished);
    }
  }

  // Keep existing and vanishing rooms in their previous positions so leaving rooms never jump.
  const nextRooms: Array<OfficeRoomState> = [];
  const placedRoomIds = new Set<string>();
  if (!prevById.has(COORDINATORS_ROOM_ID)) newRoomOrder.push(COORDINATORS_ROOM_ID);
  for (const roomId of newRoomOrder) {
    const room = nextRoomsById.get(roomId);
    if (room) {
      nextRooms.push(room);
      placedRoomIds.add(roomId);
    }
  }
  for (const prevRoom of prev.rooms) {
    const nextRoom = nextRoomsById.get(prevRoom.roomId) ?? vanishedById.get(prevRoom.roomId);
    if (nextRoom && !placedRoomIds.has(nextRoom.roomId)) {
      nextRooms.push(nextRoom);
      placedRoomIds.add(nextRoom.roomId);
    }
  }
  const nextSoloRoom = nextRoomsById.get(SOLO_ROOM_ID);
  if (nextSoloRoom && !placedRoomIds.has(SOLO_ROOM_ID)) {
    nextRooms.push(nextSoloRoom);
  }

  return {
    pageOpenedAtMs: prev.pageOpenedAtMs,
    rooms: nextRooms,
  };
}

function settleEnteredOccupant(occupant: RoomOccupant): RoomOccupant {
  if (occupant.card.mood === "done") {
    return {
      ...occupant,
      presence: "leaving",
      leavingStage: "finishing",
      staggerIndex: 0,
      enterDelayMs: 0,
    };
  }
  return {
    ...occupant,
    presence: "seated",
    staggerIndex: 0,
    enterDelayMs: 0,
  };
}

export function completeAgentEnter(
  state: OfficeRoomsState,
  roomId: string,
  threadKey: string,
): OfficeRoomsState {
  let changed = false;
  const rooms = state.rooms.map((room) => {
    if (room.roomId !== roomId) return room;
    let coordinator = room.coordinator;
    if (coordinator?.card.threadKey === threadKey && coordinator.presence === "entering") {
      changed = true;
      coordinator = settleEnteredOccupant(coordinator);
    }
    const rawSeats = room.seats.map((seat) => {
      if (seat?.card.threadKey === threadKey && seat.presence === "entering") {
        changed = true;
        return settleEnteredOccupant(seat);
      }
      return seat;
    });
    if (!changed) return room;
    const walking = roomHasWalkingOccupant(coordinator, rawSeats);
    const seats = compactSeats(rawSeats, !walking, room.kind);
    return {
      ...room,
      coordinator,
      seats,
      compact: deriveRoomCompact(room.compact, countOccupiedSeats(seats), walking),
    };
  });
  return changed ? { ...state, rooms } : state;
}

export function advanceAgentLeavingToWalking(
  state: OfficeRoomsState,
  roomId: string,
  threadKey: string,
): OfficeRoomsState {
  let changed = false;
  const rooms = state.rooms.map((room) => {
    if (room.roomId !== roomId) return room;
    let coordinator = room.coordinator;
    if (
      coordinator?.card.threadKey === threadKey &&
      coordinator.presence === "leaving" &&
      coordinator.leavingStage === "finishing"
    ) {
      changed = true;
      coordinator = { ...coordinator, leavingStage: "walking" };
    }
    const seats = room.seats.map((seat) => {
      if (
        seat?.card.threadKey === threadKey &&
        seat.presence === "leaving" &&
        seat.leavingStage === "finishing"
      ) {
        changed = true;
        return { ...seat, leavingStage: "walking" as const };
      }
      return seat;
    });
    return changed ? { ...room, coordinator, seats } : room;
  });
  return changed ? { ...state, rooms } : state;
}

export function completeAgentExit(
  state: OfficeRoomsState,
  roomId: string,
  threadKey: string,
): OfficeRoomsState {
  let changed = false;
  const rooms: Array<OfficeRoomState> = [];
  for (const room of state.rooms) {
    if (room.roomId !== roomId) {
      rooms.push(room);
      continue;
    }
    let coordinator = room.coordinator;
    if (coordinator?.card.threadKey === threadKey && coordinator.presence === "leaving") {
      changed = true;
      coordinator = null;
    }
    let exitedWorker: AgentCard | null = null;
    const rawSeats = room.seats.map((seat) => {
      if (seat?.card.threadKey === threadKey && seat.presence === "leaving") {
        changed = true;
        if (seat.role === "worker") {
          exitedWorker = { ...seat.card, mood: "done" };
        }
        return null;
      }
      return seat;
    });
    const walking = roomHasWalkingOccupant(coordinator, rawSeats);
    const seats = compactSeats(rawSeats, !walking, room.kind);
    const finished =
      exitedWorker !== null &&
      !room.vanishing &&
      !room.finished.some((card) => card.threadKey === exitedWorker!.threadKey)
        ? [...room.finished, exitedWorker]
        : room.finished;
    const nextRoom: OfficeRoomState = {
      ...room,
      coordinator,
      seats,
      finished,
      compact: deriveRoomCompact(room.compact, countOccupiedSeats(seats), walking),
    };
    if (!nextRoom.vanishing || roomHasAnyOccupants(nextRoom)) {
      rooms.push(nextRoom);
    } else {
      changed = true;
    }
  }
  return changed ? { ...state, rooms } : state;
}

function isAgentShellActive(shell: EnvironmentThreadShell): boolean {
  if (shell.archivedAt !== null || shell.deletedAt !== null) return false;
  if (hasPendingRequest(shell)) return true;
  if (isActiveStatus(effectiveShellStatus(shell))) return true;
  if (isParkedOnBackgroundWork(shell)) return true;
  return false;
}

function resolveProviderSkin(driver: string | null | undefined): ProviderSkin {
  switch (driver) {
    case "claudeAgent":
      return "claude";
    case "codex":
      return "codex";
    case "antigravity":
      return "antigravity";
    default:
      return "other";
  }
}

function deriveAgentMood(
  shell: EnvironmentThreadShell,
  options?: { readonly waitingOnWorkers?: boolean },
): AgentMood {
  if (hasPendingRequest(shell)) return "needsInput";
  const status = effectiveShellStatus(shell);
  const running = status === "running" || status === "starting" || status === "preparing";
  const errorClass = shell.runtime?.lastErrorClass ?? shell.source.lastErrorClass ?? null;
  // A worker resumed after a usage-limit failover keeps its last error while it runs again.
  if (status === "failed" || (errorClass !== null && !running)) return "failed";
  if (
    status === "queued" ||
    status === "waiting" ||
    shell.blockedOnThreadWait === true ||
    isParkedOnBackgroundWork(shell)
  ) {
    return "waiting";
  }
  if (running) return "working";
  if (options?.waitingOnWorkers === true) return "waiting";
  return "done";
}

function extractSwarmMemberName(title: string): string | undefined {
  const match = SWARM_WORKER_TITLE_RE.exec(title.trim());
  return match?.[1];
}

export function formatWorktreeFolderName(worktreePath: string | null): string | null {
  if (!worktreePath) return null;
  const trimmed = worktreePath.replace(/[\\/]+$/, "");
  if (!trimmed) return null;
  const segments = trimmed.split(/[\\/]/);
  const leaf = segments.at(-1);
  return leaf && leaf.length > 0 ? leaf : null;
}

export function formatAgentElapsed(startedAt: string | null, nowMs: number): string | null {
  if (!startedAt) return null;
  const startedMs = Date.parse(startedAt);
  if (!Number.isFinite(startedMs) || !Number.isFinite(nowMs)) return null;
  const elapsedMs = Math.max(0, nowMs - startedMs);
  const totalMinutes = Math.floor(elapsedMs / 60_000);
  if (totalMinutes < 1) return "<1m";
  if (totalMinutes < 60) return `${totalMinutes}m`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

function resolveText(resolve: MessageResolver, message: Parameters<MessageResolver>[0]): string {
  const resolved = resolve(message);
  if (typeof resolved === "string") return resolved;
  return typeof message === "string" ? message : "";
}

function resolveDoing(
  shell: EnvironmentThreadShell,
  mood: AgentMood,
  resolve: MessageResolver,
  waitingOnWorkers: boolean,
): string {
  const request = shell.source.pendingRuntimeRequest;
  if (request !== null) {
    return resolveText(resolve, REQUEST_KIND_LABELS[request.kind]);
  }
  if (shell.hasPendingApprovals) return resolveText(resolve, LABEL_NEEDS_APPROVAL);
  if (shell.hasPendingUserInput) return resolveText(resolve, LABEL_WAITING_FOR_INPUT);

  const latestText = shell.source.latestVisibleMessage?.text;
  if (latestText) {
    const singleLine = collapseToSingleLine(latestText);
    if (singleLine.length > 0) return singleLine;
  }

  if (mood === "failed") {
    const err = shell.runtime?.lastError ?? shell.source.lastError ?? null;
    if (err) {
      const singleLine = collapseToSingleLine(err);
      if (singleLine.length > 0) return singleLine;
    }
    return resolveText(resolve, LABEL_FAILED);
  }

  const status = effectiveShellStatus(shell);
  if (mood === "working") {
    if (status === "preparing") return resolveText(resolve, LABEL_PREPARING);
    if (status === "starting") return resolveText(resolve, LABEL_STARTING);
    return resolveText(resolve, LABEL_WORKING);
  }
  if (mood === "waiting") {
    if (status === "queued") return resolveText(resolve, LABEL_QUEUED);
    if (waitingOnWorkers) return resolveText(resolve, LABEL_WAITING_ON_WORKERS);
    return resolveText(resolve, LABEL_WAITING);
  }
  if (mood === "needsInput") return resolveText(resolve, LABEL_WAITING_FOR_INPUT);
  return resolveText(resolve, LABEL_DONE);
}

function buildDriverLookup(
  providersByEnvironment: AgentGroupsOptions["providersByEnvironment"],
): Map<string, ProviderDriverKind> {
  const lookup = new Map<string, ProviderDriverKind>();
  if (!providersByEnvironment) return lookup;
  for (const [environmentId, providers] of providersByEnvironment) {
    for (const provider of providers) {
      lookup.set(`${environmentId}:${provider.instanceId}`, provider.driver);
    }
  }
  return lookup;
}

function buildProjectLookup(
  projects: ReadonlyArray<EnvironmentProject>,
): Map<string, EnvironmentProject> {
  const lookup = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    lookup.set(`${project.environmentId}:${project.id}`, project);
  }
  return lookup;
}

function toAgentCard(
  shell: EnvironmentThreadShell,
  projectLookup: ReadonlyMap<string, EnvironmentProject>,
  driverLookup: ReadonlyMap<string, ProviderDriverKind>,
  resolve: MessageResolver,
  options: {
    readonly isSwarmWorker: boolean;
    readonly waitingOnWorkers: boolean;
    readonly waitingForWorkers?: ReadonlyArray<string>;
  },
): AgentCard {
  const threadKey = scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id });
  const driver =
    driverLookup.get(`${shell.environmentId}:${shell.providerInstanceId}`) ??
    shell.latestRun?.providerStarting?.driver ??
    shell.providerInstanceId;
  const mood = deriveAgentMood(shell, { waitingOnWorkers: options.waitingOnWorkers });
  const project = projectLookup.get(`${shell.environmentId}:${shell.projectId}`);
  const memberName = options.isSwarmWorker ? extractSwarmMemberName(shell.title) : undefined;
  const waitingForWorkers =
    options.waitingForWorkers && options.waitingForWorkers.length > 0
      ? options.waitingForWorkers
      : undefined;
  return {
    threadKey,
    title: shell.title,
    ...(memberName !== undefined ? { memberName } : {}),
    skin: resolveProviderSkin(driver),
    model: shell.modelSelection.model,
    mood,
    projectName: project?.title ?? "",
    branch: shell.branch,
    worktreePath: shell.worktreePath,
    doing: resolveDoing(shell, mood, resolve, options.waitingOnWorkers),
    activityTick: shell.itemCount,
    updatedAt: shell.updatedAt,
    activityStartedAt: shell.runtime?.activityStartedAt ?? null,
    ...(waitingForWorkers !== undefined ? { waitingForWorkers } : {}),
  };
}

function compareCreatedDesc(left: EnvironmentThreadShell, right: EnvironmentThreadShell): number {
  if (left.createdAt === right.createdAt) return left.id.localeCompare(right.id);
  return right.createdAt.localeCompare(left.createdAt);
}

function coordinatorWorkerCutoffMs(shell: EnvironmentThreadShell): number | null {
  const iso = shell.latestUserAuthoredMessageAt ?? shell.latestUserMessageAt;
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function workerCompletedAtMs(shell: EnvironmentThreadShell): number | null {
  const iso = shell.latestRun?.completedAt ?? null;
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function shouldIncludeSwarmWorker(
  workerShell: EnvironmentThreadShell,
  isWorkerActive: boolean,
  cutoffMs: number | null,
): boolean {
  if (isWorkerActive) return true;
  if (cutoffMs === null) return true;
  const completedMs = workerCompletedAtMs(workerShell);
  return completedMs !== null && completedMs >= cutoffMs;
}

export function toAgentGroups(
  shells: ReadonlyArray<EnvironmentThreadShell>,
  projects: ReadonlyArray<EnvironmentProject>,
  pmIndex: PmIndex,
  options?: AgentGroupsOptions,
): AgentGroup[] {
  const resolve = options?.resolve ?? mSource;
  const projectLookup = buildProjectLookup(projects);
  const driverLookup = buildDriverLookup(options?.providersByEnvironment);

  const shellsByKey = new Map<string, EnvironmentThreadShell>();
  const activeShellKeys = new Set<string>();
  for (const shell of shells) {
    if (shell.archivedAt !== null || shell.deletedAt !== null) continue;
    const key = scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id });
    shellsByKey.set(key, shell);
    if (isAgentShellActive(shell)) {
      activeShellKeys.add(key);
    }
  }

  const claimedKeys = new Set<string>();
  const swarmEntries: Array<{
    readonly coordinatorShell: EnvironmentThreadShell;
    readonly group: Extract<AgentGroup, { kind: "swarm" | "coordinator" }>;
  }> = [];

  for (const [coordinatorKey, workerIds] of pmIndex.swarmWorkersByCoordinator) {
    const coordinatorShell = shellsByKey.get(coordinatorKey);
    if (!coordinatorShell) continue;

    const cutoffMs = coordinatorWorkerCutoffMs(coordinatorShell);
    const workerShells: Array<EnvironmentThreadShell> = [];
    const allSwarmWorkerKeys: Array<string> = [];
    let anyWorkerActive = false;
    for (const workerId of workerIds) {
      const workerKey = scopedThreadKey({
        environmentId: coordinatorShell.environmentId,
        threadId: workerId,
      });
      allSwarmWorkerKeys.push(workerKey);
      const workerShell = shellsByKey.get(workerKey);
      if (!workerShell) continue;
      const workerActive = activeShellKeys.has(workerKey);
      if (!shouldIncludeSwarmWorker(workerShell, workerActive, cutoffMs)) continue;
      workerShells.push(workerShell);
      if (workerActive) {
        anyWorkerActive = true;
      }
    }

    const coordinatorActive = activeShellKeys.has(coordinatorKey);
    if (!coordinatorActive && !anyWorkerActive) continue;

    // Claim the coordinator and all of its historical workers so excluded workers never appear solo.
    claimedKeys.add(coordinatorKey);
    for (const workerKey of allSwarmWorkerKeys) {
      claimedKeys.add(workerKey);
    }

    const workerCards = workerShells.map((workerShell) =>
      toAgentCard(workerShell, projectLookup, driverLookup, resolve, {
        isSwarmWorker: true,
        waitingOnWorkers: false,
      }),
    );
    const activeWorkerLabels = workerCards
      .filter((worker) => isAgentMoodActive(worker.mood))
      .map((worker) => (worker.memberName ? `@${worker.memberName}` : worker.title));

    const waitingOnWorkers = !coordinatorActive && anyWorkerActive;
    const coordinatorCard = toAgentCard(coordinatorShell, projectLookup, driverLookup, resolve, {
      isSwarmWorker: false,
      waitingOnWorkers,
      ...(activeWorkerLabels.length > 0 ? { waitingForWorkers: activeWorkerLabels } : {}),
    });

    swarmEntries.push({
      coordinatorShell,
      group:
        workerCards.length === 0
          ? { kind: "coordinator", agent: coordinatorCard }
          : { kind: "swarm", coordinator: coordinatorCard, workers: workerCards },
    });
  }

  swarmEntries.sort((left, right) =>
    compareCreatedDesc(left.coordinatorShell, right.coordinatorShell),
  );

  const soloShells: Array<EnvironmentThreadShell> = [];
  for (const key of activeShellKeys) {
    if (claimedKeys.has(key)) continue;
    const shell = shellsByKey.get(key);
    if (shell) soloShells.push(shell);
  }
  soloShells.sort(compareCreatedDesc);

  const swarmWorkerKeySet = new Set(pmIndex.swarmWorkerKeys);
  const soloGroups: Array<Extract<AgentGroup, { kind: "solo" }>> = soloShells.map((shell) => {
    const key = scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id });
    return {
      kind: "solo",
      agent: toAgentCard(shell, projectLookup, driverLookup, resolve, {
        isSwarmWorker: swarmWorkerKeySet.has(key),
        waitingOnWorkers: false,
      }),
    };
  });

  return [...swarmEntries.map((entry) => entry.group), ...soloGroups];
}

type ToolTurnItem = Extract<
  ThreadStructureTurnItem,
  {
    readonly type:
      | "command_execution"
      | "file_change"
      | "file_search"
      | "web_search"
      | "dynamic_tool"
      | "subagent"
      | "thread_created";
  }
>;

function isToolTurnItem(item: ThreadStructureTurnItem): item is ToolTurnItem {
  switch (item.type) {
    case "command_execution":
    case "file_change":
    case "file_search":
    case "web_search":
    case "dynamic_tool":
    case "subagent":
    case "thread_created":
      return true;
    default:
      return false;
  }
}

function isTurnItemInProgress(status: OrchestrationV2TurnItemStatus): boolean {
  return status === "running" || status === "pending" || status === "waiting";
}

function toToolLifecycleStatus(status: OrchestrationV2TurnItemStatus): WorkLogToolLifecycleStatus {
  switch (status) {
    case "pending":
    case "running":
    case "waiting":
      return "inProgress";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "stopped";
    case "idle":
      return "idle";
  }
}

function shortFileLabel(filePath: string): string {
  const trimmed = filePath.replace(/[\\/]+$/, "").trim();
  if (!trimmed) return filePath;
  const segments = trimmed.split(/[\\/]/).filter(Boolean);
  if (segments.length <= 2) return trimmed;
  return segments.slice(-2).join("/");
}

function activeRunTurnItems(
  structure: ThreadStructure | null | undefined,
): ReadonlyArray<ThreadStructureTurnItem> {
  if (!structure || structure.turnItems.length === 0) return [];
  const activeRun =
    structure.runs.findLast((run) => isActiveStatus(run.status)) ?? structure.runs.at(-1);
  if (!activeRun) return [];
  return structure.turnItems.filter((item) => item.runId === activeRun.id);
}

function toLightweightWorkEntry(
  item: ToolTurnItem,
  resolve: MessageResolver,
): WorkLogPresentationEntry {
  const lifecycle = toToolLifecycleStatus(item.status);
  const displayItem = toolItemForDisplay(item as OrchestrationV2TurnItem);
  const presentation = extractToolActivityPresentation(item);
  const base = {
    id: item.id,
    createdAt: "",
    tone: lifecycle === "failed" ? ("error" as const) : ("tool" as const),
    itemType: item.type,
    toolLifecycleStatus: lifecycle,
    structuredPayload: displayItem,
    ...(presentation.viewedImagePath ? { viewedImagePath: presentation.viewedImagePath } : {}),
    ...(presentation.toolSurface ? { toolSurface: presentation.toolSurface } : {}),
    ...(presentation.toolIcon ? { toolIcon: presentation.toolIcon } : {}),
    ...(presentation.toolSource ? { toolSource: presentation.toolSource } : {}),
  };

  switch (item.type) {
    case "command_execution":
      return {
        ...base,
        label: item.title ?? "",
        command: item.input,
        rawCommand: item.input,
        ...(item.title ? { toolTitle: item.title } : {}),
      };
    case "file_change": {
      const files =
        item.changes && item.changes.length > 0
          ? item.changes.map((change) => shortFileLabel(change.path))
          : [shortFileLabel(item.fileName)];
      return {
        ...base,
        label: item.title ?? files[0] ?? item.fileName,
        changedFiles: files,
        ...(item.title ? { toolTitle: item.title } : {}),
      };
    }
    case "file_search": {
      const searchLabel =
        item.title?.trim() ||
        formatSearchToolLabel(item.pattern ? { globPattern: item.pattern } : undefined, resolve) ||
        resolveText(resolve, LABEL_WORKING);
      return {
        ...base,
        label: searchLabel,
        toolData: item.pattern ? { pattern: item.pattern } : undefined,
        ...(item.title ? { toolTitle: item.title } : {}),
      };
    }
    case "web_search": {
      const query = item.patterns?.[0];
      const searchLabel =
        item.title?.trim() ||
        formatSearchToolLabel(query ? { query } : undefined, resolve) ||
        resolveText(resolve, LABEL_WORKING);
      return {
        ...base,
        label: searchLabel,
        toolData: query ? { query } : undefined,
        ...(item.title ? { toolTitle: item.title } : {}),
      };
    }
    case "dynamic_tool": {
      const toolData = {
        ...(item.toolName ? { toolName: item.toolName } : {}),
        input: item.input,
        ...(item.output !== undefined ? { output: item.output } : {}),
      };
      const changedFiles = collectToolFilePaths(item.input);
      const label =
        dynamicToolTitle(item.toolName, item.input, item.title, resolve) ??
        item.title?.trim() ??
        item.toolName ??
        resolveText(resolve, LABEL_WORKING);
      return {
        ...base,
        label,
        toolData,
        ...(item.title ? { toolTitle: item.title } : {}),
        ...(changedFiles.length > 0 ? { changedFiles: changedFiles.map(shortFileLabel) } : {}),
      };
    }
    case "subagent":
      return {
        ...base,
        label: item.title?.trim() || resolveText(resolve, LABEL_RUNNING_SUBAGENT),
      };
    case "thread_created":
      return {
        ...base,
        label: item.title?.trim() || resolveText(resolve, LABEL_CREATED_THREAD),
      };
  }
}

function formatToolStep(item: ToolTurnItem, resolve: MessageResolver): AgentStep {
  if (item.type === "command_execution") {
    const command = collapseToSingleLine(commandDisplayText(item.input));
    if (command.length > 0) {
      return {
        text: `$ ${command}`,
        kind: "command",
        key: `${item.id}:${item.status}:${command}`,
      };
    }
  }

  const entry = toLightweightWorkEntry(item, resolve);
  if (item.type === "file_change") {
    const label =
      workEntryFileLabel(entry, resolve, shortFileLabel(item.fileName)) ??
      workEntryRowLabel(entry, false, resolve);
    const cleaned = collapseToSingleLine(label);
    return {
      text: cleaned || resolveText(resolve, LABEL_WORKING),
      kind: "tool",
      key: `${item.id}:${item.status}:${cleaned}`,
    };
  }

  const label = collapseToSingleLine(workEntryRowLabel(entry, false, resolve));
  return {
    text: label || resolveText(resolve, LABEL_WORKING),
    kind: "tool",
    key: `${item.id}:${item.status}:${label}`,
  };
}

const POSIX_ABS_PATH_RE = /\/(?:[^\s/]+\/){2,}[^\s/]+/g;
const WINDOWS_ABS_PATH_RE = /[A-Za-z]:\\(?:[^\s\\]+\\){2,}[^\s\\]+/g;

function shortenAbsolutePaths(text: string): string {
  const trimmed = text.trim();
  // Whole-string absolute path (may contain spaces in directory names).
  if (/^(?:\/|[A-Za-z]:\\)/.test(trimmed) && !/[?\n]/.test(trimmed)) {
    const segments = trimmed
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .filter(Boolean);
    if (segments.length > 2) return segments.slice(-2).join("/");
  }
  return trimmed
    .replace(POSIX_ABS_PATH_RE, (match) => shortFileLabel(match))
    .replace(WINDOWS_ABS_PATH_RE, (match) => shortFileLabel(match));
}

function pendingRequestDetailFromStructure(
  structure: ThreadStructure | null | undefined,
  resolve: MessageResolver,
): {
  readonly kindLabel: string | null;
  readonly detail: string | null;
  readonly detailMono: boolean;
} {
  if (!structure) return { kindLabel: null, detail: null, detailMono: false };
  const pending = structure.runtimeRequests.findLast((request) => request.status === "pending");
  if (!pending) return { kindLabel: null, detail: null, detailMono: false };
  const kindLabel = resolveText(resolve, REQUEST_KIND_LABELS[pending.kind]);
  for (let index = structure.turnItems.length - 1; index >= 0; index -= 1) {
    const item = structure.turnItems[index]!;
    if (item.type === "approval_request" && item.requestId === pending.id) {
      const raw = item.prompt?.trim() || item.reason?.trim() || item.title?.trim();
      if (!raw) break;
      if (item.requestKind === "command") {
        const command = collapseToSingleLine(commandDisplayText(raw));
        return { kindLabel, detail: command || null, detailMono: true };
      }
      const detail = collapseToSingleLine(shortenAbsolutePaths(raw));
      return { kindLabel, detail: detail || null, detailMono: false };
    }
    if (item.type === "user_input_request" && item.requestId === pending.id) {
      const firstQuestion = item.questions[0];
      const raw = firstQuestion?.question?.trim() || firstQuestion?.header?.trim();
      if (!raw) break;
      const detail = collapseToSingleLine(shortenAbsolutePaths(raw));
      return { kindLabel, detail: detail || null, detailMono: false };
    }
  }
  return { kindLabel, detail: null, detailMono: false };
}

function deriveAgentStep(
  card: Pick<AgentCard, "mood" | "doing" | "waitingForWorkers">,
  structure: ThreadStructure | null | undefined,
  resolve: MessageResolver = mSource,
): AgentStep | null {
  const hasLivePendingRequest =
    structure?.runtimeRequests.some((request) => request.status === "pending") === true;
  if (card.mood === "needsInput" || hasLivePendingRequest) {
    const requestInfo = pendingRequestDetailFromStructure(structure, resolve);
    const text =
      (card.mood === "needsInput" ? card.doing : null) ||
      requestInfo.kindLabel ||
      card.doing ||
      resolveText(resolve, LABEL_WAITING_FOR_INPUT);
    const detail =
      requestInfo.detail && requestInfo.detail !== text ? requestInfo.detail : undefined;
    return {
      text,
      ...(detail !== undefined ? { detail } : {}),
      ...(detail !== undefined && requestInfo.detailMono ? { detailMono: true } : {}),
      kind: "alert",
      key: `alert:${text}:${detail ?? ""}`,
    };
  }

  if (card.mood === "done") return null;

  if (card.mood === "failed") {
    const text = card.doing || resolveText(resolve, LABEL_FAILED);
    return { text, kind: "failed", key: `failed:${text}` };
  }

  if (card.mood === "waiting" && card.waitingForWorkers && card.waitingForWorkers.length > 0) {
    const workers = card.waitingForWorkers.join(", ");
    const text = resolveText(resolve, waitingForWorkersMsg(workers));
    return { text, kind: "waiting", key: `waiting-workers:${workers}` };
  }

  const runItems = activeRunTurnItems(structure);
  let latestInProgressTool: ToolTurnItem | null = null;
  let latestTool: ToolTurnItem | null = null;
  for (let index = runItems.length - 1; index >= 0; index -= 1) {
    const item = runItems[index]!;
    if (!isToolTurnItem(item)) continue;
    latestTool ??= item;
    if (isTurnItemInProgress(item.status)) {
      latestInProgressTool = item;
      break;
    }
  }

  if (latestInProgressTool) {
    return formatToolStep(latestInProgressTool, resolve);
  }

  const latestNonUserItem = runItems.findLast((item) => item.type !== "user_message");
  if (latestNonUserItem?.type === "reasoning" && latestNonUserItem.streaming) {
    return {
      text: resolveText(resolve, LABEL_THINKING),
      kind: "thinking",
      key: `thinking:${latestNonUserItem.id}`,
    };
  }

  if (latestTool) {
    return formatToolStep(latestTool, resolve);
  }

  if (card.mood === "waiting") {
    const text = card.doing || resolveText(resolve, LABEL_WAITING);
    return { text, kind: "waiting", key: `waiting:${text}` };
  }

  // Over the live-projection cap (structure unloaded), show the shell's status/message text.
  if (!structure) {
    const text = card.doing || resolveText(resolve, LABEL_WORKING);
    return { text, kind: "thinking", key: `shell:${text}` };
  }

  return {
    text: resolveText(resolve, LABEL_THINKING),
    kind: "thinking",
    key: "thinking",
  };
}

type AgentRunHistoryMeta = Pick<ThreadHistoryMeta, "hasMoreHistory" | "historyCursor" | "gaps">;

function isRunOpeningItem(item: ThreadStructureTurnItem): boolean {
  return (
    item.type === "notification" ||
    (item.type === "user_message" &&
      item.inputIntent !== "steer" &&
      item.inputIntent !== "promoted_queued_to_steer")
  );
}

function deriveAgentRunStepCount(
  structure: ThreadStructure | null | undefined,
  history?: AgentRunHistoryMeta | null,
): { readonly stepCount: number; readonly stepCountPartial: boolean } {
  if (!structure || structure.turnItems.length === 0) {
    return { stepCount: 0, stepCountPartial: false };
  }
  const activeRun =
    structure.runs.findLast((run) => isActiveStatus(run.status)) ?? structure.runs.at(-1);
  if (!activeRun) {
    return { stepCount: 0, stepCountPartial: false };
  }

  let stepCount = 0;
  let hasOpeningPrompt = false;
  let minRunOrdinal = Number.POSITIVE_INFINITY;
  let maxRunOrdinal = Number.NEGATIVE_INFINITY;
  const runItemIds = new Set<string>();
  for (const item of structure.turnItems) {
    if (item.runId !== activeRun.id) continue;
    runItemIds.add(item.id);
    if (item.ordinal < minRunOrdinal) minRunOrdinal = item.ordinal;
    if (item.ordinal > maxRunOrdinal) maxRunOrdinal = item.ordinal;
    if (isRunOpeningItem(item)) hasOpeningPrompt = true;
    if (isToolTurnItem(item)) stepCount += 1;
  }

  if (stepCount === 0 || !history) {
    return { stepCount, stepCountPartial: false };
  }

  // Case 1: Prompt is loaded, but an unloaded history gap still sits inside/after it in this run.
  const hasGapInRun = (history.gaps ?? []).some((gap) => {
    if (gap.runId !== undefined) return gap.runId === activeRun.id;
    return (
      runItemIds.has(gap.seamItemId) ||
      (gap.afterOrdinal < maxRunOrdinal && gap.ordinal > minRunOrdinal)
    );
  });
  if (hasGapInRun) {
    return { stepCount, stepCountPartial: true };
  }

  // Case 2: Earlier history is unloaded and the active run's opening prompt is outside the window.
  const hasEarlierHistory = history.hasMoreHistory || history.historyCursor !== null;
  if (hasEarlierHistory && !hasOpeningPrompt) {
    const hasPriorRunInWindow = structure.turnItems.some(
      (item) => item.runId !== activeRun.id && item.ordinal < minRunOrdinal,
    );
    if (!hasPriorRunInWindow) {
      return { stepCount, stepCountPartial: true };
    }
  }

  return { stepCount, stepCountPartial: false };
}

function deriveAgentTokenStats(
  structure: ThreadStructure | null | undefined,
): AgentTokenStats | null {
  if (!structure) return null;
  const activeProviderThread = structure.providerThreads.find(
    (thread) => thread.id === structure.thread.activeProviderThreadId,
  );
  const liveUsage = latestProviderTurnTokenUsage(
    keptProviderTurns(structure),
    structure,
    activeProviderThread,
  );
  const snapshot = deriveLatestContextWindowSnapshot(
    structure.visibleTurnItems,
    liveUsage,
    activeProviderThread,
  );
  if (!snapshot) return null;
  const outputTokens = snapshot.outputTokens ?? snapshot.lastOutputTokens ?? null;
  return {
    usedTokens: snapshot.usedTokens,
    maxTokens: snapshot.maxTokens ?? null,
    usedPercentage: snapshot.usedPercentage === null ? null : Math.round(snapshot.usedPercentage),
    outputTokens: outputTokens !== null && outputTokens > 0 ? outputTokens : null,
  };
}

export function deriveAgentLiveSummary(
  card: Pick<AgentCard, "mood" | "doing" | "waitingForWorkers">,
  structure: ThreadStructure | null | undefined,
  resolve: MessageResolver = mSource,
  history?: AgentRunHistoryMeta | null,
): AgentLiveSummary {
  const { stepCount, stepCountPartial } = deriveAgentRunStepCount(structure, history);
  return {
    step: deriveAgentStep(card, structure, resolve),
    tokens: deriveAgentTokenStats(structure),
    stepCount,
    stepCountPartial,
  };
}
