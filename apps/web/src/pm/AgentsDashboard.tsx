import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useMessages } from "gt-react";
import { BotIcon, FolderGit2Icon, GitBranchIcon, UsersRoundIcon } from "lucide-react";
import { memo } from "react";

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
import { useStableCallback } from "../hooks/useStableCallback";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { environmentProjects } from "../state/projects";
import { providersByEnvironmentIgnoringCheckedAtAtom } from "../state/server";
import { buildThreadRouteParams } from "../threadRoutes";
import { AgentMascot } from "./AgentMascot";
import {
  formatWorktreeFolderName,
  toAgentGroups,
  type AgentCard,
  type AgentGroup,
  type AgentMood,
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
  role,
  onOpen,
}: AgentCardTileProps) {
  const gt = useGT();
  const displayName = memberName ? `@${memberName}` : title;
  const worktreeName = formatWorktreeFolderName(worktreePath);
  const locationBranch = branch ?? worktreeName;

  return (
    <button
      type="button"
      onClick={() => onOpen(threadKey)}
      data-agent-card={threadKey}
      data-agent-mood={mood}
      className={cn(
        "group flex w-full min-w-0 items-start gap-3 rounded-lg border bg-card/80 p-3 text-left transition-colors outline-none hover:border-foreground/20 hover:bg-card focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        mood === "needsInput" && "border-warning/50",
        mood === "failed" && "border-destructive/40",
        mood === "done" && "opacity-80",
      )}
    >
      <AgentMascot skin={skin} mood={mood} activityTick={activityTick} className="mt-0.5 size-10" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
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

        <p className="min-w-0 truncate text-xs text-muted-foreground">{doing}</p>
      </div>
    </button>
  );
});

function renderAgentCard(
  card: AgentCard,
  role: "coordinator" | "worker" | "solo",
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
      role={role}
      onOpen={onOpen}
    />
  );
}

function SwarmSection({
  group,
  onOpen,
}: {
  readonly group: Extract<AgentGroup, { kind: "swarm" }>;
  readonly onOpen: (threadKey: string) => void;
}) {
  const gt = useGT();
  const activeWorkers = group.workers.filter((worker) => worker.mood !== "done").length;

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
        <span className="shrink-0 text-2xs text-muted-foreground">
          {gt`${plural(
            { count: group.workers.length },
            {
              one: part`${{ active: activeWorkers }}/${{ count: group.workers.length }} worker active`,
              other: part`${{ active: activeWorkers }}/${{ count: group.workers.length }} workers active`,
            },
          )}`}
        </span>
      </div>

      {renderAgentCard(group.coordinator, "coordinator", onOpen)}

      <div className="grid min-w-0 grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
        {group.workers.map((worker) => renderAgentCard(worker, "worker", onOpen))}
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

  const groups = toAgentGroups(shells, projects, pmIndex, {
    providersByEnvironment,
    resolve: m,
  });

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
                    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {soloGroups.map((group) => renderAgentCard(group.agent, "solo", openThread))}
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
