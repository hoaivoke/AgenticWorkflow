// pipelines: keeps external Claude Code, Codex, and Antigravity conversations synced into the app.
import { type AgentSessionImportSource } from "@t3tools/contracts/agentSessions";
import { CommandId, EventId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RunStatus,
} from "@t3tools/contracts/orchestrationV2";
import { routineSpan } from "@t3tools/shared/observability";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import {
  decodeImportedTranscriptPayload,
  parseAgentSessionTranscript,
} from "../project/AgentSessionScanner.ts";
import { parseAntigravityConversationDb } from "../project/AntigravityTranscriptReader.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import {
  messagesToAppend,
  nextImportedMessageIndex,
  planTurnItemOrderRepair,
} from "./liveSync.logic.ts";

/**
 * Codex's parser drops a turn's response-copied user messages once the turn ends, so a
 * mid-turn read can disagree with a later one; follow append-only and SQLite transcripts here,
 * while Codex updates on discovery sweeps.
 */
const FOLLOWED_SOURCES: ReadonlySet<string> = new Set(["claudeAgent", "antigravity"]);
const MAX_FOLLOWED_BYTES = 256 * 1024 * 1024;
/** New conversations are looked for every this many scheduler ticks (5 s each). */
const DISCOVERY_EVERY_SWEEPS = 12;
const SETTLED_RUN_STATUSES: ReadonlySet<OrchestrationV2RunStatus> = new Set([
  "completed",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back",
]);

export interface SyncResult {
  readonly appended: number;
  readonly discoveredProjects: number;
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const threadCommands = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
  const importer = yield* AgentSessionImporter.AgentSessionImporter;
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;

  /** Last transcript size and mtime handled per thread; unchanged files cost one stat. */
  const handled = new Map<ThreadId, string>();
  /** Threads whose historical post-run transcript items have already been verified/repaired. */
  const repaired = new Set<ThreadId>();
  /** Threads deleted, no longer imported, or with transcripts gone or too large to follow. */
  const stopped = new Set<ThreadId>();
  /** Workspace paths already checked for auto-project creation in this server lifetime. */
  const autoCreatedPaths = new Set<string>();
  let sweeps = 0;

  const repairOrdering = Effect.fn("AgentSessionLiveSync.repairOrdering")(function* (
    threadId: ThreadId,
  ) {
    const records = yield* orchestrator.getThreadRecords(threadId, ["runs", "turnItems"]);
    if (records.thread.historyOrigin !== "v1_import" || records.thread.deletedAt !== null) {
      stopped.add(threadId);
      return null;
    }
    if (records.runs.length === 0) return 0;
    if (records.runs.some((run) => !SETTLED_RUN_STATUSES.has(run.status))) return null;

    const updates = planTurnItemOrderRepair({
      runs: records.runs.map((run) => ({
        id: run.id,
        ordinal: run.ordinal,
        anchorMs: DateTime.toEpochMillis(run.completedAt ?? run.startedAt ?? run.requestedAt),
      })),
      items: records.turnItems.map((item) => ({
        id: item.id,
        runId: item.runId,
        ordinal: item.ordinal,
        timestampMs: DateTime.toEpochMillis(item.startedAt ?? item.completedAt ?? item.updatedAt),
      })),
    });
    if (updates.length === 0) return 0;

    const itemById = new Map(records.turnItems.map((item) => [item.id, item]));
    const positions = updates.flatMap((update) => {
      const item = itemById.get(update.id as (typeof records.turnItems)[number]["id"]);
      return item === undefined ? [] : [{ turnItemId: item.id, ordinal: update.ordinal, item }];
    });
    if (positions.length === 0) return 0;

    yield* turnItemPositions.reposition(
      threadId,
      positions.map(({ turnItemId, ordinal }) => ({ turnItemId, ordinal })),
    );
    const latestAt = positions.reduce(
      (max, entry) =>
        DateTime.toEpochMillis(entry.item.updatedAt) > DateTime.toEpochMillis(max)
          ? entry.item.updatedAt
          : max,
      records.thread.updatedAt,
    );
    const events: Array<OrchestrationV2DomainEvent> = [
      ...positions.map(({ item, ordinal }): OrchestrationV2DomainEvent => ({
        id: EventId.make(
          `${AgentSessionImporter.IMPORT_EVENT_PREFIX}:repair:${threadId}:${item.id}:${ordinal}`,
        ),
        type: "turn-item.updated",
        threadId,
        occurredAt: item.updatedAt,
        payload: { ...item, ordinal },
      })),
      {
        id: EventId.make(
          `${AgentSessionImporter.IMPORT_EVENT_PREFIX}:thread:${threadId}:repair:${positions.at(-1)!.ordinal}`,
        ),
        type: "thread.metadata-updated",
        threadId,
        providerInstanceId: records.thread.providerInstanceId,
        occurredAt: latestAt,
        payload: { ...records.thread, updatedAt: latestAt },
      },
    ];
    yield* eventSink.write({ events });
    return positions.length;
  });

  const append = Effect.fn("AgentSessionLiveSync.append")(function* (
    threadId: ThreadId,
    transcript: ReadonlyArray<{
      readonly role: "user" | "assistant";
      readonly text: string;
      readonly createdAt: string;
    }>,
  ) {
    const records = yield* orchestrator.getThreadRecords(threadId, ["messages", "runs"]);
    if (records.thread.historyOrigin !== "v1_import" || records.thread.deletedAt !== null) {
      stopped.add(threadId);
      return null;
    }
    // A turn the app is running may be writing this same transcript; read it once it settles.
    if (records.runs.some((run) => !SETTLED_RUN_STATUSES.has(run.status))) return null;
    const transcriptIdPrefix = `${threadId}:`;
    const stored = records.messages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .toSorted(
        (left, right) =>
          DateTime.toEpochMillis(left.createdAt) - DateTime.toEpochMillis(right.createdAt) ||
          left.id.localeCompare(right.id),
      )
      .map((message) => ({
        role: message.role as "user" | "assistant",
        text: message.text,
        fromTranscript:
          message.id.startsWith(transcriptIdPrefix) &&
          /^\d{6,}$/.test(message.id.slice(transcriptIdPrefix.length)),
      }));
    const fresh = messagesToAppend(stored, transcript);
    if (fresh === null || fresh.length === 0) return 0;
    const firstIndex = nextImportedMessageIndex(records.messages.map((message) => message.id));
    // Place live-synced messages after the latest settled app run instead of in the pre-run 0..999_999 band.
    const maxRunOrdinal = records.runs.reduce((max, run) => Math.max(max, run.ordinal), 0);
    const ordinalBase = maxRunOrdinal * 1_000_000;
    const lastAt = DateTime.makeUnsafe(fresh.at(-1)!.createdAt);
    const events: Array<OrchestrationV2DomainEvent> = [
      ...fresh.flatMap((message, offset) =>
        AgentSessionImporter.messageEvents({
          threadId,
          index: firstIndex + offset,
          ordinal: ordinalBase + firstIndex + offset + 1,
          message,
        }),
      ),
      {
        id: EventId.make(
          `${AgentSessionImporter.IMPORT_EVENT_PREFIX}:thread:${threadId}:live-sync:${firstIndex + fresh.length}`,
        ),
        type: "thread.metadata-updated",
        threadId,
        providerInstanceId: records.thread.providerInstanceId,
        occurredAt: lastAt,
        payload: { ...records.thread, updatedAt: lastAt },
      },
    ];
    yield* eventSink.write({ events });
    return fresh.length;
  });

  const followThread = Effect.fn("AgentSessionLiveSync.followThread")(function* (
    threadId: ThreadId,
    source: AgentSessionImportSource,
  ) {
    if (!repaired.has(threadId)) {
      const moved = yield* threadCommands.withLock(threadId, repairOrdering(threadId));
      if (moved !== null) repaired.add(threadId);
    }
    const stats = yield* fs.stat(source.filePath).pipe(Effect.option);
    if (Option.isNone(stats)) {
      stopped.add(threadId);
      return 0;
    }
    const size = Number(stats.value.size);
    const mtimeMs = Option.match(stats.value.mtime, {
      onNone: () => null,
      onSome: (date) => date.getTime(),
    });
    const key = `${size}:${mtimeMs}`;
    if (!handled.has(threadId)) handled.set(threadId, `${source.size}:${source.mtimeMs}`);
    if (handled.get(threadId) === key) return 0;
    if (size > MAX_FOLLOWED_BYTES) {
      stopped.add(threadId);
      return 0;
    }
    const parsedMessages =
      source.provider === "antigravity"
        ? (() => {
            const parsed = parseAntigravityConversationDb({
              filePath: source.filePath,
              providerInstanceId: source.providerInstanceId,
              sessionId: source.providerSessionId,
              lastActiveAtMs: mtimeMs ?? 0,
            });
            return parsed.thread !== null && parsed.thread !== "empty"
              ? parsed.thread.messages
              : null;
          })()
        : (parseAgentSessionTranscript({
            source: source.provider,
            providerInstanceId: source.providerInstanceId,
            fallbackSessionId: source.providerSessionId,
            lastActiveAtMs: mtimeMs ?? 0,
            contents: yield* fs.readFileString(source.filePath),
            maxMessages: Number.POSITIVE_INFINITY,
          })?.messages ?? null);
    const appended =
      parsedMessages === null
        ? 0
        : yield* threadCommands.withLock(threadId, append(threadId, parsedMessages));
    // null: not read this time (a turn was running), so the same file is tried again.
    if (appended !== null) handled.set(threadId, key);
    return appended ?? 0;
  });

  /** One pass: follow every imported conversation, and now and then look for new ones. */
  const sweep = Effect.fn("AgentSessionLiveSync.sweep")(function* () {
    sweeps += 1;
    const discover = sweeps % DISCOVERY_EVERY_SWEEPS === 1;
    const rows = yield* runtimes.list();
    const importedThreads: Array<ThreadId> = [];
    let appended = 0;
    for (const row of rows) {
      const sources = decodeImportedTranscriptPayload(row.runtimePayload).pipe(
        Option.flatMapNullishOr((payload) => payload.importedTranscripts),
        Option.getOrElse((): ReadonlyArray<AgentSessionImportSource> => []),
      );
      if (sources.length === 0) continue;
      importedThreads.push(row.threadId);
      if (stopped.has(row.threadId)) continue;
      const source = sources.findLast((entry) => FOLLOWED_SOURCES.has(entry.provider));
      if (source === undefined) continue;
      appended += yield* followThread(row.threadId, source).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not follow an imported conversation", {
            threadId: row.threadId,
            cause,
          }).pipe(Effect.as(0)),
        ),
      );
    }
    let discoveredProjects = 0;
    if (discover) {
      const scanResult = yield* scanner.scan.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not scan external agent sessions", { cause }).pipe(
            Effect.as(null),
          ),
        ),
      );
      if (scanResult !== null) {
        for (const candidate of scanResult.candidates) {
          if (
            candidate.alreadyImported ||
            candidate.threadCount === 0 ||
            autoCreatedPaths.has(candidate.path)
          ) {
            continue;
          }
          autoCreatedPaths.add(candidate.path);
          const existing = yield* projects
            .getByWorkspaceRoot(candidate.path, { includeDeleted: true })
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(existing)) continue;
          const commandId = CommandId.make(`auto-sync-project:${yield* random.uuidV4()}`);
          const projectId = ProjectId.make(yield* random.uuidV4());
          yield* projects
            .create({
              commandId,
              projectId,
              title: candidate.title,
              workspaceRoot: candidate.path,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Could not auto-create project from agent history", {
                  path: candidate.path,
                  cause,
                }),
              ),
            );
        }
      }
      const projectIds = new Set<ProjectId>();
      const shells = yield* projects
        .listShells()
        .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<{ readonly id: ProjectId }>));
      for (const shell of shells) {
        projectIds.add(shell.id);
      }
      for (const threadId of importedThreads) {
        const records = yield* Effect.option(orchestrator.getThreadRecords(threadId, []));
        if (Option.isSome(records) && records.value.thread.deletedAt === null) {
          projectIds.add(records.value.thread.projectId);
        }
      }
      for (const projectId of projectIds) {
        yield* importer
          .importRecentAgentThreads({ projectId }, { includeOlder: true, keepDeleted: true })
          .pipe(
            Effect.tap(() => Effect.sync(() => (discoveredProjects += 1))),
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not look for new conversations", { projectId, cause }),
            ),
          );
      }
    }
    return { appended, discoveredProjects } satisfies SyncResult;
  });

  return { sweep };
});

export class AgentSessionLiveSync extends Context.Service<
  AgentSessionLiveSync,
  Effect.Success<typeof make>
>()("t3/sessionSync/AgentSessionLiveSync") {}

export const layerService = Layer.effect(AgentSessionLiveSync, make).pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);

/** Runs the sweep on the shared scheduler's tick. */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sync = yield* AgentSessionLiveSync;
    const scheduler = yield* Scheduler.Scheduler;
    // Every 5 s, and each minute a scan of every project's transcripts: let the local trace file
    // sample these fast spans, or they push everything else out of it within minutes.
    yield* scheduler.register(
      "agent-session-live-sync",
      Effect.updateService(sync.sweep(), References.TracerSpanAnnotations, (annotations) => ({
        ...annotations,
        ...routineSpan,
      })),
    );
  }),
).pipe(Layer.provide(layerService));
