import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import type { ModelFamily, ProviderSnapshot, Role, SkillEntry } from "@t3tools/pipelines";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PipelineService from "../pipelines/PipelineService.ts";
import {
  layerFakes,
  makeWorld,
  messagesTo,
  PROJECT,
  shellFor,
  type PmWorld,
} from "../pm/Pm.testkit.ts";
import * as SwarmMcpHandlers from "./SwarmMcpHandlers.ts";
import { SwarmToolkit } from "./SwarmMcpTools.ts";
import * as SwarmService from "./SwarmService.ts";
import * as SwarmStore from "./SwarmStore.ts";

const effort = (id: string) => ({ id, choices: ["low", "medium", "high", "xhigh"] });
const PROVIDERS: ReadonlyArray<ProviderSnapshot> = [
  {
    instanceId: "antigravity",
    driver: "antigravity",
    enabled: true,
    models: [
      { slug: "gemini-4-neon", name: "Gemini 4 Neon", reasoning: effort("thinkingLevel") },
      { slug: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen", reasoning: effort("thinkingLevel") },
    ],
  },
  {
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    enabled: true,
    models: [
      { slug: "claude-opus-5-5", name: "Claude Opus 5.5", reasoning: effort("effort") },
      { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5", reasoning: effort("effort") },
    ],
  },
];

const scopeFor = (world: PmWorld, threadId: string) => {
  const shell = world.shells.get(threadId);
  return {
    environmentId: EnvironmentId.make("environment:swarm"),
    requestNamespace: `provider:${threadId}`,
    thread: {
      threadId: ThreadId.make(threadId),
      providerSessionId: `provider:${threadId}`,
      providerInstanceId: shell?.providerInstanceId ?? ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration" as const]),
    issuedAt: 0,
  };
};

type ToolName = keyof typeof SwarmToolkit.tools;

const harness = (
  world: PmWorld,
  pipelineOptions?: {
    readonly providers?: ReadonlyArray<ProviderSnapshot>;
    readonly limitedProviders?: ReadonlyMap<string, string>;
    readonly onResolveHarness?: (input: {
      readonly role: Role;
      readonly modelFamily: ModelFamily | null | undefined;
      readonly skillCatalog: ReadonlyMap<string, SkillEntry> | undefined;
    }) => void;
  },
) => {
  const swarmLayer = SwarmService.layer.pipe(Layer.provideMerge(SwarmStore.layer));
  const basePipelineLayer = PipelineService.layerTest({
    providers: pipelineOptions?.providers ?? PROVIDERS,
    ...(pipelineOptions?.limitedProviders
      ? { limitedProviders: pipelineOptions.limitedProviders }
      : {}),
  });
  const pipelineLayer =
    pipelineOptions?.onResolveHarness === undefined
      ? basePipelineLayer
      : Layer.effect(
          PipelineService.PipelineService,
          Effect.gen(function* () {
            const base = yield* PipelineService.PipelineService;
            return {
              ...base,
              resolveHarness: (role, root, options) => {
                pipelineOptions.onResolveHarness?.({
                  role,
                  modelFamily: options?.modelFamily,
                  skillCatalog: options?.skillCatalog,
                });
                const family = options?.modelFamily ?? null;
                const matched = [...(options?.skillCatalog?.values() ?? [])]
                  .filter(
                    (skill) =>
                      skill.roles.includes(role.name) &&
                      (family === null || skill.families.includes(family)),
                  )
                  .map((skill) => skill.name);
                return Effect.succeed({
                  modelFamily: family,
                  matchedSkills: matched,
                  skills: matched.map((name) => ({
                    name,
                    content: `Injected ${name} for ${family ?? "generic"}`,
                  })),
                });
              },
            };
          }),
        ).pipe(Layer.provide(basePipelineLayer));
  return McpToolAccess.HandlersLayer.layer(SwarmMcpHandlers.layer).pipe(
    Layer.provideMerge(swarmLayer),
    Layer.provideMerge(layerFakes(world)),
    Layer.provideMerge(pipelineLayer),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );
};

const callAs = Effect.fn("swarmTest.callAs")(function* (
  world: PmWorld,
  threadId: string,
  name: ToolName,
  params: Record<string, unknown>,
) {
  const toolkit = yield* SwarmToolkit;
  const parts = yield* toolkit
    .handle(name as never, params as never)
    .pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.provideService(McpInvocationContext.McpInvocationContext, scopeFor(world, threadId)),
    );
  return parts.at(-1)?.result as unknown as {
    result?: string;
    seq?: number;
    headSeq?: number;
    code?: string;
    message?: string;
  };
});

// Regression tests for swarm bugs: wakeup backlog, reuse after done, failed launches,
// silent worker stops, and read-only actions that created swarms.

const setupCoord = (world: PmWorld, id: string) => {
  const coordId = ThreadId.make(id);
  world.shells.set(
    coordId,
    shellFor(coordId, {
      projectId: ProjectId.make(PROJECT),
      title: "Swarm",
      status: "running",
      activeRunId: RunId.make(`run:${id}`),
    }),
  );
  return coordId;
};

const memberThread = (coordId: string, name: string) =>
  Effect.gen(function* () {
    const board = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
    return board!.members.find((member) => member.name === name)!.threadId;
  });

describe("swarm regressions", () => {
  it.effect("B1: a wakeup carries the newest posts, not the oldest 40", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:b1");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
      for (let i = 1; i <= 45; i++) {
        yield* callAs(world, coordId, "post_message", { text: `note ${i}` });
      }
      yield* callAs(world, coordId, "post_message", { text: "@w newest instruction" });
      const wakeup = messagesTo(world, yield* memberThread(coordId, "w")).at(-1)!.text;
      expect(wakeup).toContain("note 45");
      expect(wakeup).not.toContain("] note 1\n");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("B2: a new swarm task after `done` starts a fresh, active swarm", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:b2");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", { action: "add", name: "builder", brief: "one" });
      yield* callAs(world, coordId, "swarm", { action: "done" });
      const again = yield* callAs(world, coordId, "swarm", {
        action: "add",
        name: "builder",
        brief: "two",
      });
      expect(again.result).toContain("@builder");
      const board = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
      expect(board?.swarm.status).toBe("active");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("B3: a failed launch does not leave a member that blocks the name", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:b3");
    return Effect.gen(function* () {
      world.failLaunch = true;
      yield* callAs(world, coordId, "swarm", { action: "add", name: "fixer", brief: "x" });
      world.failLaunch = false;
      const retry = yield* callAs(world, coordId, "swarm", {
        action: "add",
        name: "fixer",
        brief: "x",
      });
      expect(retry.result).toContain("@fixer");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("B4: the coordinator is woken when a worker's run stops or fails", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:b4");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
      const service = yield* SwarmService.SwarmService;
      const workerThreadId = yield* memberThread(coordId, "w");
      const before = messagesTo(world, coordId).length;
      yield* service.syncMemberOnThreadShell(
        shellFor(ThreadId.make(workerThreadId), {
          projectId: ProjectId.make(PROJECT),
          status: "failed",
        }),
      );
      expect(messagesTo(world, coordId).length).toBeGreaterThan(before);
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("B5: asking for status from a plain thread does not create a swarm", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:b5");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", { action: "status" });
      const board = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
      expect(board).toBeNull();
    }).pipe(Effect.provide(harness(world)));
  });
});

describe("swarm coordinator tools", () => {
  it.effect("lists pipelines and roles without starting a swarm", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:tools");
    return Effect.gen(function* () {
      const list = yield* callAs(world, coordId, "swarm", { action: "pipelines" });
      expect(list.result).toContain("- feature");
      const one = yield* callAs(world, coordId, "swarm", {
        action: "pipelines",
        pipeline: "scorched-earth",
      });
      expect(one.result).toContain("playtest");
      const roles = yield* callAs(world, coordId, "swarm", { action: "roles" });
      expect(roles.result).toContain("builder");
      const board = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
      expect(board).toBeNull();
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("refuses gates outside a full-access thread", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:gates");
    return Effect.gen(function* () {
      const service = yield* SwarmService.SwarmService;
      const refused = yield* service
        .swarmAction(
          coordId,
          { runtimeMode: "approval-required", interactionMode: "default" },
          { action: "gates", commands: ["pnpm test"] },
        )
        .pipe(Effect.flip);
      expect(refused.message).toContain("full-access");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("moves a worker that hit a usage limit to another account and resumes it", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:failover");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", {
        action: "add",
        name: "w",
        role: "builder",
        brief: "build it",
      });
      const service = yield* SwarmService.SwarmService;
      const workerThreadId = yield* memberThread(coordId, "w");
      const launched = world.launches.at(-1)!;
      const before = messagesTo(world, coordId).length;
      yield* service.syncMemberOnThreadShell({
        ...shellFor(ThreadId.make(workerThreadId), {
          projectId: ProjectId.make(PROJECT),
          status: "failed",
        }),
        modelSelection: launched.modelSelection,
        lastErrorClass: "usage_limit",
        usageLimitResetAt: "2999-01-01T00:00:00.000Z",
      });
      const switched = world.commands.find(
        (command) =>
          command.type === "thread.model-selection.set" && command.threadId === workerThreadId,
      );
      expect(switched).toBeDefined();
      expect(messagesTo(world, workerThreadId).at(-1)?.text).toContain("usage limit");
      // Failover is handled without waking the coordinator.
      expect(messagesTo(world, coordId).length).toBe(before);
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("tells the coordinator when a worker goes idle without reporting", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:idle");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
      const service = yield* SwarmService.SwarmService;
      const workerThreadId = yield* memberThread(coordId, "w");
      const idle = shellFor(ThreadId.make(workerThreadId), {
        projectId: ProjectId.make(PROJECT),
        status: "idle",
      });
      yield* service.syncMemberOnThreadShell(idle);
      expect(messagesTo(world, coordId).at(-1)?.text).toContain("[idle] @w");
      // A worker that reported first is not reported again.
      yield* callAs(world, coordId, "post_message", { text: "@w again" });
      world.shells.set(workerThreadId, {
        ...world.shells.get(workerThreadId)!,
        status: "running",
        activeRunId: RunId.make(`run:${workerThreadId}`),
      });
      const reported = yield* callAs(world, workerThreadId, "post_message", {
        text: "@coordinator [done] ok",
      });
      expect(reported.seq).toBeGreaterThan(0);
      const count = messagesTo(world, coordId).length;
      yield* service.syncMemberOnThreadShell(idle);

      expect(messagesTo(world, coordId).length).toBe(count);
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("kill takes numbered copies but not other names with the same prefix", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:kill");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", { action: "add", name: "build", n: 2, brief: "x" });
      yield* callAs(world, coordId, "swarm", { action: "add", name: "build-fix", brief: "y" });
      const killed = yield* callAs(world, coordId, "swarm", { action: "kill", name: "build" });
      expect(killed.result).toContain("@build-1");
      expect(killed.result).toContain("@build-2");
      expect(killed.result).not.toContain("@build-fix");
    }).pipe(Effect.provide(harness(world)));
  });
});
