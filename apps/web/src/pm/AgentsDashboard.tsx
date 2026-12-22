import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  BotIcon,
  CheckCircle2Icon,
  ClockIcon,
  FolderGit2Icon,
  GitBranchIcon,
  LayersIcon,
  UsersRoundIcon,
} from "lucide-react";
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { isElectron } from "~/env";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { ScrollArea } from "../components/ui/scroll-area";
import { SharedTooltipTrigger } from "../components/ui/shared-tooltip";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useNowMinute } from "../hooks/useNowMinute";
import { useStableCallback } from "../hooks/useStableCallback";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useQuietThreadProjection, useThreadHistory } from "../state/entities";
import { environmentProjects } from "../state/projects";
import { providersByEnvironmentIgnoringCheckedAtAtom } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import {
  BotSprite,
  CoordinatorTableSprite,
  DeskSprite,
  OfficeBackWall,
  type ScreenState,
} from "./AgentMascot";
import {
  advanceAgentLeavingToWalking,
  completeAgentEnter,
  completeAgentExit,
  countRoomActiveOccupants,
  createInitialOfficeRoomsState,
  deriveAgentLiveSummary,
  formatAgentElapsed,
  formatWorktreeFolderName,
  isAgentMoodActive,
  reconcileOfficeRooms,
  selectLiveProjectionKeysFromRooms,
  toAgentGroups,
  type AgentMood,
  type AgentStep,
  type AgentTokenStats,
  type OfficeRoomsState,
  type OfficeRoomState,
  type RoomOccupant,
} from "./agentsDashboard.logic";
import { FINISH_HOLD_MS, startOfficeBotWalk, type WalkHandle } from "./officeRoomMotion";
import { usePmIndex } from "./state";
import { useThreadShells } from "./threadShells";

type MoodBadgeVariant = "info" | "secondary" | "warning" | "success" | "error";

const MOOD_BADGE_VARIANT: Record<AgentMood, MoodBadgeVariant> = {
  working: "info",
  waiting: "secondary",
  needsInput: "warning",
  done: "success",
  failed: "error",
};

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const mql = window.matchMedia(REDUCED_MOTION_QUERY);
  mql.addEventListener("change", onStoreChange);
  return () => mql.removeEventListener("change", onStoreChange);
}

function getReducedMotionSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function usePrefersReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, getReducedMotionSnapshot, () => false);
}

function moodLabel(mood: AgentMood, gt: ReturnType<typeof useGT>): string {
  switch (mood) {
    case "working":
      return gt({ context: "agent dashboard mood" })`Working`;
    case "waiting":
      return gt({ context: "agent dashboard mood" })`Waiting`;
    case "needsInput":
      return gt({ context: "agent dashboard mood" })`Needs input`;
    case "done":
      return gt({ context: "agent dashboard mood" })`Done`;
    case "failed":
      return gt({ context: "agent dashboard mood" })`Failed`;
  }
}

function DeskBubble({ step }: { readonly step: AgentStep }) {
  const isAlert = step.kind === "alert";
  const isFailed = step.kind === "failed";
  const isCommand = step.kind === "command";
  const isMuted = step.kind === "thinking" || step.kind === "waiting";
  const hasDetail = step.detail !== undefined;

  return (
    <div
      data-mascot-part="bubble"
      className={cn(
        "relative flex max-h-14 w-full min-w-0 items-center rounded-lg border px-2 py-1 text-2xs leading-snug shadow-xs",
        isAlert
          ? "border-warning/65 bg-card text-warning-foreground"
          : isFailed
            ? "border-destructive/55 bg-card text-destructive-foreground"
            : "border-border/85 bg-card/95 text-foreground",
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute -bottom-1 left-7 block size-2 rotate-45 border-r border-b",
          isAlert
            ? "border-warning/65 bg-card"
            : isFailed
              ? "border-destructive/55 bg-card"
              : "border-border/85 bg-card",
        )}
      />
      <div className="relative flex min-w-0 flex-1 items-start gap-1">
        {isAlert ? (
          <AlertTriangleIcon
            aria-hidden="true"
            className="mt-0.5 size-3 shrink-0 text-warning-foreground"
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p
            className={cn(
              "min-w-0 break-words",
              hasDetail ? "truncate font-medium" : "line-clamp-2",
              isCommand && "font-mono text-3xs",
              isMuted && "italic text-muted-foreground",
            )}
          >
            {step.text}
          </p>
          {step.detail ? (
            <p
              className={cn(
                "min-w-0 break-words line-clamp-1 opacity-90",
                step.detailMono && "font-mono text-3xs",
              )}
            >
              {step.detail}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function DeskStatsRow({
  tokens,
  elapsed,
  stepCount,
  stepCountPartial,
}: {
  readonly tokens: AgentTokenStats | null;
  readonly elapsed: string | null;
  readonly stepCount: number;
  readonly stepCountPartial: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const hasContext = tokens !== null;
  const hasOutput = tokens !== null && tokens.outputTokens !== null;
  const hasElapsed = elapsed !== null;
  const hasSteps = stepCount > 0;

  if (!hasContext && !hasOutput && !hasElapsed && !hasSteps) return null;

  const contextLabel =
    tokens === null
      ? null
      : tokens.maxTokens !== null && tokens.usedPercentage !== null
        ? `${formatTokens(tokens.usedTokens, locale)}/${formatTokens(tokens.maxTokens, locale)} (${tokens.usedPercentage}%)`
        : formatTokens(tokens.usedTokens, locale);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-3xs text-muted-foreground tabular-nums">
      {contextLabel ? <span className="truncate font-mono">{contextLabel}</span> : null}
      {tokens?.outputTokens != null ? (
        <span className="inline-flex items-center gap-0.5 font-mono">
          <ArrowUpIcon aria-hidden="true" className="size-2.5 shrink-0" />
          {formatTokens(tokens.outputTokens, locale)}
        </span>
      ) : null}
      {elapsed ? (
        <span className="inline-flex items-center gap-0.5">
          <ClockIcon aria-hidden="true" className="size-2.5 shrink-0" />
          {elapsed}
        </span>
      ) : null}
      {hasSteps ? (
        <span className="inline-flex items-center gap-0.5">
          <LayersIcon aria-hidden="true" className="size-2.5 shrink-0" />
          {stepCountPartial
            ? gt`${{ count: stepCount }}+ steps`
            : gt`${plural(
                { count: stepCount },
                {
                  one: part`${{ count: stepCount }} step`,
                  other: part`${{ count: stepCount }} steps`,
                },
              )}`}
        </span>
      ) : null}
    </div>
  );
}

function DeskLocationTooltip({
  title,
  projectName,
  branch,
  worktreePath,
}: {
  readonly title: string;
  readonly projectName: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
}) {
  const worktreeName = formatWorktreeFolderName(worktreePath);
  const locationBranch = branch ?? worktreeName;
  if (!title && !projectName && !locationBranch) return null;
  return (
    <span className="flex flex-col gap-0.5 text-xs">
      {title ? <span className="font-medium">{title}</span> : null}
      {projectName || locationBranch ? (
        <span className="inline-flex items-center gap-1.5 text-2xs opacity-85">
          {projectName ? <span>{projectName}</span> : null}
          {locationBranch ? (
            <span className="inline-flex items-center gap-1 font-mono">
              {branch ? (
                <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
              ) : (
                <FolderGit2Icon aria-hidden="true" className="size-3 shrink-0" />
              )}
              {locationBranch}
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

interface OccupiedDeskProps {
  readonly occupant: RoomOccupant;
  readonly subscribeLive: boolean;
  readonly nowMs: number;
  readonly onOpen: (threadKey: string) => void;
  readonly onSeatEl: (threadKey: string, el: HTMLElement | null) => void;
}

const OccupiedDesk = memo(function OccupiedDesk({
  occupant,
  subscribeLive,
  nowMs,
  onOpen,
  onSeatEl,
}: OccupiedDeskProps) {
  const gt = useGT();
  const m = useMessages();
  const { card, presence, leavingStage, role } = occupant;
  const isCoordinator = role === "coordinator";
  const threadRef = subscribeLive ? parseScopedThreadKey(card.threadKey) : null;
  const liveThread = useQuietThreadProjection(threadRef);
  const liveHistory = useThreadHistory(threadRef);
  const live = deriveAgentLiveSummary(
    {
      mood: card.mood,
      doing: card.doing,
      ...(card.waitingForWorkers !== undefined
        ? { waitingForWorkers: card.waitingForWorkers }
        : {}),
    },
    liveThread?.projection,
    m,
    liveHistory,
  );

  const isWalking =
    presence === "entering" || (presence === "leaving" && leavingStage === "walking");
  const isFinishing = presence === "leaving" && leavingStage === "finishing";

  const activityKey = `${card.activityTick}:${live.step?.key ?? ""}`;
  const [burstState, setBurstState] = useState<{
    readonly seen: string;
    readonly phase: 0 | 1 | 2;
  }>({ seen: activityKey, phase: 0 });

  if (burstState.seen !== activityKey) {
    setBurstState({
      seen: activityKey,
      phase: burstState.phase === 1 ? 2 : 1,
    });
  }

  const burstClass =
    !isWalking && burstState.phase === 1
      ? "pm-mascot-burst-a"
      : !isWalking && burstState.phase === 2
        ? "pm-mascot-burst-b"
        : undefined;

  const screenState: ScreenState = isWalking ? "off" : isFinishing ? "done" : card.mood;
  const displayName = isCoordinator
    ? gt`Coordinator`
    : role === "solo"
      ? card.projectName.trim() || card.title
      : card.memberName
        ? `@${card.memberName}`
        : card.title;
  const elapsed =
    !isFinishing && !isWalking && isAgentMoodActive(card.mood)
      ? formatAgentElapsed(card.activityStartedAt, nowMs)
      : null;
  const worktreeName = formatWorktreeFolderName(card.worktreePath);
  const hasTooltip = Boolean(card.title || card.projectName || card.branch || worktreeName);
  const showBubble = presence === "seated" && live.step !== null;

  const deskButton = (
    <button
      type="button"
      onClick={() => onOpen(card.threadKey)}
      data-agent-desk={card.threadKey}
      data-agent-mood={card.mood}
      data-agent-presence={presence}
      className={cn(
        "group flex w-full min-w-0 flex-col items-center gap-1.5 rounded-lg p-1.5 text-left transition-colors outline-none hover:bg-background/25 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        burstClass,
      )}
    >
      {/* Fixed-height bubble slot above every desk so row baselines stay aligned */}
      <div className="flex h-14 w-full min-w-0 items-end">
        {showBubble && live.step ? <DeskBubble step={live.step} /> : null}
      </div>

      {/* Pixel-art desk + seated bot anchored directly at the chair */}
      <div className="relative inline-flex shrink-0">
        {isCoordinator ? (
          <CoordinatorTableSprite screenState={screenState} />
        ) : (
          <DeskSprite screenState={screenState} />
        )}
        <span
          ref={(el) => onSeatEl(card.threadKey, el)}
          data-pm-seat-anchor={isCoordinator ? "coordinator" : "worker"}
          className={cn("pointer-events-none absolute", isWalking && "invisible")}
        >
          <BotSprite
            skin={card.skin}
            mood={isFinishing ? "done" : card.mood}
            pose="seated"
            hideAlertGlyph={showBubble}
          />
        </span>
      </div>

      {/* Caption plate below the desk: name, mood, model, stats */}
      <div className="flex w-full min-w-0 flex-col gap-0.5 rounded-md border border-border/60 bg-card/85 px-2 py-1.5">
        <div className="flex min-w-0 flex-col items-start gap-0.5 @[34rem]:flex-row @[34rem]:items-center @[34rem]:justify-between @[34rem]:gap-1">
          <span className="w-full min-w-0 truncate text-xs font-medium text-foreground @[34rem]:w-auto">
            {displayName}
          </span>
          <Badge
            variant={MOOD_BADGE_VARIANT[isFinishing ? "done" : card.mood]}
            size="sm"
            className="shrink-0"
          >
            {moodLabel(isFinishing ? "done" : card.mood, gt)}
          </Badge>
        </div>
        <span className="min-w-0 truncate font-mono text-3xs text-muted-foreground">
          {card.model}
        </span>
        <DeskStatsRow
          tokens={live.tokens}
          elapsed={elapsed}
          stepCount={live.stepCount}
          stepCountPartial={live.stepCountPartial}
        />
      </div>
    </button>
  );

  if (!hasTooltip) return deskButton;

  return (
    <SharedTooltipTrigger
      render={deskButton}
      label={
        <DeskLocationTooltip
          title={card.title}
          projectName={card.projectName}
          branch={card.branch}
          worktreePath={card.worktreePath}
        />
      }
      side="bottom"
    />
  );
});

const EmptyDeskSlot = memo(function EmptyDeskSlot() {
  return (
    <div
      aria-hidden="true"
      data-empty-desk=""
      className="flex w-full min-w-0 flex-col items-center gap-1.5 p-1.5 opacity-80"
    >
      <div className="h-14 w-full" />
      <DeskSprite screenState="off" />
    </div>
  );
});

interface OfficeRoomProps {
  readonly room: OfficeRoomState;
  readonly liveKeys: ReadonlySet<string>;
  readonly nowMs: number;
  readonly onOpen: (threadKey: string) => void;
  readonly onEnterDone: (roomId: string, threadKey: string) => void;
  readonly onFinishHoldDone: (roomId: string, threadKey: string) => void;
  readonly onExitDone: (roomId: string, threadKey: string) => void;
}

function collectRoomOccupants(room: OfficeRoomState): Array<RoomOccupant> {
  const list: Array<RoomOccupant> = [];
  if (room.coordinator !== null) list.push(room.coordinator);
  for (const seat of room.seats) {
    if (seat !== null) list.push(seat);
  }
  return list;
}

function collectRoomWalkers(room: OfficeRoomState): Array<RoomOccupant> {
  return collectRoomOccupants(room).filter(
    (occ) =>
      occ.presence === "entering" || (occ.presence === "leaving" && occ.leavingStage === "walking"),
  );
}

function roomSeatSlots(
  seats: ReadonlyArray<RoomOccupant | null>,
): ReadonlyArray<{ readonly key: string; readonly occupant: RoomOccupant | null }> {
  return seats.map((occupant, slot) => ({
    key: occupant ? occupant.card.threadKey : `empty-seat-${slot}`,
    occupant,
  }));
}

const OfficeRoom = memo(function OfficeRoom({
  room,
  liveKeys,
  nowMs,
  onOpen,
  onEnterDone,
  onFinishHoldDone,
  onExitDone,
}: OfficeRoomProps) {
  const gt = useGT();
  const roomRef = useRef<HTMLDivElement | null>(null);
  const doorRef = useRef<HTMLSpanElement | null>(null);
  const aisleRef = useRef<HTMLDivElement | null>(null);
  const seatElsRef = useRef<Map<string, HTMLElement> | null>(null);
  const walkerElsRef = useRef<Map<string, HTMLDivElement> | null>(null);
  const activeWalksRef = useRef<Map<
    string,
    { readonly direction: "enter" | "leave"; readonly handle: WalkHandle }
  > | null>(null);
  const finishTimersRef = useRef<Map<string, number> | null>(null);

  const registerSeatEl = useStableCallback((threadKey: string, el: HTMLElement | null) => {
    let map = seatElsRef.current;
    if (!map) {
      map = new Map();
      seatElsRef.current = map;
    }
    if (el) map.set(threadKey, el);
    else map.delete(threadKey);
  });

  const registerWalkerEl = useStableCallback((threadKey: string, el: HTMLDivElement | null) => {
    let map = walkerElsRef.current;
    if (!map) {
      map = new Map();
      walkerElsRef.current = map;
    }
    if (el) map.set(threadKey, el);
    else map.delete(threadKey);
  });

  const walkers = collectRoomWalkers(room);
  const seatSlots = roomSeatSlots(room.seats);
  const doorOpen = walkers.length > 0;
  const counts = countRoomActiveOccupants(room);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages one-shot 1.5s green-check hold timers before a finished bot stands up and walks out
  useEffect(() => {
    let timers = finishTimersRef.current;
    if (!timers) {
      timers = new Map();
      finishTimersRef.current = timers;
    }
    const activeFinishing = new Set<string>();
    for (const occ of collectRoomOccupants(room)) {
      if (occ.presence === "leaving" && occ.leavingStage === "finishing") {
        activeFinishing.add(occ.card.threadKey);
      }
    }
    for (const [key, timerId] of timers) {
      if (!activeFinishing.has(key)) {
        window.clearTimeout(timerId);
        timers.delete(key);
      }
    }
    for (const key of activeFinishing) {
      if (timers.has(key)) continue;
      const timerId = window.setTimeout(() => {
        finishTimersRef.current?.delete(key);
        onFinishHoldDone(room.roomId, key);
      }, FINISH_HOLD_MS);
      timers.set(key, timerId);
    }
  }, [room, onFinishHoldDone]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures DOM positions and drives finite WAAPI element.animate walks from door -> left aisle -> row -> seat
  useLayoutEffect(() => {
    let activeWalks = activeWalksRef.current;
    if (!activeWalks) {
      activeWalks = new Map();
      activeWalksRef.current = activeWalks;
    }
    const currentWalkers = collectRoomWalkers(room);
    const currentWalkKeys = new Set(currentWalkers.map((occ) => occ.card.threadKey));

    for (const [key, entry] of activeWalks) {
      if (!currentWalkKeys.has(key)) {
        entry.handle.cancel();
        activeWalks.delete(key);
      }
    }

    const roomEl = roomRef.current;
    const doorEl = doorRef.current;
    const aisleEl = aisleRef.current;
    if (!roomEl || !doorEl || !aisleEl) return;

    for (const occ of currentWalkers) {
      const key = occ.card.threadKey;
      const direction: "enter" | "leave" = occ.presence === "entering" ? "enter" : "leave";
      const existing = activeWalks.get(key);
      if (existing?.direction === direction) continue;

      let startOverride = null;
      if (existing) {
        startOverride = existing.handle.currentPoint();
        existing.handle.cancel();
        activeWalks.delete(key);
      }

      const walkerEl = walkerElsRef.current?.get(key);
      const seatEl = seatElsRef.current?.get(key);
      if (!walkerEl || !seatEl) {
        if (direction === "enter") onEnterDone(room.roomId, key);
        else onExitDone(room.roomId, key);
        continue;
      }

      const handle = startOfficeBotWalk({
        roomEl,
        walkerEl,
        doorEl,
        aisleEl,
        seatEl,
        direction,
        startOverride,
        staggerIndex: occ.staggerIndex,
        onFinish: () => {
          activeWalksRef.current?.delete(key);
          if (direction === "enter") onEnterDone(room.roomId, key);
          else onExitDone(room.roomId, key);
        },
      });
      activeWalks.set(key, { direction, handle });
    }
  }, [room, onEnterDone, onExitDone]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels all active WAAPI walk animations and pending hold timers on unmount
  useEffect(
    () => () => {
      if (activeWalksRef.current) {
        for (const entry of activeWalksRef.current.values()) {
          entry.handle.cancel();
        }
        activeWalksRef.current.clear();
      }
      if (finishTimersRef.current) {
        for (const timerId of finishTimersRef.current.values()) {
          window.clearTimeout(timerId);
        }
        finishTimersRef.current.clear();
      }
    },
    [],
  );

  return (
    <section
      aria-label={room.title}
      className="@container flex min-w-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-card/50 shadow-xs"
    >
      {/* Room header bar */}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-card/80 px-3 py-2 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          {room.kind === "swarm" ? (
            <UsersRoundIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          ) : (
            <BotIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          )}
          {room.chatTitle ? (
            <SharedTooltipTrigger
              render={<h2 className="min-w-0 truncate text-sm font-semibold text-foreground" />}
              label={room.chatTitle}
              side="bottom"
            >
              {room.title}
            </SharedTooltipTrigger>
          ) : (
            <h2 className="min-w-0 truncate text-sm font-semibold text-foreground">{room.title}</h2>
          )}
        </div>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {room.kind === "swarm"
            ? gt`${{ active: counts.active }}/${{ total: counts.total }} active`
            : gt`${{ active: counts.active }} active`}
        </span>
      </div>

      {/* Shared office room canvas */}
      <div
        ref={roomRef}
        data-pm-office-room=""
        className="relative flex min-w-0 flex-col overflow-hidden"
      >
        <OfficeBackWall doorOpen={doorOpen} doorRef={doorRef} />

        {/* Plank floor with left aisle lane + coordinator zone + wrapping desk grid */}
        <div data-pm-office-floor="" className="relative flex min-w-0 px-1.5 pt-2 pb-3 sm:px-3">
          {/* Dedicated left aisle from the far-left door down past every row */}
          <div ref={aisleRef} aria-hidden="true" data-pm-office-aisle="" className="shrink-0" />

          <div className="flex min-w-0 flex-1 flex-col gap-3">
            {/* Separate coordinator executive table centered on wide rooms near the back wall */}
            {room.coordinator !== null ? (
              <div className="flex min-w-0 justify-start border-b border-border/25 pb-2.5 @[34rem]:justify-center">
                <div className="w-full max-w-80">
                  <OccupiedDesk
                    occupant={room.coordinator}
                    subscribeLive={liveKeys.has(room.coordinator.card.threadKey)}
                    nowMs={nowMs}
                    onOpen={onOpen}
                    onSeatEl={registerSeatEl}
                  />
                </div>
              </div>
            ) : null}

            {/* Wrapping grid of identical worker/solo desks */}
            <div className="grid min-w-0 grid-cols-2 gap-1.5 @[34rem]:grid-cols-3 @[34rem]:gap-2.5 @[54rem]:grid-cols-4 @[72rem]:grid-cols-5">
              {seatSlots.map((slot) =>
                slot.occupant === null ? (
                  <EmptyDeskSlot key={slot.key} />
                ) : (
                  <OccupiedDesk
                    key={slot.key}
                    occupant={slot.occupant}
                    subscribeLive={liveKeys.has(slot.occupant.card.threadKey)}
                    nowMs={nowMs}
                    onOpen={onOpen}
                    onSeatEl={registerSeatEl}
                  />
                ),
              )}
            </div>
          </div>
        </div>

        {/* Walking bot overlay layer animated with WAAPI element.animate */}
        {walkers.map((occ) => (
          <div
            key={`walker:${occ.card.threadKey}`}
            ref={(el) => registerWalkerEl(occ.card.threadKey, el)}
            aria-hidden="true"
            className="pointer-events-none absolute top-0 left-0 z-20 will-change-transform"
          >
            <BotSprite
              skin={occ.card.skin}
              mood={occ.presence === "leaving" ? "done" : occ.card.mood}
              pose="walking"
              facing={occ.presence === "leaving" ? "left" : "right"}
            />
          </div>
        ))}
      </div>

      {/* Finished workers strip at the bottom of the room */}
      {room.finished.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border/60 bg-card/70 px-3 py-2 sm:px-4">
          <span className="inline-flex shrink-0 items-center gap-1 text-2xs font-medium text-muted-foreground">
            <CheckCircle2Icon aria-hidden="true" className="size-3 text-success-foreground" />
            <T>Finished</T>
          </span>
          {room.finished.map((worker) => (
            <SharedTooltipTrigger
              key={worker.threadKey}
              render={
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => onOpen(worker.threadKey)}
                />
              }
              label={
                <DeskLocationTooltip
                  title={worker.title}
                  projectName={worker.projectName}
                  branch={worker.branch}
                  worktreePath={worker.worktreePath}
                />
              }
              side="top"
            >
              {worker.memberName ? `@${worker.memberName}` : worker.title}
            </SharedTooltipTrigger>
          ))}
        </div>
      ) : null}
    </section>
  );
});

export function AgentsDashboard() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const shells = useThreadShells();
  const projects = useAtomValue(environmentProjects.projectsAtom);
  const pmIndex = usePmIndex();
  const providersByEnvironment = useAtomValue(providersByEnvironmentIgnoringCheckedAtAtom);
  const nowMinute = useNowMinute();
  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const reducedMotion = usePrefersReducedMotion();
  const soloTitle = gt`Solo agents`;

  const [roomsSnapshot, setRoomsSnapshot] = useState<{
    readonly shells: typeof shells;
    readonly projects: typeof projects;
    readonly pmIndex: typeof pmIndex;
    readonly providersByEnvironment: typeof providersByEnvironment;
    readonly resolve: typeof m;
    readonly reducedMotion: boolean;
    readonly soloTitle: string;
    readonly state: OfficeRoomsState;
  }>(() => {
    const groups = toAgentGroups(shells, projects, pmIndex, {
      providersByEnvironment,
      resolve: m,
    });
    return {
      shells,
      projects,
      pmIndex,
      providersByEnvironment,
      resolve: m,
      reducedMotion,
      soloTitle,
      state: reconcileOfficeRooms(createInitialOfficeRoomsState(Date.now()), groups, {
        reducedMotion,
        soloTitle,
        shells,
        resolve: m,
      }),
    };
  });

  if (
    roomsSnapshot.shells !== shells ||
    roomsSnapshot.projects !== projects ||
    roomsSnapshot.pmIndex !== pmIndex ||
    roomsSnapshot.providersByEnvironment !== providersByEnvironment ||
    roomsSnapshot.resolve !== m ||
    roomsSnapshot.reducedMotion !== reducedMotion ||
    roomsSnapshot.soloTitle !== soloTitle
  ) {
    const groups = toAgentGroups(shells, projects, pmIndex, {
      providersByEnvironment,
      resolve: m,
    });
    setRoomsSnapshot({
      shells,
      projects,
      pmIndex,
      providersByEnvironment,
      resolve: m,
      reducedMotion,
      soloTitle,
      state: reconcileOfficeRooms(roomsSnapshot.state, groups, {
        reducedMotion,
        soloTitle,
        shells,
        resolve: m,
      }),
    });
  }

  const rooms = roomsSnapshot.state.rooms;
  const liveKeys = selectLiveProjectionKeysFromRooms(rooms);

  const openThread = useStableCallback((threadKey: string) => {
    const ref = parseScopedThreadKey(threadKey);
    if (!ref) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(ref),
    });
  });

  const handleEnterDone = useStableCallback((roomId: string, threadKey: string) => {
    setRoomsSnapshot((prev) => ({
      ...prev,
      state: completeAgentEnter(prev.state, roomId, threadKey),
    }));
  });

  const handleFinishHoldDone = useStableCallback((roomId: string, threadKey: string) => {
    setRoomsSnapshot((prev) => ({
      ...prev,
      state: advanceAgentLeavingToWalking(prev.state, roomId, threadKey),
    }));
  });

  const handleExitDone = useStableCallback((roomId: string, threadKey: string) => {
    setRoomsSnapshot((prev) => ({
      ...prev,
      state: completeAgentExit(prev.state, roomId, threadKey),
    }));
  });

  let totalAgents = 0;
  let needsInputCount = 0;
  for (const room of rooms) {
    if (room.coordinator !== null) {
      totalAgents += 1;
      if (room.coordinator.presence !== "leaving" && room.coordinator.card.mood === "needsInput") {
        needsInputCount += 1;
      }
    }
    for (const seat of room.seats) {
      if (seat === null) continue;
      totalAgents += 1;
      if (seat.presence !== "leaving" && seat.card.mood === "needsInput") {
        needsInputCount += 1;
      }
    }
    totalAgents += room.finished.length;
  }

  return (
    <SidebarInset className="h-dvh overflow-hidden">
      <div
        {...workspaceAreaProps("workspace", 1, gt`Agents`)}
        className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        <WorkspacePageHeader electron={isElectron} className="border-b border-border/60">
          <WorkspaceBreadcrumb ariaLabel={gt`Agents breadcrumb`} className="min-w-0 flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1>
                <T>Agents</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="flex shrink-0 items-center gap-1.5">
            {needsInputCount > 0 ? (
              <Badge variant="warning" size="sm">
                {gt`${{ count: needsInputCount }} needs input`}
              </Badge>
            ) : null}
            {totalAgents > 0 ? (
              <Badge variant="secondary" size="sm">
                {gt`${plural(
                  { count: totalAgents },
                  {
                    one: part`${{ count: totalAgents }} agent`,
                    other: part`${{ count: totalAgents }} agents`,
                  },
                )}`}
              </Badge>
            ) : null}
          </div>
        </WorkspacePageHeader>

        <ScrollArea className="min-h-0 flex-1" observeContent>
          <WorkspacePageContainer width="expanded" className="px-3 sm:px-6">
            {rooms.length === 0 ? (
              <Empty size="compact">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <BotIcon />
                  </EmptyMedia>
                  <EmptyTitle>
                    <T>No active agents</T>
                  </EmptyTitle>
                  <EmptyDescription>
                    <T>
                      Running threads, waiting runs, and active swarms appear here with live status.
                    </T>
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="flex min-w-0 flex-col gap-6">
                {rooms.map((room) => (
                  <OfficeRoom
                    key={room.roomId}
                    room={room}
                    liveKeys={liveKeys}
                    nowMs={nowMs}
                    onOpen={openThread}
                    onEnterDone={handleEnterDone}
                    onFinishHoldDone={handleFinishHoldDone}
                    onExitDone={handleExitDone}
                  />
                ))}
              </div>
            )}
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}
