import { byteLength, sliceBytes } from "./SwarmBoardText.ts";

/** Hard UTF-8 byte caps keeping persisted progress and resume context concise and bounded. */
const PROGRESS_ASSIGNMENT_MAX_BYTES = 700;
const PROGRESS_ITEM_MAX_BYTES = 240;
const PROGRESS_NEXT_ACTION_MAX_BYTES = 280;
const PROGRESS_MAX_COMPLETED = 8;
const PROGRESS_MAX_VERIFIED_CHECKS = 6;
const PROGRESS_MAX_SELF_REPORTS = 4;
const PROGRESS_MAX_BLOCKERS = 6;
export const RESUME_CONTEXT_MAX_BYTES = 2_400;
const PROGRESS_LIST_MAX_BYTES = 4_000;

export type SwarmVerificationKind = "verified_check" | "self_report";
export type SwarmProgressSource = "initial" | "checkpoint" | "auto_fallback";

export interface SwarmVerificationEntry {
  readonly kind: SwarmVerificationKind;
  readonly summary: string;
  readonly command?: string | undefined;
  readonly exitCode?: number | undefined;
  readonly recordedAt: string;
}

export interface SwarmWorkerProgressRow {
  readonly swarmId: string;
  readonly memberName: string;
  readonly threadId: string;
  readonly assignment: string;
  readonly completed: ReadonlyArray<string>;
  readonly verification: ReadonlyArray<SwarmVerificationEntry>;
  readonly nextAction: string;
  readonly blockers: ReadonlyArray<string>;
  readonly source: SwarmProgressSource;
  readonly revision: number;
  readonly updatedAt: string;
}

export interface SwarmProgressPatch {
  readonly assignment?: string | undefined;
  readonly completed?: ReadonlyArray<string> | undefined;
  /** Worker-supplied claims are always stored as `self_report`, never `verified_check`. */
  readonly selfReportedVerification?: ReadonlyArray<string> | undefined;
  readonly nextAction?: string | undefined;
  readonly blockers?: ReadonlyArray<string> | undefined;
}

export interface SwarmGateVerification {
  readonly command: string;
  readonly exitCode: number;
  readonly summary: string;
}

const collapseWhitespace = (text: string) => text.replace(/\s+/gu, " ").trim();

function clampBytes(text: string, maxBytes: number): string {
  const clean = collapseWhitespace(text);
  if (byteLength(clean) <= maxBytes) return clean;
  const suffix = "…";
  const budget = Math.max(0, maxBytes - byteLength(suffix));
  return `${sliceBytes(clean, 0, budget).text.trimEnd()}${suffix}`;
}

function normalizeList(
  items: ReadonlyArray<string>,
  maxItems: number,
  maxBytesPerItem: number,
): ReadonlyArray<string> {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const raw of items) {
    const clean = clampBytes(raw, maxBytesPerItem);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function initialWorkerProgress(input: {
  readonly swarmId: string;
  readonly memberName: string;
  readonly threadId: string;
  readonly assignment: string;
  readonly at: string;
}): SwarmWorkerProgressRow {
  return {
    swarmId: input.swarmId,
    memberName: input.memberName,
    threadId: input.threadId,
    assignment: clampBytes(input.assignment, PROGRESS_ASSIGNMENT_MAX_BYTES),
    completed: [],
    verification: [],
    nextAction: "",
    blockers: [],
    source: "initial",
    revision: 1,
    updatedAt: input.at,
  };
}

/**
 * Apply a manual checkpoint update from a worker or coordinator.
 * Server-recorded `verified_check` entries are always preserved and cannot be forged or overwritten
 * by self-reported verification strings.
 */
export function applyProgressCheckpoint(
  existing: SwarmWorkerProgressRow,
  patch: SwarmProgressPatch,
  at: string,
): SwarmWorkerProgressRow {
  const verifiedChecks = existing.verification.filter((entry) => entry.kind === "verified_check");
  const existingSelfReports = existing.verification.filter((entry) => entry.kind === "self_report");
  const nextSelfReports: ReadonlyArray<SwarmVerificationEntry> =
    patch.selfReportedVerification !== undefined
      ? normalizeList(
          patch.selfReportedVerification,
          PROGRESS_MAX_SELF_REPORTS,
          PROGRESS_ITEM_MAX_BYTES,
        ).map((summary) => ({
          kind: "self_report" as const,
          summary,
          recordedAt: at,
        }))
      : existingSelfReports;

  return {
    ...existing,
    assignment:
      patch.assignment !== undefined
        ? clampBytes(patch.assignment, PROGRESS_ASSIGNMENT_MAX_BYTES)
        : existing.assignment,
    completed:
      patch.completed !== undefined
        ? normalizeList(patch.completed, PROGRESS_MAX_COMPLETED, PROGRESS_ITEM_MAX_BYTES)
        : existing.completed,
    verification: [...verifiedChecks.slice(-PROGRESS_MAX_VERIFIED_CHECKS), ...nextSelfReports],
    nextAction:
      patch.nextAction !== undefined
        ? clampBytes(patch.nextAction, PROGRESS_NEXT_ACTION_MAX_BYTES)
        : existing.nextAction,
    blockers:
      patch.blockers !== undefined
        ? normalizeList(patch.blockers, PROGRESS_MAX_BLOCKERS, PROGRESS_ITEM_MAX_BYTES)
        : existing.blockers,
    source: "checkpoint",
    revision: existing.revision + 1,
    updatedAt: at,
  };
}

/** Record real server-executed gate check results; never mixed with self-reports. */
export function recordVerifiedGateChecks(
  existing: SwarmWorkerProgressRow,
  results: ReadonlyArray<SwarmGateVerification>,
  at: string,
): SwarmWorkerProgressRow {
  if (results.length === 0) return existing;
  const selfReports = existing.verification.filter((entry) => entry.kind === "self_report");
  const verifiedByCommand = new Map<string, SwarmVerificationEntry>();
  for (const entry of existing.verification) {
    if (entry.kind === "verified_check") {
      verifiedByCommand.set(entry.command ?? entry.summary, entry);
    }
  }
  for (const result of results) {
    const command = clampBytes(result.command, 120);
    const detail = result.summary ? clampBytes(result.summary, 140) : "";
    const status = result.exitCode === 0 ? "PASS" : "FAIL";
    const summary = clampBytes(
      `${status} exit=${result.exitCode} \`${command}\`${detail ? `: ${detail}` : ""}`,
      PROGRESS_ITEM_MAX_BYTES,
    );
    verifiedByCommand.set(command, {
      kind: "verified_check",
      command,
      exitCode: result.exitCode,
      summary,
      recordedAt: at,
    });
  }
  const verified = [...verifiedByCommand.values()].slice(-PROGRESS_MAX_VERIFIED_CHECKS);
  return {
    ...existing,
    verification: [...verified, ...selfReports],
    revision: existing.revision + 1,
    updatedAt: at,
  };
}

/**
 * Automatic fallback capture on a sudden stop, idle exit, failover, model switch or recovery.
 * Uses only that worker's own latest assistant reply and stop reason, preserving existing
 * checkpoints and server-verified checks.
 */
export function applyAutomaticFallback(
  existing: SwarmWorkerProgressRow,
  input: {
    readonly stopReason?: string | undefined;
    readonly lastAssistantReply?: string | undefined;
    readonly lastAssistantAt?: string | undefined;
    readonly at: string;
  },
): SwarmWorkerProgressRow {
  let changed = false;
  const completed = [...existing.completed];
  const blockers = [...existing.blockers];
  let nextAction = existing.nextAction;
  let source = existing.source;

  const stopBlocker = input.stopReason ? clampBytes(input.stopReason, PROGRESS_ITEM_MAX_BYTES) : "";
  if (stopBlocker && !blockers.includes(stopBlocker)) {
    blockers.unshift(stopBlocker);
    if (blockers.length > PROGRESS_MAX_BLOCKERS) blockers.length = PROGRESS_MAX_BLOCKERS;
    changed = true;
  }

  const reply = input.lastAssistantReply?.trim() ?? "";
  const replyIsNewer =
    reply.length > 0 &&
    (existing.source !== "checkpoint" ||
      (input.lastAssistantAt !== undefined && input.lastAssistantAt > existing.updatedAt));
  if (replyIsNewer) {
    const note = clampBytes(`[auto-fallback, unverified] ${reply}`, PROGRESS_ITEM_MAX_BYTES);
    // Replace any older auto-fallback note so repeated stops don't crowd out real items.
    const existingFallbackIdx = completed.findIndex((item) =>
      item.startsWith("[auto-fallback, unverified]"),
    );
    if (existingFallbackIdx >= 0) {
      if (completed[existingFallbackIdx] !== note) {
        completed[existingFallbackIdx] = note;
        changed = true;
      }
    } else {
      completed.push(note);
      if (completed.length > PROGRESS_MAX_COMPLETED) completed.shift();
      changed = true;
    }
    if (existing.source === "initial") source = "auto_fallback";
  }

  if (!nextAction && stopBlocker) {
    nextAction = "Resume assignment from last persisted state and verify work.";
    changed = true;
  }

  if (!changed) return existing;
  return {
    ...existing,
    completed,
    blockers,
    nextAction,
    source,
    revision: existing.revision + 1,
    updatedAt: input.at,
  };
}

/** Whether a failure message indicates context window exhaustion or compaction failure. */
export function isContextOverflowError(lastError: string | null | undefined): boolean {
  if (!lastError) return false;
  return /\b(?:context window|context length|prompt exceeds|prompt is too long|too many tokens|maximum context|compaction failed|context refilled)\b/iu.test(
    lastError,
  );
}

function formatProgressSections(progress: SwarmWorkerProgressRow): ReadonlyArray<string> {
  const verified = progress.verification.filter((entry) => entry.kind === "verified_check");
  const selfReports = progress.verification.filter((entry) => entry.kind === "self_report");
  const lines: Array<string> = [
    `Worker: @${progress.memberName} (rev ${progress.revision}, source=${progress.source}, updated ${progress.updatedAt})`,
    `Assignment: ${progress.assignment || "(none)"}`,
  ];
  if (progress.completed.length > 0) {
    lines.push("Completed:");
    for (const item of progress.completed) lines.push(`- ${item}`);
  } else {
    lines.push("Completed: (none yet)");
  }
  if (verified.length > 0) {
    lines.push("Verified checks (server-run):");
    for (const item of verified) lines.push(`- [verified] ${item.summary}`);
  }
  if (selfReports.length > 0) {
    lines.push("Self-reported checks (unverified by server):");
    for (const item of selfReports) lines.push(`- [self-report] ${item.summary}`);
  }
  if (verified.length === 0 && selfReports.length === 0) {
    lines.push("Verification: (none recorded)");
  }
  lines.push(`Next action: ${progress.nextAction || "(none)"}`);
  if (progress.blockers.length > 0) {
    lines.push("Blockers:");
    for (const blocker of progress.blockers) lines.push(`- ${blocker}`);
  } else {
    lines.push("Blockers: (none)");
  }
  return lines;
}

/** Human/agent-readable progress view for `swarm { action: "progress" }`. */
export function renderWorkerProgress(progress: SwarmWorkerProgressRow): string {
  const raw = formatProgressSections(progress).join("\n");
  return clampBytesPreservingLines(raw, RESUME_CONTEXT_MAX_BYTES);
}

/** Concise multi-worker progress summary for coordinator retrieval, bounded in UTF-8 bytes. */
export function renderProgressSummaryList(rows: ReadonlyArray<SwarmWorkerProgressRow>): string {
  if (rows.length === 0) return "No worker progress recorded yet.";
  const blocks = rows.map((row) => {
    const verifiedCount = row.verification.filter((v) => v.kind === "verified_check").length;
    const selfCount = row.verification.filter((v) => v.kind === "self_report").length;
    const latestBlocker = row.blockers[0] ? ` | blocker: ${clampBytes(row.blockers[0], 120)}` : "";
    const next = row.nextAction ? ` | next: ${clampBytes(row.nextAction, 120)}` : "";
    return `- @${row.memberName} [rev ${row.revision}, ${row.source}]: ${row.completed.length} completed, ${verifiedCount} verified check(s), ${selfCount} self-report(s)${next}${latestBlocker}`;
  });
  return clampBytesPreservingLines(blocks.join("\n"), PROGRESS_LIST_MAX_BYTES);
}

/**
 * Strictly bounded `<swarm_resume>` block injected on provider failover, manual model switch, or
 * context reset/recovery. Scoped to this single worker only (never includes board/chat logs or
 * sibling worker state).
 */
export function renderBoundedResumeContext(
  progress: SwarmWorkerProgressRow,
  reason: "failover" | "model_switch" | "context_reset",
): string {
  const header = `<swarm_resume worker="@${progress.memberName}" reason="${reason}">`;
  const footer = "</swarm_resume>";
  const bodyBudget = Math.max(
    128,
    RESUME_CONTEXT_MAX_BYTES - byteLength(header) - byteLength(footer) - 2,
  );
  const body = clampBytesPreservingLines(formatProgressSections(progress).join("\n"), bodyBudget);
  return `${header}\n${body}\n${footer}`;
}

function clampBytesPreservingLines(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  const suffix = "\n[truncated to fit resume budget]";
  const budget = Math.max(0, maxBytes - byteLength(suffix));
  return `${sliceBytes(text, 0, budget).text.trimEnd()}${suffix}`;
}
