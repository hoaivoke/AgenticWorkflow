import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import type { ProviderSnapshot } from "@t3tools/pipelines";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as PipelineService from "../pipelines/PipelineService.ts";
import {
  gate,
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
  },
) => {
  const swarmLayer = SwarmService.layer.pipe(Layer.provideMerge(SwarmStore.layer));
  const pipelineLayer = PipelineService.layerTest({
    providers: pipelineOptions?.providers ?? PROVIDERS,
    ...(pipelineOptions?.limitedProviders
      ? { limitedProviders: pipelineOptions.limitedProviders }
      : {}),
  });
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

/**
 * Forks `effect` behind a TestClock sleep and wakes it: the wake returns once the fiber finished
 * or blocked, so a test can check where it got without hanging on it.
 */
const runUntilBlocked = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.sleep("1 second").pipe(Effect.andThen(effect), Effect.forkChild);
    yield* TestClock.adjust("1 second");
    return fiber;
  });

describe("swarm regressions", () => {
  it.effect(
    "B1: mentions wake only their recipients without copying unrelated board history",
    () => {
      const world = makeWorld();
      const coordId = setupCoord(world, "thread:b1");
      return Effect.gen(function* () {
        yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
        for (let i = 1; i <= 45; i++) {
          yield* callAs(world, coordId, "post_message", { text: `note ${i}` });
        }
        yield* callAs(world, coordId, "post_message", { text: "@w newest instruction" });
        const wakeup = messagesTo(world, yield* memberThread(coordId, "w")).at(-1)!.text;
        expect(wakeup).toContain("@w newest instruction");
        expect(wakeup).not.toContain("note 45");
        const worker = yield* memberThread(coordId, "w");
        expect((yield* callAs(world, worker, "read_board", { since: 0 })).result).toContain(
          "note 45",
        );
        world.shells.set(worker, {
          ...world.shells.get(worker)!,
          activeRunId: RunId.make("run:w"),
          status: "running",
        });
        expect(
          (yield* callAs(world, worker, "swarm_wait", { mentions_only: false })).result,
        ).toContain("Parked");
        yield* callAs(world, coordId, "post_message", { text: "subscribed update" });
        expect(messagesTo(world, worker).at(-1)?.text).toContain("subscribed update");
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect(
    "B6: a failed wakeup keeps the member's cursor so the next one carries the post",
    () => {
      const world = makeWorld();
      const coordId = setupCoord(world, "thread:b6");
      return Effect.gen(function* () {
        yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
        const worker = yield* memberThread(coordId, "w");
        const before = messagesTo(world, worker).length;
        world.failDispatchTo.add(worker);
        yield* callAs(world, coordId, "post_message", { text: "@w first instruction" });
        world.failDispatchTo.delete(worker);
        // Parking without `since` must not skip the post it was never sent.
        world.shells.set(worker, {
          ...world.shells.get(worker)!,
          activeRunId: RunId.make("run:w"),
          status: "running",
        });
        expect((yield* callAs(world, worker, "swarm_wait", {})).result).toContain("Parked");
        yield* callAs(world, coordId, "post_message", { text: "unrelated note" });
        yield* callAs(world, coordId, "post_message", { text: "@w second instruction" });
        const wakeups = messagesTo(world, worker).slice(before);
        expect(wakeups).toHaveLength(1);
        expect(wakeups[0]!.text).toContain("@w first instruction");
        expect(wakeups[0]!.text).toContain("@w second instruction");
        expect(wakeups[0]!.text).not.toContain("unrelated note");
        yield* callAs(world, coordId, "post_message", { text: "@w third instruction" });
        const third = messagesTo(world, worker).at(-1)!.text;
        expect(third).toContain("@w third instruction");
        expect(third).not.toContain("second instruction");
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect("B7: a wakeup stuck in one swarm does not hold up another swarm's", () => {
    const world = makeWorld();
    const coordA = setupCoord(world, "thread:b7-a");
    const coordB = setupCoord(world, "thread:b7-b");
    return Effect.gen(function* () {
      yield* callAs(world, coordA, "swarm", { action: "add", name: "wa", brief: "brief" });
      yield* callAs(world, coordB, "swarm", { action: "add", name: "wb", brief: "brief" });
      const workerA = yield* memberThread(coordA, "wa");
      const workerB = yield* memberThread(coordB, "wb");
      const stuck = yield* gate;
      world.holdDispatchTo.set(workerA, stuck.hold);
      const postA = yield* callAs(world, coordA, "post_message", { text: "@wa go" }).pipe(
        Effect.forkChild,
      );
      yield* stuck.reached;
      const postB = yield* runUntilBlocked(
        callAs(world, coordB, "post_message", { text: "@wb go" }),
      );
      const sentToB = messagesTo(world, workerB).map((message) => message.text);
      yield* stuck.open;
      yield* Fiber.join(postA);
      yield* Fiber.join(postB);
      expect(sentToB).toContainEqual(expect.stringContaining("@wb go"));
      expect(messagesTo(world, workerA).at(-1)?.text).toContain("@wa go");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("B8: a post whose delivery is still queued wakes a member that parks meanwhile", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:b8");
    return Effect.gen(function* () {
      for (const name of ["w", "v", "x"]) {
        yield* callAs(world, coordId, "swarm", { action: "add", name, brief: "brief" });
      }
      const w = yield* memberThread(coordId, "w");
      const v = yield* memberThread(coordId, "v");
      const x = yield* memberThread(coordId, "x");
      for (const worker of [w, v]) {
        world.shells.set(worker, {
          ...world.shells.get(worker)!,
          activeRunId: RunId.make(`run:${worker}`),
          status: "running",
        });
      }
      // A delivery to @x holds the swarm's queue while the rest line up behind it.
      const busy = yield* gate;
      world.holdDispatchTo.set(x, busy.hold);
      const toX = yield* callAs(world, coordId, "post_message", { text: "@x hold" }).pipe(
        Effect.forkChild,
      );
      yield* busy.reached;
      // @w parks after its post is queued; @v parks before its post is even written.
      const toW = yield* runUntilBlocked(
        callAs(world, coordId, "post_message", { text: "@w one" }),
      );
      const parkW = yield* runUntilBlocked(callAs(world, w, "swarm_wait", {}));
      const parkV = yield* runUntilBlocked(callAs(world, v, "swarm_wait", {}));
      const toV = yield* runUntilBlocked(
        callAs(world, coordId, "post_message", { text: "@v two" }),
      );
      yield* busy.open;
      for (const fiber of [toX, toW, toV]) yield* Fiber.join(fiber);
      expect((yield* Fiber.join(parkW)).result).toContain("Parked @w");
      expect((yield* Fiber.join(parkV)).result).toContain("Parked @v");
      const texts = (thread: string) => messagesTo(world, thread).map((message) => message.text);
      expect({ w: texts(w), v: texts(v) }).toEqual({
        w: [expect.stringContaining("@w one")],
        v: [expect.stringContaining("@v two")],
      });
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

  it.effect("resumes on Gemini after Antigravity Claude stops without a reset time", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:bucket-failover");
    const account = PROVIDERS[0]!;
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", {
        action: "add",
        name: "w",
        role: "builder",
        brief: "Build.",
      });
      const service = yield* SwarmService.SwarmService;
      const worker = ThreadId.make(yield* memberThread(coordId, "w"));
      const selection = world.launches.at(-1)!.modelSelection;
      expect(selection.model).toBe("claude-sonnet-5");
      yield* service.syncMemberOnThreadShell({
        ...shellFor(worker, { projectId: ProjectId.make(PROJECT), status: "failed" }),
        modelSelection: selection,
        lastErrorClass: "usage_limit",
        usageLimitResetAt: null,
      });
      expect(messagesTo(world, worker).at(-1)?.text).toContain("antigravity/gemini-4-neon");
    }).pipe(
      Effect.provide(
        harness(world, {
          providers: [
            {
              ...account,
              models: [...account.models, { slug: "claude-sonnet-5", name: "Claude Sonnet" }],
              usageWindows: [
                { id: "3p-5h", label: "Claude", remainingPercent: 90 },
                { id: "gemini-5h", label: "Gemini", remainingPercent: 50 },
              ],
            },
          ],
        }),
      ),
    );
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
      const copy = yield* memberThread(coordId, "build-1");
      const other = yield* memberThread(coordId, "build-fix");
      yield* callAs(world, coordId, "post_message", { text: "@build check now" });
      expect(messagesTo(world, copy).at(-1)?.text).toContain("check now");
      expect(messagesTo(world, other)).toHaveLength(0);
      yield* callAs(world, coordId, "post_message", { text: "@all shared" });
      expect(messagesTo(world, other).at(-1)?.text).toContain("shared");
      expect(messagesTo(world, other).at(-1)?.text).not.toContain("check now");
      const killed = yield* callAs(world, coordId, "swarm", { action: "kill", name: "build" });
      expect(killed.result).toContain("@build-1");
      expect(killed.result).toContain("@build-2");
      expect(killed.result).not.toContain("@build-fix");
    }).pipe(Effect.provide(harness(world)));
  });
});
