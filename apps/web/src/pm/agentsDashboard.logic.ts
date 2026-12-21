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
import { commandDisplayText } from "@t3tools/client-runtime/work-log/command-label";
import {
  toolItemForDisplay,
  workEntryFileLabel,
  type WorkLogPresentationEntry,
  type WorkLogToolLifecycleStatus,
} from "@t3tools/client-runtime/work-log/presentation";
import { workEntryRowLabel } from "@t3tools/client-runtime/work-log/thread-feed";
import { extractToolActivityPresentation } from "@t3tools/client-runtime/work-log/tool-presentation";
import type {
  EnvironmentId,
  OrchestrationV2PendingRuntimeRequestSummary,
  OrchestrationV2TurnItem,
  OrchestrationV2TurnItemStatus,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type { PmIndex } from "@t3tools/pm/client";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import { dynamicToolTitle, formatSearchToolLabel } from "@t3tools/shared/toolActivityCopy";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";

export type AgentMood = "working" | "waiting" | "needsInput" | "done" | "failed";
export type ProviderSkin = "claude" | "codex" | "antigravity" | "other";

export interface AgentCard {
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
}

const MAX_LIVE_AGENT_PROJECTIONS = 12;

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

export function countSwarmActiveMembers(group: Extract<AgentGroup, { kind: "swarm" }>): {
  readonly active: number;
  readonly total: number;
} {
  let active = isAgentMoodActive(group.coordinator.mood) ? 1 : 0;
  for (const worker of group.workers) {
    if (isAgentMoodActive(worker.mood)) active += 1;
  }
  return { active, total: 1 + group.workers.length };
}

export function selectLiveProjectionKeys(
  groups: ReadonlyArray<AgentGroup>,
  limit = MAX_LIVE_AGENT_PROJECTIONS,
): ReadonlySet<string> {
  const activeCards: Array<AgentCard> = [];
  for (const group of groups) {
    if (group.kind === "swarm") {
      if (isAgentMoodActive(group.coordinator.mood)) activeCards.push(group.coordinator);
      for (const worker of group.workers) {
        if (isAgentMoodActive(worker.mood)) activeCards.push(worker);
      }
    } else if (isAgentMoodActive(group.agent.mood)) {
      activeCards.push(group.agent);
    }
  }
  activeCards.sort((left, right) => {
    if (left.updatedAt === right.updatedAt) return left.threadKey.localeCompare(right.threadKey);
    return right.updatedAt.localeCompare(left.updatedAt);
  });
  return new Set(activeCards.slice(0, Math.max(0, limit)).map((card) => card.threadKey));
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
    readonly group: Extract<AgentGroup, { kind: "swarm" }>;
  }> = [];

  for (const [coordinatorKey, workerIds] of pmIndex.swarmWorkersByCoordinator) {
    const coordinatorShell = shellsByKey.get(coordinatorKey);
    if (!coordinatorShell) continue;

    const workerShells: Array<EnvironmentThreadShell> = [];
    let anyWorkerActive = false;
    for (const workerId of workerIds) {
      const workerKey = scopedThreadKey({
        environmentId: coordinatorShell.environmentId,
        threadId: workerId,
      });
      const workerShell = shellsByKey.get(workerKey);
      if (!workerShell) continue;
      workerShells.push(workerShell);
      if (activeShellKeys.has(workerKey)) {
        anyWorkerActive = true;
      }
    }

    const coordinatorActive = activeShellKeys.has(coordinatorKey);
    if (!coordinatorActive && !anyWorkerActive) continue;
    if (workerShells.length === 0) continue;

    claimedKeys.add(coordinatorKey);
    for (const workerShell of workerShells) {
      claimedKeys.add(
        scopedThreadKey({ environmentId: workerShell.environmentId, threadId: workerShell.id }),
      );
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
      group: {
        kind: "swarm",
        coordinator: coordinatorCard,
        workers: workerCards,
      },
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

  return {
    text: resolveText(resolve, LABEL_THINKING),
    kind: "thinking",
    key: "thinking",
  };
}

function deriveAgentRunStepCount(structure: ThreadStructure | null | undefined): number {
  const runItems = activeRunTurnItems(structure);
  let count = 0;
  for (const item of runItems) {
    if (isToolTurnItem(item)) count += 1;
  }
  return count;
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
): AgentLiveSummary {
  return {
    step: deriveAgentStep(card, structure, resolve),
    tokens: deriveAgentTokenStats(structure),
    stepCount: deriveAgentRunStepCount(structure),
  };
}
