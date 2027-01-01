// pipelines: live sync over a real Claude Code transcript file, a real event sink and projections.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionLiveSync from "./AgentSessionLiveSync.ts";

const projectId = ProjectId.make("live-sync-project");
const sessionId = "0f6c1d2e-3b4a-4c5d-8e9f-a0b1c2d3e4f5";
const threadId = ThreadId.make(`import:claudeAgent:${sessionId}`);
const createdAt = "2026-11-25T07:00:00.000Z";

const stores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  TurnItemPositionStore.layer,
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const persistence = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProviderSessionRuntime.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  ProjectionMaintenance.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  IdAllocator.layer,
  ThreadCommandExecutor.layer,
).pipe(Layer.provideMerge(NodeCrypto.layerSecureRandom));

const claudeLine = (role: "user" | "assistant", text: string) =>
  `${JSON.stringify(
    role === "user"
      ? { type: "user", sessionId, timestamp: createdAt, message: { role, content: text } }
      : {
          type: "assistant",
          sessionId,
          timestamp: createdAt,
          message: { role, content: [{ type: "text", text }] },
        },
  )}\n`;

const project = {
  id: projectId,
  title: "Project",
  workspaceRoot: "/workspace/project",
  defaultModelSelection: null,
  scripts: [],
  createdAt,
  updatedAt: createdAt,
  deletedAt: null,
};

/**
 * Imports one Claude Code conversation from `filePath`, then returns the live sync service. With
 * `deletedProject`, the scan also finds chats in the folder of a project the user deleted.
 */
const setup = Effect.fn(function* (
  filePath: string,
  deletedProject?: { readonly workspaceRoot: string; readonly recreated: Array<string> },
) {
  const fs = yield* FileSystem.FileSystem;
  const stats = yield* fs.stat(filePath);
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const providerInstanceId = ProviderInstanceId.make("claudeAgent");
  const candidate: AgentSessionScanner.AgentSessionRecentThread = {
    _tag: "Importable",
    source: {
      provider: "claudeAgent",
      providerInstanceId,
      providerSessionId: sessionId,
      filePath,
      size: Number(stats.size),
      mtimeMs: Option.getOrThrow(stats.mtime).getTime(),
      device: Number(stats.dev),
      inode: Option.match(stats.ino, { onNone: () => null, onSome: String }),
      birthtimeMs: null,
    },
    thread: {
      source: "claudeAgent",
      providerInstanceId,
      providerSessionId: sessionId,
      title: "Fix it",
      model: null,
      contextTokens: null,
      createdAt,
      updatedAt: createdAt,
      omittedMessageCount: 0,
      messages: [
        { role: "user", text: "Fix it", createdAt },
        { role: "assistant", text: "Fixed", createdAt },
      ],
    },
    worktree: null,
    archived: false,
  };
  const orchestrator = Layer.mock(Orchestrator.OrchestratorV2)({
    getThreadRecords: (id, fields) =>
      projections
        .getThreadRecords(id, fields)
        .pipe(
          Effect.mapError(
            (cause) => new Orchestrator.OrchestratorProjectionError({ threadId: id, cause }),
          ),
        ),
    getThreadLinkMetadata: (threadIds) =>
      projections.getThreadLinkMetadata(threadIds).pipe(Effect.orDie),
  });
  const shared = Layer.mergeAll(
    Layer.succeed(EventSink.EventSinkV2, yield* EventSink.EventSinkV2),
    Layer.succeed(
      ProviderSessionRuntime.ProviderSessionRuntimeRepository,
      yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
    ),
    Layer.succeed(
      ThreadCommandExecutor.ThreadCommandExecutor,
      yield* ThreadCommandExecutor.ThreadCommandExecutor,
    ),
    Layer.succeed(
      TurnItemPositionStore.TurnItemPositionStoreV2,
      yield* TurnItemPositionStore.TurnItemPositionStoreV2,
    ),
    orchestrator,
  );
  const scannerLayer = Layer.mock(AgentSessionScanner.AgentSessionScanner)({
    scan: Effect.succeed({
      candidates:
        deletedProject === undefined
          ? []
          : [
              {
                path: deletedProject.workspaceRoot,
                title: "Deleted",
                sources: ["claudeAgent"],
                threadCount: 1,
                lastActiveAt: createdAt,
                alreadyImported: false,
                git: null,
              },
            ],
      scannedAt: createdAt,
    }),
    recentThreads: () =>
      Stream.fromEffect(
        fs.stat(filePath).pipe(
          Effect.orDie,
          Effect.map((now) => ({
            ...candidate,
            source: { ...candidate.source, size: Number(now.size) },
          })),
        ),
      ),
  });
  const projectServiceLayer = Layer.mock(ProjectService.ProjectService)({
    getById: () => Effect.succeedSome(project),
    getByWorkspaceRoot: (workspaceRoot, options) =>
      Effect.succeed(
        options?.includeDeleted === true
          ? Option.some({ ...project, workspaceRoot, deletedAt: createdAt })
          : Option.none(),
      ),
    create: (input) => {
      deletedProject?.recreated.push(input.workspaceRoot);
      return Effect.succeed({ ...project, workspaceRoot: input.workspaceRoot });
    },
    listShells: () =>
      Effect.succeed([
        { id: projectId, title: "Project", workspaceRoot: "/workspace/project" } as never,
      ]),
  });
  const importer = AgentSessionImporter.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        shared,
        ServerSettings.layerTest(),
        Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2),
        Layer.succeed(
          ProjectionMaintenance.ProjectionMaintenanceV2,
          yield* ProjectionMaintenance.ProjectionMaintenanceV2,
        ),
        scannerLayer,
        projectServiceLayer,
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
      ),
    ),
  );
  const context = yield* Layer.build(
    Layer.mergeAll(
      importer,
      AgentSessionLiveSync.layerService.pipe(
        Layer.provide(Layer.mergeAll(importer, scannerLayer, projectServiceLayer)),
      ),
    ).pipe(Layer.provide(shared)),
  );
  const imported = yield* Context.get(
    context,
    AgentSessionImporter.AgentSessionImporter,
  ).importRecentAgentThreads({ projectId });
  expect(imported.importedCount).toBe(1);
  return Context.get(context, AgentSessionLiveSync.AgentSessionLiveSync);
});

const threadTexts = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const records = yield* projections.getThreadRecords(threadId, ["messages"]);
  return {
    texts: records.messages
      .toSorted((left, right) => left.id.localeCompare(right.id))
      .map((message) => `${message.role}: ${message.text}`),
    updatedAt: DateTime.formatIso(records.thread.updatedAt),
  };
});

it.effect("follows a Claude Code conversation that continues outside the app", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-live-sync-" });
    const file = path.join(dir, `${sessionId}.jsonl`);
    yield* fs.writeFileString(
      file,
      claudeLine("user", "Fix it") + claudeLine("assistant", "Fixed"),
    );
    const sync = yield* setup(file);

    // Unchanged since the import: one stat, nothing added.
    expect(yield* sync.sweep()).toEqual({ appended: 0, discoveredProjects: 1 });

    const later = "2026-11-25T08:30:00.000Z";
    const more = [
      {
        type: "user",
        sessionId,
        timestamp: later,
        message: { role: "user", content: "Now add a test" },
      },
      {
        type: "assistant",
        sessionId,
        timestamp: later,
        message: { role: "assistant", content: [{ type: "text", text: "Added one." }] },
      },
    ];
    // A half-written final line is skipped until Claude Code finishes it.
    yield* fs.writeFileString(
      file,
      `${more.map((record) => JSON.stringify(record)).join("\n")}\n{"type":"assist`,
      { flag: "a" },
    );
    expect((yield* sync.sweep()).appended).toBe(2);
    const after = yield* threadTexts;
    expect(after.texts).toEqual([
      "user: Fix it",
      "assistant: Fixed",
      "user: Now add a test",
      "assistant: Added one.",
    ]);
    expect(after.updatedAt).toBe(later);

    // The same transcript again adds nothing.
    yield* fs.writeFileString(file, "\n", { flag: "a" });
    expect((yield* sync.sweep()).appended).toBe(0);
    expect((yield* threadTexts).texts).toHaveLength(4);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(persistence, NodeServices.layer))),
);

it.effect("never brings back a chat or a project the user deleted", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-live-sync-" });
    const file = path.join(dir, `${sessionId}.jsonl`);
    yield* fs.writeFileString(
      file,
      claudeLine("user", "Fix it") + claudeLine("assistant", "Fixed"),
    );
    const recreated: Array<string> = [];
    const sync = yield* setup(file, { workspaceRoot: "/workspace/deleted", recreated });
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const { thread } = yield* projections.getThreadRecords(threadId, []);
    const deletedAt = DateTime.makeUnsafe("2026-11-25T09:00:00.000Z");
    yield* (yield* EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make("evt:thread:deleted"),
          type: "thread.deleted",
          threadId,
          occurredAt: deletedAt,
          payload: { ...thread, deletedAt, updatedAt: deletedAt },
        },
      ],
    });
    // The chat goes on in the terminal after the delete.
    yield* fs.writeFileString(file, claudeLine("user", "One more thing"), { flag: "a" });

    yield* sync.sweep();

    expect((yield* projections.getThreadRecords(threadId, [])).thread.deletedAt).toEqual(deletedAt);
    expect(recreated).toEqual([]);
    // The longer transcript counts as imported, so later scans do not read it again.
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
    const runtime = (yield* runtimes.list()).find((row) => row.threadId === threadId);
    const size = Number((yield* fs.stat(file)).size);
    expect(runtime?.runtimePayload).toMatchObject({
      importedTranscripts: expect.arrayContaining([expect.objectContaining({ size })]),
    });
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(persistence, NodeServices.layer))),
);

it.effect("adds nothing when the transcript no longer holds the thread's history", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-live-sync-" });
    const file = path.join(dir, `${sessionId}.jsonl`);
    yield* fs.writeFileString(
      file,
      claudeLine("user", "Fix it") + claudeLine("assistant", "Fixed"),
    );
    const sync = yield* setup(file);

    yield* fs.writeFileString(
      file,
      claudeLine("user", "Something else") + claudeLine("assistant", "Sure"),
    );
    expect((yield* sync.sweep()).appended).toBe(0);
    expect((yield* threadTexts).texts).toEqual(["user: Fix it", "assistant: Fixed"]);
  }).pipe(Effect.scoped, Effect.provide(Layer.merge(persistence, NodeServices.layer))),
);

it.effect(
  "repairs previously misplaced post-run transcript items into chronological order and continues appending at the bottom",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-live-sync-repair-" });
      const file = path.join(dir, `${sessionId}.jsonl`);
      const lineAt = (ts: string, role: "user" | "assistant", text: string) =>
        `${JSON.stringify(
          role === "user"
            ? { type: "user", sessionId, timestamp: ts, message: { role, content: text } }
            : {
                type: "assistant",
                sessionId,
                timestamp: ts,
                message: { role, content: [{ type: "text", text }] },
              },
        )}\n`;
      yield* fs.writeFileString(
        file,
        lineAt("2026-11-25T07:00:00.000Z", "user", "Fix it") +
          lineAt("2026-11-25T07:00:05.000Z", "assistant", "Fixed"),
      );
      const sync = yield* setup(file);
      const eventSink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;

      // Simulate an app run (PM setup) at 07:13:00Z at ordinal 1_000_001
      const runId = RunId.make("run:pm-setup:1");
      const runAt = DateTime.makeUnsafe("2026-11-25T07:13:00.000Z");
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("evt:run:created"),
            type: "run.created",
            threadId,
            occurredAt: runAt,
            payload: {
              id: runId,
              threadId,
              ordinal: 1,
              providerInstanceId: ProviderInstanceId.make("claudeAgent"),
              modelSelection: {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: "claude-opus-5-5",
              },
              providerThreadId: null,
              userMessageId: MessageId.make("msg:pm-setup"),
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              requestedAt: runAt,
              startedAt: runAt,
              completedAt: runAt,
              checkpointId: null,
              contextHandoffId: null,
            },
          },
          {
            id: EventId.make("evt:run:item"),
            type: "turn-item.updated",
            threadId,
            occurredAt: runAt,
            payload: {
              id: TurnItemId.make("turn-item:pm-setup:reply"),
              threadId,
              runId,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1_000_001,
              type: "assistant_message",
              messageId: MessageId.make("msg:pm-setup:reply"),
              text: "PM setup complete",
              streaming: false,
              status: "completed",
              title: null,
              startedAt: runAt,
              completedAt: runAt,
              updatedAt: runAt,
            },
          },
        ],
      });

      // Simulate historical bug: post-run messages (M3 finish + Approve M4) inserted at ord < 1_000_000,
      // followed by a newer M4 message inserted at ord 1_000_002
      yield* eventSink.write({
        events: [
          ...AgentSessionImporter.messageEvents({
            threadId,
            index: 2,
            ordinal: 3,
            message: {
              role: "assistant",
              text: "M3 is finished",
              createdAt: "2026-11-26T03:42:09.000Z",
            },
          }),
          ...AgentSessionImporter.messageEvents({
            threadId,
            index: 3,
            ordinal: 4,
            message: {
              role: "user",
              text: "Approve, start M4",
              createdAt: "2026-11-26T03:42:17.000Z",
            },
          }),
          ...AgentSessionImporter.messageEvents({
            threadId,
            index: 4,
            ordinal: 1_000_005,
            message: {
              role: "assistant",
              text: "Writing factions next.",
              createdAt: "2026-11-26T04:06:30.000Z",
            },
          }),
        ],
      });

      // Sweep WITHOUT touching the transcript file: repair runs automatically on first sweep!
      yield* sync.sweep();

      const orderedAfterRepair = (yield* projections.getThreadRecords(threadId, [
        "turnItems",
      ])).turnItems
        .toSorted((a, b) => a.ordinal - b.ordinal)
        .map((item) => ("text" in item ? item.text : item.type));
      expect(orderedAfterRepair).toEqual([
        "Fix it",
        "Fixed",
        "PM setup complete",
        "M3 is finished",
        "Approve, start M4",
        "Writing factions next.",
      ]);

      // Appending a new transcript message after repair lands strictly at the bottom!
      yield* fs.writeFileString(
        file,
        lineAt("2026-11-26T03:42:09.000Z", "assistant", "M3 is finished") +
          lineAt("2026-11-26T03:42:17.000Z", "user", "Approve, start M4") +
          lineAt("2026-11-26T04:06:30.000Z", "assistant", "Writing factions next.") +
          lineAt("2026-11-26T04:10:00.000Z", "assistant", "M4 tests pass."),
        { flag: "a" },
      );
      expect((yield* sync.sweep()).appended).toBe(1);

      const orderedAfterAppend = (yield* projections.getThreadRecords(threadId, [
        "turnItems",
      ])).turnItems
        .toSorted((a, b) => a.ordinal - b.ordinal)
        .map((item) => ("text" in item ? item.text : item.type));
      expect(orderedAfterAppend).toEqual([
        "Fix it",
        "Fixed",
        "PM setup complete",
        "M3 is finished",
        "Approve, start M4",
        "Writing factions next.",
        "M4 tests pass.",
      ]);
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(persistence, NodeServices.layer))),
);
