import {
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  DEFAULT_SERVER_SETTINGS,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as HostResources from "../resourceTelemetry/HostResources.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as PmLayer from "./PmLayer.ts";
import * as PmRemote from "./PmRemote.ts";
import * as PmReportWatcher from "./PmReportWatcher.ts";

export const PROJECT = ProjectId.make("project:mcp-test");
/** A description long enough for `pm_ask`'s 120-character minimum. */
export const ASK_DETAIL =
  "CI is green on the release branch and two reviewers approved it. Shipping today puts the fix in front of users before the weekend.";

/** The orchestration a PM drives, faked: shells by id, and every command and launch sent. */
export interface PmWorld {
  readonly shells: Map<string, OrchestrationV2ThreadShell>;
  readonly runs: Map<string, ReadonlyArray<OrchestrationV2Run>>;
  readonly messages: Map<string, ReadonlyArray<OrchestrationV2ConversationMessage>>;
  readonly commands: Array<OrchestrationV2ServerCommand>;
  readonly launches: Array<ThreadLaunch.ThreadLaunchInput>;
  failLaunch: boolean;
  /** Threads whose message dispatches fail, as a disabled provider would. */
  readonly failDispatchTo: Set<string>;
  /** Runs once before the next message dispatch to a thread, such as a `gate`'s hold. */
  readonly holdDispatchTo: Map<string, Effect.Effect<void>>;
  /** Runs once before the next shell read of a thread, such as a `gate`'s hold. */
  readonly holdShellRead: Map<string, Effect.Effect<void>>;
}

export const makeWorld = (): PmWorld => ({
  shells: new Map(),
  runs: new Map(),
  messages: new Map(),
  commands: [],
  launches: [],
  failLaunch: false,
  failDispatchTo: new Set(),
  holdDispatchTo: new Map(),
  holdShellRead: new Map(),
});

/** Pauses whatever runs `hold` until `open`; `reached` waits for it to get there. */
export const gate = Effect.gen(function* () {
  const reached = yield* Deferred.make<void>();
  const released = yield* Deferred.make<void>();
  return {
    hold: Deferred.succeed(reached, undefined).pipe(Effect.andThen(Deferred.await(released))),
    reached: Deferred.await(reached),
    open: Deferred.succeed(released, undefined),
  };
});

const takeHold = (holds: Map<string, Effect.Effect<void>>, threadId: string) =>
  Effect.suspend(() => {
    const hold = holds.get(threadId) ?? Effect.void;
    holds.delete(threadId);
    return hold;
  });

export const shellFor = (
  id: string,
  overrides: Partial<OrchestrationV2ThreadShell> = {},
): OrchestrationV2ThreadShell => ({
  ...liveThreadShell(ThreadId.make(id), { activeRunId: null }),
  status: "idle",
  title: id,
  ...overrides,
});

export const messagesTo = (world: PmWorld, threadId: string) =>
  world.commands.flatMap((command) =>
    command.type === "message.dispatch" && command.threadId === threadId ? [command] : [],
  );

export const layerFakes = (world: PmWorld) =>
  Layer.mergeAll(
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (threadId) =>
        takeHold(world.holdShellRead, threadId).pipe(
          Effect.andThen(Effect.sync(() => world.shells.get(threadId) ?? null)),
        ),
      listActiveShellIndex: () => Effect.succeed([]),
      listActiveSubagentThreadIds: () =>
        Effect.sync(() =>
          [...world.shells.values()]
            .filter((shell) => shell.lineage.relationshipToParent === "subagent")
            .map((shell) => shell.id),
        ),
      dispatch: (command) =>
        (command.type === "message.dispatch"
          ? takeHold(world.holdDispatchTo, command.threadId)
          : Effect.void
        ).pipe(
          Effect.andThen(() =>
            command.type === "message.dispatch" && world.failDispatchTo.has(command.threadId)
              ? Effect.fail(
                  new ThreadManagement.ThreadManagementProviderInstanceDisabledError({
                    projectId: PROJECT,
                    instanceId: ProviderInstanceId.make("codex"),
                  }),
                )
              : Effect.sync(() => {
                  world.commands.push(command);
                  if (command.type === "thread.metadata.update" && command.title !== undefined) {
                    const shell = world.shells.get(command.threadId);
                    if (shell !== undefined)
                      world.shells.set(command.threadId, { ...shell, title: command.title });
                  }
                  return { sequence: world.commands.length, storedEvents: [] };
                }),
          ),
        ),
      getThreadRecords: (threadId) =>
        Effect.sync(() => {
          const shell = world.shells.get(threadId) ?? shellFor(threadId);
          return {
            ...idleThreadProjection(shell),
            runs: world.runs.get(threadId) ?? [],
            messages: world.messages.get(threadId) ?? [],
          };
        }),
    }),
    Layer.mock(ThreadLaunch.ThreadLaunchService)({
      launch: (input) =>
        world.failLaunch
          ? Effect.fail(
              new ThreadLaunch.ThreadLaunchError({
                operation: "create-thread",
                commandId: input.commandId,
                projectId: input.projectId,
                cause: new Error("launch refused"),
              }),
            )
          : Effect.sync(() => {
              world.launches.push(input);
              const threadId = input.threadId ?? ThreadId.make(input.commandId);
              const shell = shellFor(threadId, {
                projectId: input.projectId,
                title: input.title,
                modelSelection: input.modelSelection,
                status: input.initialMessage === undefined ? "idle" : "running",
              });
              world.shells.set(threadId, shell);
              return { threadId, projection: idleThreadProjection(shell), resumed: false };
            }),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    }),
  );

/** PmService, its store and the fakes over the database in context, as one fresh server start. */
export const layerPm = (world: PmWorld) =>
  PmLayer.layerCore.pipe(Layer.provideMerge(layerFakes(world)));

/** PmRemote without linked computers, for tools that only may name one; needs `layerPm`. */
export const layerPmRemoteHere = PmRemote.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      Layer.mock(PeerForwarding.PeerForwarding)({}),
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:pm")),
      }),
      Layer.mock(HostResources.HostResources)({}),
      Layer.mock(ProviderRegistry.ProviderRegistry)({}),
      Layer.mock(ProjectService.ProjectService)({}),
      Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
    ),
  ),
);

export const layerPmWithWatcher = (world: PmWorld) =>
  PmReportWatcher.layer.pipe(Layer.provideMerge(layerPm(world)));

const at = (iso: string) => DateTime.makeUnsafe(iso);

export const runOf = (
  threadId: string,
  id: string,
  status: OrchestrationV2Run["status"],
  extra: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run => ({
  id: RunId.make(id),
  threadId: ThreadId.make(threadId),
  ordinal: 1,
  providerInstanceId: ProviderInstanceId.make("codex"),
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
  providerThreadId: null,
  userMessageId: MessageId.make(`message:${id}`),
  rootNodeId: null,
  activeAttemptId: null,
  status,
  requestedAt: at("2026-01-01T00:00:00.000Z"),
  startedAt: null,
  completedAt: null,
  checkpointId: null,
  contextHandoffId: null,
  ...extra,
});

export const runUpdated = (
  run: OrchestrationV2Run,
  occurredAt: DateTime.Utc,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${run.id}:${run.status}`),
  threadId: run.threadId,
  occurredAt,
  type: "run.updated",
  payload: run,
});

export const requestPending = (
  threadId: string,
  requestId: string,
  occurredAt: DateTime.Utc,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:${requestId}`),
  threadId: ThreadId.make(threadId),
  occurredAt,
  type: "runtime-request.updated",
  payload: {
    id: RuntimeRequestId.make(requestId),
    nodeId: NodeId.make(`node:${requestId}`),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "user_input",
    status: "pending",
    responseCapability: { type: "message" },
    createdAt: occurredAt,
    resolvedAt: null,
  },
});

export const assistantMessage = (
  threadId: string,
  runId: string,
  text: string,
  at: DateTime.Utc,
): OrchestrationV2ConversationMessage => ({
  id: MessageId.make(`message:${runId}:assistant`),
  threadId: ThreadId.make(threadId),
  runId: RunId.make(runId),
  nodeId: null,
  role: "assistant",
  text,
  attachments: [],
  streaming: false,
  createdBy: "agent",
  creationSource: "provider",
  createdAt: at,
  updatedAt: at,
});
