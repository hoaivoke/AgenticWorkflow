import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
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
} from "./Swarm.testkit.ts";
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
        tier: "frontier",
        modelSelection: { instanceId: "antigravity", model: "claude-sonnet-5" },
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
        tier: "mid",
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

  it.effect(
    "worker briefs reserve [done] for finished work and name [blocked] for blockers",
    () => {
      const world = makeWorld();
      const coordId = setupCoord(world, "thread:blocked-brief");
      return Effect.gen(function* () {
        yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
        const brief = world.launches.at(-1)!.initialMessage!.text;
        expect(brief).toContain(
          "`@coordinator [done]` with results and checks only when the work is complete",
        );
        expect(brief).toContain("`@coordinator [blocked]` with the blocker and what you need next");
        expect(brief).not.toContain("with results, checks and blockers when finished or blocked");
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect(
    "limits the review loop: reviewer rules survive failover, repeat rounds are flagged",
    () => {
      const world = makeWorld();
      const coordId = setupCoord(world, "thread:review-loop");
      return Effect.gen(function* () {
        const add = (name: string, extra: Record<string, unknown>) =>
          callAs(world, coordId, "swarm", {
            action: "add",
            name,
            tier: "frontier",
            brief: "Do it",
            ...extra,
          });
        const kickoff = () => world.launches.at(-1)?.initialMessage?.text ?? "";
        yield* add("writer", {});
        expect(kickoff()).toContain("A review finding is a claim, not an order");
        expect(kickoff()).not.toContain("When reviewing");
        yield* add("reviewer", { crossCheck: true });
        expect(kickoff()).toContain("No findings is a normal result");
        expect(kickoff()).not.toContain("not an order");
        const [writer, reviewer] = [
          yield* memberThread(coordId, "writer"),
          yield* memberThread(coordId, "reviewer"),
        ];
        yield* callAs(world, coordId, "swarm", { action: "recover", name: "reviewer" });
        expect(messagesTo(world, reviewer).at(-1)?.text).toContain(
          "No findings is a normal result",
        );

        for (const id of [writer, reviewer]) {
          world.shells.set(id, { ...world.shells.get(id)!, activeRunId: RunId.make(`run:${id}`) });
        }
        const report = (threadId: string) =>
          callAs(world, threadId, "post_message", { text: "@coordinator [done] Finished." });
        const sendBack = (name: string) =>
          callAs(world, coordId, "post_message", { text: `@${name} One more thing.` });
        yield* report(writer);
        expect((yield* sendBack("writer")).result).not.toContain("review round");
        yield* report(writer);
        yield* report(reviewer);
        yield* report(reviewer);
        expect((yield* sendBack("reviewer")).result).not.toContain("review round");
        const sent = messagesTo(world, writer).length;
        expect((yield* sendBack("writer")).result).toContain("@writer has already posted [done] 2");
        expect(messagesTo(world, writer).length).toBe(sent + 1);
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect("a [blocked] report wakes a parked coordinator with or without a mention", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:blocked-wake");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
      const worker = yield* memberThread(coordId, "w");
      world.shells.set(worker, {
        ...world.shells.get(worker)!,
        activeRunId: RunId.make("run:w"),
        status: "running",
      });
      expect((yield* callAs(world, coordId, "swarm_wait", {})).result).toContain("parked");

      yield* callAs(world, worker, "post_message", {
        text: "@coordinator [blocked] No tool access; need someone to run the check.",
      });
      expect(messagesTo(world, coordId).at(-1)?.text).toContain("[blocked] No tool access");

      yield* callAs(world, worker, "post_message", { text: "[blocked] still no repo access" });
      expect(messagesTo(world, coordId).at(-1)?.text).toContain("[blocked] still no repo access");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("stops two workers pinging each other until the coordinator steps in", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:peer-loop");
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", { action: "add", name: "a", brief: "brief" });
      yield* callAs(world, coordId, "swarm", { action: "add", name: "b", brief: "brief" });
      const a = yield* memberThread(coordId, "a");
      const b = yield* memberThread(coordId, "b");
      for (const worker of [a, b]) {
        world.shells.set(worker, {
          ...world.shells.get(worker)!,
          activeRunId: RunId.make(`run:${worker}`),
          status: "running",
        });
      }
      yield* callAs(world, coordId, "post_message", { text: "@a @b pair on the fix" });
      const ping = (n: number) =>
        n % 2 === 1
          ? callAs(world, a, "post_message", { text: `@b over to you ${n}` })
          : callAs(world, b, "post_message", { text: `@a back to you ${n}` });

      // A report to the coordinator is not a post between workers.
      yield* callAs(world, a, "post_message", { text: "@coordinator progress: halfway" });
      for (let n = 1; n <= 20; n++) {
        const before = messagesTo(world, n % 2 === 1 ? b : a).length;
        expect((yield* ping(n)).result).not.toContain("not woken");
        expect(messagesTo(world, n % 2 === 1 ? b : a).length).toBe(before + 1);
      }
      const coordinatorNotices = () =>
        messagesTo(world, coordId).filter((message) => message.text.includes("[loop]"));
      expect(coordinatorNotices()).toHaveLength(0);

      const bBefore = messagesTo(world, b).length;
      expect((yield* ping(21)).result).toContain("Other workers were not woken");
      expect((yield* ping(23)).result).toContain("Other workers were not woken");
      expect(messagesTo(world, b).length).toBe(bBefore);
      expect(coordinatorNotices()).toHaveLength(1);

      // The coordinator's next post wakes b with the posts it missed.
      yield* callAs(world, coordId, "post_message", { text: "@b take it from here" });
      const resumed = messagesTo(world, b).at(-1)!.text;
      expect(resumed).toContain("over to you 21");
      expect(resumed).toContain("over to you 23");
      expect((yield* ping(24)).result).not.toContain("not woken");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("keeps nudging a coordinator after a [blocked] report but not after [done]", () => {
    const world = makeWorld();
    const coordId = setupCoord(world, "thread:blocked-stall");
    const stallPosts = (swarmCoord: string) =>
      Effect.gen(function* () {
        const board = yield* (yield* SwarmService.SwarmService).getBoardForThread(swarmCoord);
        return board!.posts.filter(
          (post) => post.sender === "monitor" && post.text.includes("All workers are waiting"),
        );
      });
    return Effect.gen(function* () {
      const service = yield* SwarmService.SwarmService;
      yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
      const worker = yield* memberThread(coordId, "w");
      const workerShell = world.shells.get(worker)!;
      world.shells.set(worker, {
        ...workerShell,
        status: "running",
        activeRunId: RunId.make(`run:${worker}`),
      });
      yield* callAs(world, worker, "post_message", {
        text: "@coordinator [blocked] Cannot run tools; need a runner.",
      });
      world.shells.set(worker, { ...world.shells.get(worker)!, status: "idle" });
      yield* service.syncMemberOnThreadShell(world.shells.get(worker)!);
      world.shells.set(coordId, { ...world.shells.get(coordId)!, status: "idle" });

      yield* TestClock.adjust("10 minutes");
      yield* service.checkStalls();
      expect(yield* stallPosts(coordId)).toHaveLength(1);

      yield* callAs(world, worker, "post_message", { text: "@coordinator [done] ok" });
      yield* TestClock.adjust("20 minutes");
      yield* service.checkStalls();
      expect(yield* stallPosts(coordId)).toHaveLength(1);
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

const bytes = (text: string | undefined) => Buffer.byteLength(text ?? "");
/** The first `read_board {...}` call a message offers. */
const offeredCall = (text: string | undefined) =>
  JSON.parse(/read_board (\{[^}]*\})/.exec(text ?? "")![1]!) as Record<string, unknown>;

describe("bounded board reads", () => {
  const setup = (id: string) => {
    const world = makeWorld();
    const coordId = setupCoord(world, id);
    return {
      world,
      coordId,
      start: Effect.gen(function* () {
        yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
        const worker = yield* memberThread(coordId, "w");
        world.shells.set(worker, {
          ...world.shells.get(worker)!,
          activeRunId: RunId.make("run:w"),
          status: "running",
        });
        return worker;
      }),
    };
  };

  /** Reads one post by `seq` page by page and returns the text it reassembles. */
  const readWhole = Effect.fn("swarmTest.readWhole")(function* (
    world: PmWorld,
    threadId: string,
    seq: number,
    channel?: string,
  ) {
    let text = "";
    let offset = 0;
    for (let pages = 0; pages < 50; pages++) {
      const page = yield* callAs(world, threadId, "read_board", {
        seq,
        ...(offset > 0 ? { offset } : {}),
        ...(channel === undefined ? {} : { channel }),
      });
      const body = page.result!.slice(page.result!.indexOf("\n") + 1);
      const marker = body.lastIndexOf("\n[Continues: ");
      expect(bytes(page.result)).toBeLessThan(16_400);
      if (marker < 0) return { text: text + body, pages: pages + 1 };
      text += body.slice(0, marker);
      const next = offeredCall(body.slice(marker));
      expect(next.seq).toBe(seq);
      expect(next.channel).toBe(channel);
      offset = next.offset as number;
    }
    return yield* Effect.die("post never ended");
  });

  it.effect("keeps a short board read exactly as it was", () => {
    const { world, coordId, start } = setup("thread:rb-small");
    return Effect.gen(function* () {
      const worker = yield* start;
      yield* callAs(world, coordId, "post_message", { text: "first" });
      yield* callAs(world, coordId, "post_message", { text: "@w second" });
      expect(yield* callAs(world, worker, "read_board", { since: 1 })).toEqual({
        headSeq: 3,
        result:
          "Board posts (2, head #3):\n\n[#2 #main @coordinator] first\n\n[#3 #main @coordinator] @w second",
      });
      expect((yield* callAs(world, worker, "read_board", { since: 3 })).result).toBe(
        "No posts after #3 (head #3).",
      );
      expect(messagesTo(world, worker).at(-1)?.text).toBe(
        '<swarm_wakeup swarm="Swarm" as="@w">\nBoard update on #main:\n\n[#3 #main @coordinator] @w second\n</swarm_wakeup>',
      );
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("reads one post by seq and ignores since", () => {
    const { world, coordId, start } = setup("thread:rb-seq");
    return Effect.gen(function* () {
      const worker = yield* start;
      for (const text of ["one", "two", "three"]) {
        yield* callAs(world, coordId, "post_message", { text });
      }
      expect(yield* callAs(world, worker, "read_board", { seq: 3, since: 4 })).toEqual({
        headSeq: 4,
        result: "[#3 #main @coordinator]\ntwo",
      });
      expect((yield* callAs(world, worker, "read_board", { seq: 9 })).result).toBe(
        "No post #9 (head #4).",
      );
      const stray = yield* callAs(world, worker, "read_board", { offset: 5 });
      expect(stray.message).toContain("`seq`");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("continues a long multibyte post losslessly across pages", () => {
    const { world, coordId, start } = setup("thread:rb-multibyte");
    return Effect.gen(function* () {
      const worker = yield* start;
      const long = `${"日本語🙂é ".repeat(4_000)}tail`;
      const posted = yield* callAs(world, coordId, "post_message", { text: long });
      const whole = yield* readWhole(world, worker, posted.seq!);
      expect(whole.pages).toBeGreaterThan(3);
      expect(whole.text).toBe(long);
      // A misaligned offset lands on the next whole character instead of splitting one.
      const odd = yield* callAs(world, worker, "read_board", { seq: posted.seq, offset: 1 });
      expect(odd.result).not.toContain("\uFFFD");
      expect(odd.result).toContain("(bytes 3–");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("pages a long board by bytes and rows with an actionable next cursor", () => {
    const { world, coordId, start } = setup("thread:rb-pages");
    return Effect.gen(function* () {
      const worker = yield* start;
      for (let i = 1; i <= 130; i++) {
        yield* callAs(world, coordId, "post_message", { text: `short ${i}` });
      }
      const seen: Array<number> = [];
      let call: Record<string, unknown> = { since: 0 };
      let pages = 0;
      while (pages++ < 10) {
        const page = yield* callAs(world, worker, "read_board", call);
        expect(page.headSeq).toBe(131);
        expect(bytes(page.result)).toBeLessThan(16_400);
        for (const match of page.result!.matchAll(/^\[#(\d+) #main/gm)) seen.push(Number(match[1]));
        if (!page.result!.includes("[More posts follow: ")) break;
        call = offeredCall(page.result);
      }
      expect(seen).toEqual(Array.from({ length: 131 }, (_, i) => i + 1));
      expect(pages).toBe(3);

      // Bytes bind before rows when each post is large.
      for (let i = 1; i <= 10; i++) {
        yield* callAs(world, coordId, "post_message", { text: `big ${i} ${"x".repeat(3_000)}` });
      }
      const heavy = yield* callAs(world, worker, "read_board", { since: 131 });
      expect(heavy.result).toContain("Board posts (5, head #141)");
      expect(offeredCall(heavy.result)).toEqual({ since: 136 });
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("splits a first post larger than a page and then resumes after it", () => {
    const { world, coordId, start } = setup("thread:rb-first-big");
    return Effect.gen(function* () {
      const worker = yield* start;
      const long = "z".repeat(40_000);
      yield* callAs(world, coordId, "post_message", { text: long });
      yield* callAs(world, coordId, "post_message", { text: "after" });
      const page = yield* callAs(world, worker, "read_board", { since: 1 });
      expect(page.result).toContain("(bytes 0–16000 of 40000)");
      expect(page.result).toContain('read_board {"seq":2,"offset":16000}');
      expect(page.result).toContain('read_board {"since":2}');
      expect(page.result).not.toContain("after");
      expect((yield* callAs(world, worker, "read_board", { since: 2 })).result).toContain("after");
      expect((yield* readWhole(world, worker, 2)).text).toBe(long);
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("applies channel scope to exact reads and keeps the filter in continuations", () => {
    const { world, coordId, start } = setup("thread:rb-channels");
    return Effect.gen(function* () {
      const worker = yield* start;
      const long = `audit ${"q".repeat(20_000)}`;
      const posted = yield* callAs(world, coordId, "post_message", {
        text: long,
        channel: "audit",
      });
      yield* callAs(world, coordId, "post_message", { text: "main note" });
      const hidden = yield* callAs(world, worker, "read_board", { seq: posted.seq });
      expect(hidden.result).toBe('Post #2 is outside #main; add channel "*" to read it.');
      expect((yield* callAs(world, worker, "read_board", { since: 0 })).result).not.toContain(
        "audit",
      );
      expect((yield* readWhole(world, worker, posted.seq!, "*")).text).toBe(long);
      // The coordinator reads every channel by default.
      expect((yield* readWhole(world, coordId, posted.seq!)).text).toBe(long);
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("excerpts an oversized mention across channels and points at its middle", () => {
    const { world, coordId, start } = setup("thread:rb-excerpt");
    return Effect.gen(function* () {
      const worker = yield* start;
      const long = `@w head-marker ${"日本語 ".repeat(1_500)}MIDDLE-NEEDLE ${"b".repeat(8_000)} tail-marker`;
      const posted = yield* callAs(world, coordId, "post_message", {
        text: long,
        channel: "audit",
      });
      const wake = messagesTo(world, worker).at(-1)!.text;
      expect(bytes(wake)).toBeLessThan(4_600);
      expect(wake).toContain("head-marker");
      expect(wake).toContain("tail-marker");
      expect(wake).not.toContain("MIDDLE-NEEDLE");
      const call = offeredCall(wake);
      expect(call).toEqual({ seq: posted.seq, offset: expect.any(Number), channel: "*" });
      const middle = yield* callAs(world, worker, "read_board", call);
      expect(middle.result).toContain("MIDDLE-NEEDLE");
      expect(middle.result).not.toContain("head-marker");
      // Excerpting never changes who is woken.
      expect(messagesTo(world, coordId).some((m) => m.text.includes("head-marker"))).toBe(false);
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("excerpts a long [done] report to the coordinator but never the user's words", () => {
    const { world, coordId, start } = setup("thread:rb-coordinator");
    return Effect.gen(function* () {
      const worker = yield* start;
      const report = `[done] summary ${"detail ".repeat(3_000)}FINAL-LINE`;
      const posted = yield* callAs(world, worker, "post_message", { text: report });
      const wake = messagesTo(world, coordId).at(-1)!.text;
      expect(bytes(wake)).toBeLessThan(4_600);
      expect(wake).toContain("[done] summary");
      expect(wake).toContain("FINAL-LINE");
      expect(offeredCall(wake)).toEqual({ seq: posted.seq, offset: expect.any(Number) });

      const instruction = `Please keep every detail: ${"u".repeat(20_000)} END-OF-USER-TEXT`;
      yield* (yield* SwarmService.SwarmService).postFromUser(coordId, instruction);
      const userWake = messagesTo(world, coordId).at(-1)!.text;
      expect(userWake).toContain(instruction);
      expect(userWake).not.toContain("omitted");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("bounds a failed-dispatch backlog, keeping the newest post and a way back", () => {
    const { world, coordId, start } = setup("thread:rb-backlog");
    return Effect.gen(function* () {
      const worker = yield* start;
      world.failDispatchTo.add(worker);
      for (let i = 1; i <= 5; i++) {
        yield* callAs(world, coordId, "post_message", {
          text: `@w step ${i} ${"s".repeat(3_400)}`,
        });
      }
      world.failDispatchTo.delete(worker);
      yield* callAs(world, coordId, "post_message", { text: "@w step 6 now" });
      const wake = messagesTo(world, worker).at(-1)!.text;
      expect(bytes(wake)).toBeLessThan(12_600);
      expect(wake).toContain("step 6 now");
      expect(wake).not.toContain("step 1 ");
      expect(wake).toContain(
        'Older posts after #1 are not shown; to read them: read_board {"since":1,"channel":"*"}',
      );
      const recovered = yield* callAs(world, worker, "read_board", { since: 0, channel: "*" });
      expect(recovered.result).toContain("step 1 ");
    }).pipe(Effect.provide(harness(world)));
  });
});
