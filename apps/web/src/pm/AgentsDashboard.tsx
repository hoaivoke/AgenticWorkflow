import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  BotIcon,
  ClockIcon,
  FolderGit2Icon,
  GitBranchIcon,
  LayersIcon,
  UsersRoundIcon,
} from "lucide-react";
import { memo, useState } from "react";

import { isElectron } from "~/env";
import { Badge } from "../components/ui/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { ScrollArea } from "../components/ui/scroll-area";
import { SidebarInset } from "../components/ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../components/WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { WorkspacePageHeader } from "../components/WorkspacePageHeader";
import { useNowMinute } from "../hooks/useNowMinute";
import { useStableCallback } from "../hooks/useStableCallback";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useQuietThreadProjection } from "../state/entities";
import { environmentProjects } from "../state/projects";
import { providersByEnvironmentIgnoringCheckedAtAtom } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { AgentMascot } from "./AgentMascot";
import {
  countSwarmActiveMembers,
  deriveAgentLiveSummary,
  formatAgentElapsed,
  formatWorktreeFolderName,
  isAgentMoodActive,
  selectLiveProjectionKeys,
  toAgentGroups,
  type AgentCard,
  type AgentGroup,
  type AgentMood,
  type AgentStep,
  type AgentTokenStats,
  type ProviderSkin,
} from "./agentsDashboard.logic";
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

function SpeechBubble({ step }: { readonly step: AgentStep }) {
  const isAlert = step.kind === "alert";
  const isFailed = step.kind === "failed";
  const isCommand = step.kind === "command";
  const isMuted = step.kind === "thinking" || step.kind === "waiting";
  const hasDetail = step.detail !== undefined;

  return (
    <div
      data-mascot-part="bubble"
      className={cn(
        // Narrow cards: overlay the upper wall area with tail pointing down at the bot's head.
        // Wide cards (>= 36rem, e.g. coordinator): sit beside the fixed-width room pointing left.
        "pointer-events-none absolute top-2 left-[18%] z-10 flex min-w-0 max-w-[76%] items-center rounded-lg border px-2.5 py-1.5 text-xs leading-snug shadow-sm backdrop-blur-xs @[36rem]:pointer-events-auto @[36rem]:relative @[36rem]:inset-auto @[36rem]:min-h-14 @[36rem]:max-w-none @[36rem]:flex-1 @[36rem]:px-3 @[36rem]:py-2 @[36rem]:shadow-xs @[36rem]:backdrop-blur-none",
        isAlert
          ? "border-warning/65 bg-card/92 text-warning-foreground @[36rem]:bg-warning/10"
          : isFailed
            ? "border-destructive/55 bg-card/92 text-destructive-foreground @[36rem]:bg-destructive/10"
            : "border-border/85 bg-card/88 text-foreground @[36rem]:bg-background/90",
      )}
    >
      {/* Left-pointing comic tail on wide cards */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute top-5 -left-1.5 hidden size-2.5 rotate-45 border-b border-l @[36rem]:block",
          isAlert
            ? "border-warning/65 bg-warning/10"
            : isFailed
              ? "border-destructive/55 bg-destructive/10"
              : "border-border/85 bg-background",
        )}
      />
      {/* Down-pointing comic tail on narrow cards, aimed at the bot's head */}
      <span
        aria-hidden="true"
        className={cn(
          "pointer-events-none absolute -bottom-1.5 left-7 block size-2.5 rotate-45 border-r border-b @[36rem]:hidden",
          isAlert
            ? "border-warning/65 bg-card"
            : isFailed
              ? "border-destructive/55 bg-card"
              : "border-border/85 bg-card",
        )}
      />
      <div className="relative flex min-w-0 flex-1 items-start gap-1.5">
        {isAlert ? (
          <AlertTriangleIcon
            aria-hidden="true"
            className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p
            className={cn(
              "min-w-0 break-words",
              hasDetail ? "truncate font-medium" : "line-clamp-2 @[36rem]:line-clamp-3",
              isCommand && "font-mono text-2xs",
              isMuted && "italic text-muted-foreground",
            )}
          >
            {step.text}
          </p>
          {step.detail ? (
            <p
              className={cn(
                "min-w-0 break-words line-clamp-2 opacity-90",
                step.detailMono && "font-mono text-2xs",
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

function AgentStatsRow({
  tokens,
  elapsed,
  stepCount,
}: {
  readonly tokens: AgentTokenStats | null;
  readonly elapsed: string | null;
  readonly stepCount: number;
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
        ? `${formatTokens(tokens.usedTokens, locale)} / ${formatTokens(tokens.maxTokens, locale)} (${tokens.usedPercentage}%)`
        : formatTokens(tokens.usedTokens, locale);

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/50 pt-2 text-2xs text-muted-foreground tabular-nums">
      {contextLabel ? <span className="truncate font-mono">{contextLabel}</span> : null}
      {tokens?.outputTokens != null ? (
        <span className="inline-flex items-center gap-0.5 font-mono">
          <ArrowUpIcon aria-hidden="true" className="size-3 shrink-0" />
          {formatTokens(tokens.outputTokens, locale)}
        </span>
      ) : null}
      {elapsed ? (
        <span className="inline-flex items-center gap-1">
          <ClockIcon aria-hidden="true" className="size-3 shrink-0" />
          {elapsed}
        </span>
      ) : null}
      {hasSteps ? (
        <span className="inline-flex items-center gap-1">
          <LayersIcon aria-hidden="true" className="size-3 shrink-0" />
          {gt`${plural(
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

interface AgentCardTileProps {
  readonly threadKey: string;
  readonly title: string;
  readonly memberName: string | undefined;
  readonly skin: ProviderSkin;
  readonly model: string;
  readonly mood: AgentMood;
  readonly projectName: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly doing: string;
  readonly activityTick: number;
  readonly activityStartedAt: string | null;
  readonly waitingForWorkers: ReadonlyArray<string> | undefined;
  readonly subscribeLive: boolean;
  readonly nowMs: number;
  readonly role: "coordinator" | "worker" | "solo";
  readonly onOpen: (threadKey: string) => void;
}

const AgentCardTile = memo(function AgentCardTile({
  threadKey,
  title,
  memberName,
  skin,
  model,
  mood,
  projectName,
  branch,
  worktreePath,
  doing,
  activityTick,
  activityStartedAt,
  waitingForWorkers,
  subscribeLive,
  nowMs,
  role,
  onOpen,
}: AgentCardTileProps) {
  const gt = useGT();
  const m = useMessages();
  const threadRef = subscribeLive ? parseScopedThreadKey(threadKey) : null;
  const liveThread = useQuietThreadProjection(threadRef);
  const live = deriveAgentLiveSummary(
    {
      mood,
      doing,
      ...(waitingForWorkers !== undefined ? { waitingForWorkers } : {}),
    },
    liveThread?.projection,
    m,
  );

  const activityKey = `${activityTick}:${live.step?.key ?? ""}`;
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
    burstState.phase === 1
      ? "pm-mascot-burst-a"
      : burstState.phase === 2
        ? "pm-mascot-burst-b"
        : undefined;

  const displayName = memberName ? `@${memberName}` : title;
  const worktreeName = formatWorktreeFolderName(worktreePath);
  const locationBranch = branch ?? worktreeName;
  const elapsed = isAgentMoodActive(mood) ? formatAgentElapsed(activityStartedAt, nowMs) : null;

  return (
    <button
      type="button"
      onClick={() => onOpen(threadKey)}
      data-agent-card={threadKey}
      data-agent-mood={mood}
      className={cn(
        "@container group flex w-full min-w-0 flex-col gap-2.5 rounded-lg border bg-card/80 p-3 text-left transition-colors outline-none hover:border-foreground/20 hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        mood === "needsInput" && "border-warning/50",
        mood === "failed" && "border-destructive/40",
        mood === "done" && "opacity-80",
        burstClass,
      )}
    >
      {/* Header: identity, role/mood badges, model & workspace location */}
      <div className="flex min-w-0 flex-col gap-1">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {displayName}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            {role === "coordinator" ? (
              <Badge variant="outline" size="sm">
                <T>Coordinator</T>
              </Badge>
            ) : null}
            <Badge variant={MOOD_BADGE_VARIANT[mood]} size="sm">
              {moodLabel(mood, gt)}
            </Badge>
          </div>
        </div>

        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs text-muted-foreground">
          <span className="max-w-full truncate font-mono">{model}</span>
          {projectName ? (
            <span className="min-w-0 truncate text-foreground/80">{projectName}</span>
          ) : null}
          {locationBranch ? (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1 truncate font-mono">
              {branch ? (
                <GitBranchIcon aria-hidden="true" className="size-3 shrink-0" />
              ) : (
                <FolderGit2Icon aria-hidden="true" className="size-3 shrink-0" />
              )}
              <span className="truncate">{locationBranch}</span>
            </span>
          ) : null}
        </div>
      </div>

      {/* Stage: full-width room with top overlay bubble on narrow cards; fixed-width room + side bubble on wide cards */}
      <div className="relative flex min-w-0 items-center @[36rem]:gap-4">
        <AgentMascot skin={skin} mood={mood} className="w-full @[36rem]:w-84 @[36rem]:max-w-88" />
        {live.step ? <SpeechBubble step={live.step} /> : null}
      </div>

      {/* Compact stats row */}
      <AgentStatsRow tokens={live.tokens} elapsed={elapsed} stepCount={live.stepCount} />
    </button>
  );
});

function renderAgentCard(
  card: AgentCard,
  role: "coordinator" | "worker" | "solo",
  liveKeys: ReadonlySet<string>,
  nowMs: number,
  onOpen: (threadKey: string) => void,
) {
  return (
    <AgentCardTile
      key={card.threadKey}
      threadKey={card.threadKey}
      title={card.title}
      memberName={card.memberName}
      skin={card.skin}
      model={card.model}
      mood={card.mood}
      projectName={card.projectName}
      branch={card.branch}
      worktreePath={card.worktreePath}
      doing={card.doing}
      activityTick={card.activityTick}
      activityStartedAt={card.activityStartedAt}
      waitingForWorkers={card.waitingForWorkers}
      subscribeLive={liveKeys.has(card.threadKey)}
      nowMs={nowMs}
      role={role}
      onOpen={onOpen}
    />
  );
}

function SwarmSection({
  group,
  liveKeys,
  nowMs,
  onOpen,
}: {
  readonly group: Extract<AgentGroup, { kind: "swarm" }>;
  readonly liveKeys: ReadonlySet<string>;
  readonly nowMs: number;
  readonly onOpen: (threadKey: string) => void;
}) {
  const gt = useGT();
  const counts = countSwarmActiveMembers(group);

  return (
    <section
      aria-label={group.coordinator.title}
      className="flex min-w-0 flex-col gap-3 rounded-xl border border-border/70 bg-card/30 p-3 sm:p-4"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <UsersRoundIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <h2 className="min-w-0 truncate text-sm font-semibold text-foreground">
            {group.coordinator.title}
          </h2>
        </div>
        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
          {gt`${{ active: counts.active }}/${{ total: counts.total }} active`}
        </span>
      </div>

      {renderAgentCard(group.coordinator, "coordinator", liveKeys, nowMs, onOpen)}

      <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {group.workers.map((worker) => renderAgentCard(worker, "worker", liveKeys, nowMs, onOpen))}
      </div>
    </section>
  );
}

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

  const groups = toAgentGroups(shells, projects, pmIndex, {
    providersByEnvironment,
    resolve: m,
  });
  const liveKeys = selectLiveProjectionKeys(groups);

  const openThread = useStableCallback((threadKey: string) => {
    const ref = parseScopedThreadKey(threadKey);
    if (!ref) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(ref),
    });
  });

  const swarmGroups = groups.filter(
    (group): group is Extract<AgentGroup, { kind: "swarm" }> => group.kind === "swarm",
  );
  const soloGroups = groups.filter(
    (group): group is Extract<AgentGroup, { kind: "solo" }> => group.kind === "solo",
  );

  let totalAgents = 0;
  let needsInputCount = 0;
  for (const group of groups) {
    if (group.kind === "swarm") {
      totalAgents += 1 + group.workers.length;
      if (group.coordinator.mood === "needsInput") needsInputCount += 1;
      for (const worker of group.workers) {
        if (worker.mood === "needsInput") needsInputCount += 1;
      }
    } else {
      totalAgents += 1;
      if (group.agent.mood === "needsInput") needsInputCount += 1;
    }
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
          <WorkspacePageContainer width="expanded">
            {groups.length === 0 ? (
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
                {swarmGroups.length > 0 ? (
                  <div className="flex min-w-0 flex-col gap-4">
                    {swarmGroups.map((group) => (
                      <SwarmSection
                        key={group.coordinator.threadKey}
                        group={group}
                        liveKeys={liveKeys}
                        nowMs={nowMs}
                        onOpen={openThread}
                      />
                    ))}
                  </div>
                ) : null}

                {soloGroups.length > 0 ? (
                  <section className="flex min-w-0 flex-col gap-3">
                    {swarmGroups.length > 0 ? (
                      <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                        <T>Solo agents</T>
                      </h2>
                    ) : null}
                    <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                      {soloGroups.map((group) =>
                        renderAgentCard(group.agent, "solo", liveKeys, nowMs, openThread),
                      )}
                    </div>
                  </section>
                ) : null}
              </div>
            )}
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
    </SidebarInset>
  );
}
