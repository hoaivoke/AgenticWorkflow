import type { ProviderInteractionMode, RuntimeMode } from "@t3tools/contracts";
import { TIER_ORDER, type EligibleTierOption, type Tier } from "@t3tools/pipelines";

import type { SwarmWorkspaceMode } from "./SwarmStore.ts";

/** Hard ceiling for automatic multi-task fanout (explicit `n` is still respected). */
const MAX_AUTO_WORKERS = 6;
/** Slots per eligible account by remaining quota; one provider is never hard-capped at 1 unless quota is low. */
const SLOTS_HEALTHY_OR_UNKNOWN = 3;
const SLOTS_MODERATE = 2;
const SLOTS_LOW = 1;
const MODERATE_QUOTA_THRESHOLD = 40;
/** At or below this, an account gets one slot, and a primary shares its new workers. */
export const LOW_QUOTA_THRESHOLD = 15;

export interface EligibleCapacityOption {
  readonly instanceId: string;
  readonly model: string;
  readonly remainingPercent: number | undefined;
}

export interface SwarmSizingInput {
  readonly baseName: string;
  readonly brief: string;
  readonly tasks?: ReadonlyArray<string> | undefined;
  readonly requestedCopies?: number | undefined;
  readonly independent?: boolean | undefined;
  /** A read-only worker never collides with another writer. */
  readonly readOnly?: boolean | undefined;
  readonly requestedWorkspace?: SwarmWorkspaceMode | undefined;
  readonly canUseWorktree: boolean;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly eligibleOptions: ReadonlyArray<EligibleCapacityOption>;
  readonly activeWorkersByInstance?: ReadonlyMap<string, number> | undefined;
}

export interface PlannedSwarmSlice {
  readonly workerName: string;
  readonly tasks: ReadonlyArray<string>;
  readonly sliceBrief: string;
  /** Index into `input.eligibleOptions`, or `null` when no routed option pool was provided. */
  readonly optionIndex: number | null;
}

export interface SwarmSizingPlan {
  readonly slices: ReadonlyArray<PlannedSwarmSlice>;
  readonly workspaceMode: SwarmWorkspaceMode;
  readonly rationale: string | null;
  readonly independentGroupCount: number;
  readonly availableCapacity: number;
}

const DEPENDENCY_RE =
  /\b(?:depends?\s+on|after\s+(?:step|task)\s*#?(\d+)|blocked\s+by|requires?\s+(?:step|task)\s*#?(\d+)|must\s+follow\s+(?:step|task)\s*#?(\d+)|sequential(?:ly)?)\b/iu;

const FILE_PATH_RE =
  /(?:^|[\s`"'([])((?:[a-zA-Z0-9._-]+\/)*[a-zA-Z0-9._-]+\.[a-zA-Z][a-zA-Z0-9]{0,7})(?=$|[\s`"'),:\]])/gu;

function extractFileTargets(task: string): ReadonlyArray<string> {
  const cleaned = task.replace(/https?:\/\/\S+/gu, "");
  const files = new Set<string>();
  for (const match of cleaned.matchAll(FILE_PATH_RE)) {
    const raw = match[1]?.replace(/^\.\//, "");
    if (!raw) continue;
    // Skip short numeric/domain-like tokens that aren't plausible repo file paths.
    if (/^\d+\.\d+$/u.test(raw)) continue;
    files.add(raw);
  }
  return [...files];
}

function slotsForQuota(remainingPercent: number | undefined): number {
  if (remainingPercent === undefined) return SLOTS_HEALTHY_OR_UNKNOWN;
  if (remainingPercent <= 0) return 0;
  if (remainingPercent <= LOW_QUOTA_THRESHOLD) return SLOTS_LOW;
  if (remainingPercent <= MODERATE_QUOTA_THRESHOLD) return SLOTS_MODERATE;
  return SLOTS_HEALTHY_OR_UNKNOWN;
}

interface AccountCapacity {
  readonly instanceId: string;
  readonly optionIndex: number;
  readonly baseSlots: number;
  readonly availableSlots: number;
  readonly remainingPercent: number | undefined;
}

function computeCapacity(
  eligibleOptions: ReadonlyArray<EligibleCapacityOption>,
  activeWorkersByInstance?: ReadonlyMap<string, number>,
): { readonly accounts: ReadonlyArray<AccountCapacity>; readonly totalSlots: number } {
  if (eligibleOptions.length === 0) {
    const busy = activeWorkersByInstance
      ? [...activeWorkersByInstance.values()].reduce((sum, n) => sum + n, 0)
      : 0;
    return {
      accounts: [],
      totalSlots: Math.max(1, SLOTS_HEALTHY_OR_UNKNOWN - busy),
    };
  }
  const seen = new Set<string>();
  const accounts: Array<AccountCapacity> = [];
  eligibleOptions.forEach((option, optionIndex) => {
    if (seen.has(option.instanceId)) return;
    seen.add(option.instanceId);
    const baseSlots = slotsForQuota(option.remainingPercent);
    if (baseSlots === 0) return;
    const active = activeWorkersByInstance?.get(option.instanceId) ?? 0;
    accounts.push({
      instanceId: option.instanceId,
      optionIndex,
      baseSlots,
      availableSlots: Math.max(0, baseSlots - active),
      remainingPercent: option.remainingPercent,
    });
  });
  const summed = accounts.reduce((sum, account) => sum + account.availableSlots, 0);
  return {
    accounts,
    totalSlots: accounts.length === 0 ? 1 : Math.max(1, Math.min(summed, MAX_AUTO_WORKERS)),
  };
}

function groupIndependentTasks(
  tasks: ReadonlyArray<string>,
  options: { readonly independent: boolean; readonly groupSharedFiles: boolean },
): {
  readonly groups: ReadonlyArray<ReadonlyArray<string>>;
  readonly linkedByDependency: boolean;
  readonly linkedBySharedFile: boolean;
} {
  if (tasks.length <= 1 || !options.independent) {
    return {
      groups: tasks.length === 0 ? [] : [tasks],
      linkedByDependency: tasks.length > 1 && !options.independent,
      linkedBySharedFile: false,
    };
  }

  const parent = tasks.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    let current = index;
    while (parent[current] !== root) {
      const next = parent[current]!;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return false;
    if (ra < rb) parent[rb] = ra;
    else parent[ra] = rb;
    return true;
  };

  let linkedByDependency = false;
  let linkedBySharedFile = false;

  tasks.forEach((task, index) => {
    const dep = DEPENDENCY_RE.exec(task);
    if (dep !== null) {
      const refNum = Number(dep[1] ?? dep[2] ?? dep[3] ?? "");
      if (
        Number.isInteger(refNum) &&
        refNum >= 1 &&
        refNum <= tasks.length &&
        refNum - 1 !== index
      ) {
        if (union(index, refNum - 1)) linkedByDependency = true;
      } else if (index > 0) {
        if (union(index, index - 1)) linkedByDependency = true;
      } else if (tasks.length > 1) {
        if (union(index, 1)) linkedByDependency = true;
      }
    }
  });

  if (options.groupSharedFiles) {
    const ownerByFile = new Map<string, number>();
    tasks.forEach((task, index) => {
      for (const file of extractFileTargets(task)) {
        const previous = ownerByFile.get(file);
        if (previous !== undefined) {
          if (union(index, previous)) linkedBySharedFile = true;
        } else {
          ownerByFile.set(file, index);
        }
      }
    });
  }

  const byRoot = new Map<number, Array<string>>();
  tasks.forEach((task, index) => {
    const root = find(index);
    const bucket = byRoot.get(root) ?? [];
    bucket.push(task);
    byRoot.set(root, bucket);
  });

  return {
    groups: [...byRoot.entries()].toSorted(([a], [b]) => a - b).map(([, items]) => items),
    linkedByDependency,
    linkedBySharedFile,
  };
}

/** Pack work groups into `workerCount` non-empty buckets without splitting any group or dropping any task. */
function packGroups(
  groups: ReadonlyArray<ReadonlyArray<string>>,
  workerCount: number,
): ReadonlyArray<ReadonlyArray<string>> {
  if (workerCount <= 1) return [groups.flat()];
  if (workerCount >= groups.length) return groups;
  const buckets: Array<{ tasks: Array<string>; load: number }> = Array.from(
    { length: workerCount },
    () => ({ tasks: [], load: 0 }),
  );
  // Assign larger groups first to the lightest bucket, keeping original order inside each bucket.
  const indexed = groups
    .map((items, index) => ({ items, index }))
    .toSorted((a, b) => b.items.length - a.items.length || a.index - b.index);
  const bucketEntries: Array<
    Array<{ readonly items: ReadonlyArray<string>; readonly index: number }>
  > = Array.from({ length: workerCount }, () => []);
  for (const entry of indexed) {
    let best = 0;
    for (let i = 1; i < buckets.length; i++) {
      if (buckets[i]!.load < buckets[best]!.load) best = i;
    }
    bucketEntries[best]!.push(entry);
    buckets[best]!.load += entry.items.length;
  }
  return bucketEntries
    .map((entries) => entries.toSorted((a, b) => a.index - b.index))
    .toSorted((a, b) => (a[0]?.index ?? 0) - (b[0]?.index ?? 0))
    .map((entries) => entries.flatMap((entry) => entry.items));
}

/** Partition flat tasks evenly across `workerCount` contiguous buckets (used when explicit `n` is given). */
function partitionEvenly(
  tasks: ReadonlyArray<string>,
  workerCount: number,
): ReadonlyArray<ReadonlyArray<string>> {
  if (workerCount <= 1) return [tasks];
  const buckets: Array<ReadonlyArray<string>> = [];
  const baseSize = Math.floor(tasks.length / workerCount);
  const remainder = tasks.length % workerCount;
  let offset = 0;
  for (let i = 0; i < workerCount; i++) {
    const size = baseSize + (i < remainder ? 1 : 0);
    buckets.push(tasks.slice(offset, offset + size));
    offset += size;
  }
  return buckets;
}

/**
 * The accounts that share new workers once the primary is low, least recently assigned first.
 * `accountOptions` holds each account's best option in rank order, the primary's included.
 */
export function splitAcrossAccounts(input: {
  readonly primaryOption: EligibleTierOption;
  readonly accountOptions: ReadonlyArray<EligibleTierOption>;
  readonly tier: Tier;
  readonly escalate: number;
  /** The account of each earlier worker, oldest first. */
  readonly assignedInstanceIds: ReadonlyArray<string>;
}): ReadonlyArray<EligibleTierOption> {
  const lowestTier = Math.min(
    TIER_ORDER.indexOf(input.primaryOption.tier),
    TIER_ORDER.indexOf(input.tier) + input.escalate,
  );
  const capable = input.accountOptions.filter(
    (option) => TIER_ORDER.indexOf(option.tier) >= lowestTier,
  );
  const healthy = capable.filter(
    (option) =>
      option.remainingPercent === undefined || option.remainingPercent > LOW_QUOTA_THRESHOLD,
  );
  const lastAssigned = (option: EligibleTierOption) =>
    input.assignedInstanceIds.lastIndexOf(option.selection.instanceId);
  return (healthy.length > 0 ? healthy : capable).toSorted(
    (a, b) => lastAssigned(a) - lastAssigned(b),
  );
}

function pickOptionIndices(
  workerCount: number,
  accounts: ReadonlyArray<AccountCapacity>,
  eligibleCount: number,
): ReadonlyArray<number | null> {
  if (eligibleCount === 0) return Array.from({ length: workerCount }, () => null);
  if (accounts.length === 0) return Array.from({ length: workerCount }, () => 0);
  const remaining = accounts.map((account) => ({
    optionIndex: account.optionIndex,
    slots: Math.max(1, account.availableSlots),
  }));
  const chosen: Array<number> = [];
  let cursor = 0;
  for (let i = 0; i < workerCount; i++) {
    let picked: number | undefined;
    for (let step = 0; step < remaining.length; step++) {
      const candidate = remaining[(cursor + step) % remaining.length]!;
      if (candidate.slots > 0) {
        candidate.slots -= 1;
        picked = candidate.optionIndex;
        cursor = (cursor + step + 1) % remaining.length;
        break;
      }
    }
    if (picked === undefined) {
      picked = remaining[i % remaining.length]!.optionIndex;
    }
    chosen.push(picked);
  }
  return chosen;
}

function renderSliceBrief(
  assignedTasks: ReadonlyArray<string>,
  sliceIndex: number,
  totalSlices: number,
  brief: string,
): string {
  if (assignedTasks.length === 0) return brief;
  if (assignedTasks.length === 1) {
    return totalSlices === 1
      ? `Your assigned task: ${assignedTasks[0]}\n\n${brief}`
      : `Your assigned slice (${sliceIndex + 1}/${totalSlices}): ${assignedTasks[0]}\n\n${brief}`;
  }
  const list = assignedTasks.map((task, idx) => `${idx + 1}. ${task}`).join("\n");
  return totalSlices === 1
    ? `Your assigned tasks (${assignedTasks.length}, complete all):\n${list}\n\n${brief}`
    : `Your assigned slice (${sliceIndex + 1}/${totalSlices}, complete all ${assignedTasks.length} tasks):\n${list}\n\n${brief}`;
}

/**
 * Rule-based Swarm sizing: honors explicit `n`, keeps single/dependent tasks together,
 * uses eligible capacity without capping 1 provider at 1 worker, and prevents writer collisions.
 */
export function planSwarmSizing(input: SwarmSizingInput): SwarmSizingPlan {
  const tasks = input.tasks ?? [];
  const isWriter = input.interactionMode !== "plan" && input.readOnly !== true;
  const capacity = computeCapacity(input.eligibleOptions, input.activeWorkersByInstance);

  // Case 1: no tasks list provided.
  if (tasks.length === 0) {
    const count =
      input.requestedCopies !== undefined && input.requestedCopies > 1 ? input.requestedCopies : 1;
    const workspaceMode: SwarmWorkspaceMode = input.requestedWorkspace ?? "inherit";
    const optionIndices = pickOptionIndices(count, capacity.accounts, input.eligibleOptions.length);
    const slices: Array<PlannedSwarmSlice> = Array.from({ length: count }, (_, i) => ({
      workerName: count === 1 ? input.baseName : `${input.baseName}-${i + 1}`,
      tasks: [],
      sliceBrief: input.brief,
      optionIndex: optionIndices[i] ?? null,
    }));
    return {
      slices,
      workspaceMode,
      rationale: count > 1 ? `${count} workers (explicit n=${count}).` : null,
      independentGroupCount: 1,
      availableCapacity: capacity.totalSlots,
    };
  }

  // Case 2: explicit copy count requested alongside tasks.
  if (input.requestedCopies !== undefined) {
    const workerCount = Math.max(1, Math.min(input.requestedCopies, tasks.length));
    const buckets = partitionEvenly(tasks, workerCount);
    let workspaceMode: SwarmWorkspaceMode = input.requestedWorkspace ?? "inherit";
    const notes: Array<string> = [`explicit n=${input.requestedCopies}`];
    if (input.requestedCopies > tasks.length) {
      notes.push(`capped to ${tasks.length} task${tasks.length === 1 ? "" : "s"}`);
    }
    if (tasks.length > workerCount) {
      notes.push(`grouped ${tasks.length} tasks without dropping any`);
    }
    if (
      workerCount > 1 &&
      isWriter &&
      input.requestedWorkspace === undefined &&
      input.canUseWorktree
    ) {
      workspaceMode = "worktree";
      notes.push("auto-isolated parallel writers in worktrees");
    }
    const optionIndices = pickOptionIndices(
      workerCount,
      capacity.accounts,
      input.eligibleOptions.length,
    );
    const slices = buckets.map((assigned, i) => ({
      workerName: workerCount === 1 ? input.baseName : `${input.baseName}-${i + 1}`,
      tasks: assigned,
      sliceBrief: renderSliceBrief(assigned, i, workerCount, input.brief),
      optionIndex: optionIndices[i] ?? null,
    }));
    return {
      slices,
      workspaceMode,
      rationale: `${workerCount} worker${workerCount === 1 ? "" : "s"} (${notes.join("; ")}).`,
      independentGroupCount: tasks.length,
      availableCapacity: capacity.totalSlots,
    };
  }

  // Case 3: single task stays together.
  if (tasks.length === 1) {
    const workspaceMode: SwarmWorkspaceMode = input.requestedWorkspace ?? "inherit";
    const optionIndices = pickOptionIndices(1, capacity.accounts, input.eligibleOptions.length);
    return {
      slices: [
        {
          workerName: input.baseName,
          tasks,
          sliceBrief: renderSliceBrief(tasks, 0, 1, input.brief),
          optionIndex: optionIndices[0] ?? null,
        },
      ],
      workspaceMode,
      rationale: "1 worker (single task stays together).",
      independentGroupCount: 1,
      availableCapacity: capacity.totalSlots,
    };
  }

  // Case 4: automatic multi-task fanout.
  const grouped = groupIndependentTasks(tasks, {
    independent: input.independent ?? true,
    groupSharedFiles: isWriter,
  });
  const independentGroupCount = grouped.groups.length;
  let workerCount = Math.min(independentGroupCount, capacity.totalSlots, MAX_AUTO_WORKERS);
  let workspaceMode: SwarmWorkspaceMode = input.requestedWorkspace ?? "inherit";
  const reasons: Array<string> = [];

  if (input.independent === false) {
    reasons.push("tasks marked dependent");
  } else if (independentGroupCount < tasks.length) {
    const linkReasons = [
      ...(grouped.linkedByDependency ? ["task dependencies"] : []),
      ...(grouped.linkedBySharedFile ? ["shared writer file targets"] : []),
    ];
    reasons.push(
      `${independentGroupCount} independent group${independentGroupCount === 1 ? "" : "s"} from ${tasks.length} tasks (${linkReasons.join(" + ")})`,
    );
  } else {
    reasons.push(`${tasks.length} independent tasks`);
  }

  let constrainedByWriterPolicy = false;
  if (isWriter && workerCount > 1) {
    if (input.runtimeMode === "approval-required") {
      workerCount = 1;
      workspaceMode = input.requestedWorkspace ?? "inherit";
      constrainedByWriterPolicy = true;
      reasons.push("serialized to 1 writer under approval-required mode");
    } else if (input.requestedWorkspace === "inherit") {
      workerCount = 1;
      workspaceMode = "inherit";
      constrainedByWriterPolicy = true;
      reasons.push("serialized to 1 writer because workspace=inherit shares one working tree");
    } else if (input.requestedWorkspace === "worktree") {
      workspaceMode = "worktree";
      reasons.push("parallel writers isolated in worktrees");
    } else if (input.canUseWorktree) {
      workspaceMode = "worktree";
      reasons.push("auto-isolated parallel writers in worktrees");
    } else {
      workerCount = 1;
      workspaceMode = "inherit";
      constrainedByWriterPolicy = true;
      reasons.push("serialized to 1 writer because worktree isolation is unavailable");
    }
  } else if (!isWriter && workerCount > 1) {
    reasons.push("read-only role shares workspace safely");
  }

  if (workerCount < independentGroupCount) {
    if (!constrainedByWriterPolicy) {
      const accountCount = Math.max(1, capacity.accounts.length);
      reasons.push(
        `grouped to eligible capacity ${capacity.totalSlots} across ${accountCount} account${accountCount === 1 ? "" : "s"} without dropping tasks`,
      );
    } else {
      reasons.push("all tasks grouped without dropping any");
    }
  } else if (workerCount > 1) {
    const accountCount = Math.max(1, capacity.accounts.length);
    reasons.push(
      `eligible capacity ${capacity.totalSlots} across ${accountCount} account${accountCount === 1 ? "" : "s"}`,
    );
  }

  const buckets = packGroups(grouped.groups, workerCount);
  const optionIndices = pickOptionIndices(
    buckets.length,
    capacity.accounts,
    input.eligibleOptions.length,
  );
  const slices = buckets.map((assigned, i) => ({
    workerName: buckets.length === 1 ? input.baseName : `${input.baseName}-${i + 1}`,
    tasks: assigned,
    sliceBrief: renderSliceBrief(assigned, i, buckets.length, input.brief),
    optionIndex: optionIndices[i] ?? null,
  }));

  return {
    slices,
    workspaceMode,
    rationale: `${buckets.length} worker${buckets.length === 1 ? "" : "s"} (${reasons.join("; ")}).`,
    independentGroupCount,
    availableCapacity: capacity.totalSlots,
  };
}
