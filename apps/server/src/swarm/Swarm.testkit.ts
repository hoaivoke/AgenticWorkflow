import { MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import type * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";

export const PROJECT = ProjectId.make("project:mcp-test");

/** The orchestration a Swarm drives, faked: shells by id, and every command and launch sent. */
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
