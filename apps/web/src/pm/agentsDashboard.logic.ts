import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type {
  EnvironmentId,
  OrchestrationV2PendingRuntimeRequestSummary,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type { PmIndex } from "@t3tools/pm/client";
import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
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
}

export type AgentGroup =
  | { kind: "swarm"; coordinator: AgentCard; workers: AgentCard[] }
  | { kind: "solo"; agent: AgentCard };

export interface ProviderDriverRef {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
}

export interface AgentGroupsOptions {
  readonly providersByEnvironment?: ReadonlyMap<EnvironmentId, ReadonlyArray<ProviderDriverRef>>;
  readonly resolve?: MessageResolver;
}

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
const LABEL_QUEUED = msg("Queued");
const LABEL_WAITING = msg("Waiting");
const LABEL_WAITING_ON_WORKERS = msg("Waiting for swarm workers");
const LABEL_FAILED = msg("Run failed");
const LABEL_DONE = msg("Done");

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

function resolveText(resolve: MessageResolver, message: string): string {
  return resolve(message) ?? message;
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
  options: { readonly isSwarmWorker: boolean; readonly waitingOnWorkers: boolean },
): AgentCard {
  const threadKey = scopedThreadKey({ environmentId: shell.environmentId, threadId: shell.id });
  const driver =
    driverLookup.get(`${shell.environmentId}:${shell.providerInstanceId}`) ??
    shell.latestRun?.providerStarting?.driver ??
    shell.providerInstanceId;
  const mood = deriveAgentMood(shell, { waitingOnWorkers: options.waitingOnWorkers });
  const project = projectLookup.get(`${shell.environmentId}:${shell.projectId}`);
  const memberName = options.isSwarmWorker ? extractSwarmMemberName(shell.title) : undefined;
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

    const waitingOnWorkers = !coordinatorActive && anyWorkerActive;
    const coordinatorCard = toAgentCard(coordinatorShell, projectLookup, driverLookup, resolve, {
      isSwarmWorker: false,
      waitingOnWorkers,
    });
    const workerCards = workerShells.map((workerShell) =>
      toAgentCard(workerShell, projectLookup, driverLookup, resolve, {
        isSwarmWorker: true,
        waitingOnWorkers: false,
      }),
    );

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
