import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  IsoDateTime,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderSnapshot } from "@t3tools/pipelines";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import * as SqlClient from "effect/sql/SqlClient";

import { coordinatorSink } from "../agentspace/AgentSpacePrompt.ts";
import { pstack } from "../agentspace/Pstack.ts";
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

const CLAUDE = PROVIDERS[1]!;
const ANTIGRAVITY: ProviderSnapshot = {
  ...PROVIDERS[0]!,
  models: [
    ...PROVIDERS[0]!.models,
    { slug: "gemini-4-helium", name: "Gemini 4 Helium", reasoning: effort("thinkingLevel") },
  ],
};
const CODEX: ProviderSnapshot = {
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  models: [
    { slug: "gpt-6.3-astra", name: "GPT-6.3 Astra", reasoning: effort("reasoningEffort") },
    { slug: "gpt-6.2-sol", name: "GPT-6.2 Sol", reasoning: effort("reasoningEffort") },
  ],
};

const withUsage = (
  provider: ProviderSnapshot,
  remainingPercent: number,
  remainingUsd: number,
): ProviderSnapshot => ({
  ...provider,
  usageWindows: [{ id: "weekly", label: "Weekly", remainingPercent, remainingUsd }],
});

const coordinatorOn = (world: PmWorld, id: string, instanceId: string) => {
  const coordId = ThreadId.make(id);
  const shell = shellFor(coordId, {
    projectId: ProjectId.make(PROJECT),
    status: "running",
    activeRunId: RunId.make(`run:${id}`),
  });
  world.shells.set(coordId, {
    ...shell,
    modelSelection: { ...shell.modelSelection, instanceId: ProviderInstanceId.make(instanceId) },
  });
  return coordId;
};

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

type LiveBoard = SwarmService.SwarmBoardSnapshot & { readonly postsAfter?: number };

/** A coordinator thread with one worker, `w`. */
const coordinatorWithWorker = Effect.fn("swarmTest.coordinatorWithWorker")(function* (
  world: PmWorld,
  id: string,
) {
  const coordId = ThreadId.make(id);
  world.shells.set(
    coordId,
    shellFor(coordId, {
      projectId: ProjectId.make(PROJECT),
      title: "Live board",
      status: "running",
      activeRunId: RunId.make(`run:${id}`),
    }),
  );
  yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
  return { coordId, worker: world.launches.at(-1)!.threadId! };
});

/** The thread's live board, each value in a queue; needs a scope. */
const subscribeLive = Effect.fn("swarmTest.subscribeLive")(function* (threadId: string) {
  const values = yield* Queue.unbounded<LiveBoard>();
  yield* (yield* SwarmService.SwarmService).subscribeBoard(threadId).pipe(
    Stream.runForEach((value) => Queue.offer(values, value as LiveBoard)),
    Effect.forkScoped,
  );
  return values;
});

describe("Swarm mode MCP toolkit & service", () => {
  it.effect(
    "spawns sharded/worktree workers, wakes parked peers on @mention, supports channels, kill, and user posts",
    () => {
      const world = makeWorld();
      const coordId = ThreadId.make("thread:coord-1");
      world.shells.set(
        coordId,
        shellFor(coordId, {
          projectId: ProjectId.make(PROJECT),
          title: "Refactor auth",
          status: "running",
          activeRunId: RunId.make("run:coord-1"),
        }),
      );

      const markWorkerRunning = (threadId: string) => {
        const shell = world.shells.get(threadId)!;
        const matched = world.launches.find((launch) => launch.threadId === threadId);
        world.shells.set(threadId, {
          ...shell,
          providerInstanceId:
            matched?.modelSelection && "instanceId" in matched.modelSelection
              ? matched.modelSelection.instanceId
              : shell.providerInstanceId,
          status: "running",
          activeRunId: RunId.make(`run:${threadId}`),
        });
      };

      return Effect.gen(function* () {
        const titled = yield* callAs(world, coordId, "swarm", {
          action: "title",
          title: "Auth Swarm",
        });
        expect(titled.result).toContain("Auth Swarm");

        const models = yield* callAs(world, coordId, "swarm", { action: "models" });
        expect(models.result).toContain("gemini-4-neon");
        expect(models.result).toContain("claude-opus-5-5");

        // Spawn a single worktree writer and two sharded readers
        const addWriter = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "writer",
          tier: "mid",
          agent: "poteto-agent",
          workspace: "worktree",
          brief: `Read ${pstack.file("skills/poteto-mode/worker.md")} before anything else.\nImplement token validation`,
        });
        expect(addWriter.result).toContain("@writer");
        expect(addWriter.result).toContain("workspace=worktree");

        const writerLaunch = world.launches.at(-1)!;
        expect(writerLaunch.workspaceStrategy).toEqual({
          type: "worktree",
          baseRef: "main",
        });
        // pstack's kickoff: worker.md first, exactly once, then the agent file for a poteto-agent.
        const writerKickoff = writerLaunch.initialMessage?.text.split("\n") ?? [];
        const rulesLine = `Read ${pstack.file("skills/poteto-mode/worker.md")} before anything else.`;
        expect(writerKickoff[0]).toBe(rulesLine);
        expect(writerKickoff.filter((line) => line === rulesLine)).toHaveLength(1);
        expect(writerKickoff[1]).toContain(pstack.file("agents/poteto-agent.md"));
        expect(writerLaunch.modelSelection?.model).toBe("gemini-4-neon");

        const addScanners = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "scan",
          tier: "small",
          readonly: true,
          workspace: "inherit",
          tasks: ["packages/auth", "apps/server"],
          brief: "Audit module:",
        });
        expect(addScanners.result).toContain("@scan-1");
        expect(addScanners.result).toContain("@scan-2");
        const scanKickoff = world.launches.at(-1)?.initialMessage?.text ?? "";
        expect(scanKickoff.split("\n")[0]).toBe(rulesLine);
        expect(scanKickoff).toContain("Read-only");
        expect(scanKickoff).not.toContain("poteto-agent");
        expect(world.launches.at(-1)?.modelSelection?.model).toBe("gemini-4-neon");

        const boardAfterAdd = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
        expect(boardAfterAdd?.members.map((m) => m.name).toSorted()).toEqual([
          "scan-1",
          "scan-2",
          "writer",
        ]);

        const writerThreadId = boardAfterAdd!.members.find((m) => m.name === "writer")!.threadId;
        const scan1ThreadId = boardAfterAdd!.members.find((m) => m.name === "scan-1")!.threadId;
        markWorkerRunning(writerThreadId);
        markWorkerRunning(scan1ThreadId);

        // Writer parks at zero cost on the board
        const parked = yield* callAs(world, writerThreadId, "swarm_wait", { mentions_only: true });
        expect(parked.result).toContain("Parked @writer");

        // scan-1 posts a #done message mentioning @writer and @coordinator -> wakes both!
        const posted = yield* callAs(world, scan1ThreadId, "post_message", {
          text: "@writer @coordinator [done] Found token bug in #1",
        });
        expect(posted.seq).toBeGreaterThan(0);

        expect(messagesTo(world, writerThreadId).at(-1)?.text).toContain("Found token bug");
        expect(messagesTo(world, coordId).at(-1)?.text).toContain("Found token bug");

        // Create & subscribe a channel
        const ch = yield* callAs(world, coordId, "swarm", {
          action: "channel",
          op: "create",
          channel: "reviews",
          topic: "Code review findings",
        });
        expect(ch.result).toContain("#reviews");
        yield* callAs(world, scan1ThreadId, "swarm", {
          action: "channel",
          op: "subscribe",
          channel: "reviews",
        });

        // User posts via UI endpoint to #reviews -> wakes scan-1 via @#reviews
        const service = yield* SwarmService.SwarmService;
        const userPost = yield* service.postFromUser(
          coordId,
          "@#reviews Please verify edge cases",
          "reviews",
        );
        expect(userPost.channel).toBe("reviews");
        expect(messagesTo(world, scan1ThreadId).at(-1)?.text).toContain("verify edge cases");

        // Kill scan-2 and finish swarm
        const killed = yield* callAs(world, coordId, "swarm", { action: "kill", name: "scan-2" });
        expect(killed.result).toContain("Killed @scan-2");

        const readAll = yield* callAs(world, coordId, "read_board", { since: 0, channel: "*" });
        expect(readAll.result).toContain("Found token bug");

        const done = yield* callAs(world, coordId, "swarm", { action: "done" });
        expect(done.result).toContain("marked done");
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect(
    "hot-switches a worker model with automatic usage-limit failover within its tier",
    () => {
      const world = makeWorld();
      const coordId = ThreadId.make("thread:coord-model");
      world.shells.set(
        coordId,
        shellFor(coordId, {
          projectId: ProjectId.make(PROJECT),
          title: "UI Overhaul",
          status: "running",
          activeRunId: RunId.make("run:coord-model"),
        }),
      );

      const limited = new Map<string, string>([["claudeAgent", "2026-12-01T00:00:00Z"]]);

      return Effect.gen(function* () {
        // claudeAgent is at its usage limit and no mid-tier Gemini is installed, so the worker climbs
        // to the frontier tier's Gemini.
        const added = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "designer",
          tier: "mid",
          brief: "Polish the settings layout",
        });
        expect(added.result).toContain("@designer");

        const launch = world.launches.at(-1)!;
        expect(launch.modelSelection?.model).toBe("gemini-4-neon");
        world.shells.set(launch.threadId!, {
          ...world.shells.get(launch.threadId!)!,
          activeRunId: RunId.make("run:designer"),
          latestRunStartedAt: yield* DateTime.now,
          status: "running",
        });
        yield* TestClock.adjust("12 seconds");
        const resources = yield* callAs(world, launch.threadId!, "swarm", { action: "resources" });
        expect(resources.result).toContain("73% remaining");
        expect(resources.result).toContain("12s elapsed");
        expect(resources.result).not.toContain("tokens");

        // Now mark antigravity limited and un-limit claudeAgent via explicit failover test:
        // first verify explicit modelSelection hot-switch dispatches thread.model-selection.set
        const switchedExplicit = yield* callAs(world, coordId, "swarm", {
          action: "model",
          name: "designer",
          modelSelection: {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            model: "claude-sonnet-5-5",
          },
        });
        expect(switchedExplicit.result).toContain("claudeAgent/claude-sonnet-5-5");

        const setModelCommands = world.commands.filter(
          (cmd) => cmd.type === "thread.model-selection.set",
        );
        expect(setModelCommands).toHaveLength(1);
        expect(setModelCommands[0]?.modelSelection.instanceId).toBe("claudeAgent");
        expect(setModelCommands[0]?.modelSelection.model).toBe("claude-sonnet-5-5");

        // Auto-failover when modelSelection is omitted: claudeAgent is in `limited`, so it routes to antigravity
        const switchedAuto = yield* callAs(world, coordId, "swarm", {
          action: "model",
          name: "designer",
        });
        expect(switchedAuto.result).toContain("antigravity/");

        const allSetModelCommands = world.commands.filter(
          (cmd) => cmd.type === "thread.model-selection.set",
        );
        expect(allSetModelCommands).toHaveLength(2);
        expect(allSetModelCommands[1]?.modelSelection.instanceId).toBe("antigravity");

        const board = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
        const designerThreadId = board!.members.find((m) => m.name === "designer")!.threadId;
        expect(messagesTo(world, designerThreadId).at(-1)?.text).toContain("model switched to");
        expect(messagesTo(world, designerThreadId).at(-1)?.text).toContain("worker.md");
      }).pipe(
        Effect.provide(
          harness(world, {
            limitedProviders: limited,
            providers: [
              {
                ...PROVIDERS[0]!,
                usageWindows: [
                  { id: "gemini-usage", label: "Gemini", remainingPercent: 73 },
                  { id: "3p-usage", label: "Claude", remainingPercent: 0 },
                ],
              },
              PROVIDERS[1]!,
            ],
          }),
        ),
      );
    },
  );

  it.effect(
    "forks warm context from an existing member and nudges stalled workers via checkStalls",
    () => {
      const world = makeWorld();
      const coordId = ThreadId.make("thread:coord-fork-stall");
      world.shells.set(
        coordId,
        shellFor(coordId, {
          projectId: ProjectId.make(PROJECT),
          title: "Fork & stall test",
          status: "running",
          activeRunId: RunId.make("run:coord-fork-stall"),
        }),
      );
      return Effect.gen(function* () {
        yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "scout",
          tier: "small",
          brief: "Inspect the auth flow",
        });
        const boardBefore = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
        const scoutThreadId = boardBefore!.members.find((m) => m.name === "scout")!.threadId;

        // Seed scout's thread with an assistant finding so fork carries it forward
        world.messages.set(scoutThreadId, [
          { role: "assistant", text: "Root cause: token refresh races on reconnect." } as never,
        ]);

        const forked = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "fixer",
          tier: "mid",
          fork: "scout",
          brief: "Fix the token refresh race",
        });
        expect(forked.result).toContain("@fixer");
        const fixerLaunch = world.launches.at(-1)!;
        expect(fixerLaunch.initialMessage?.text).toContain("## Forked Context (from @scout)");
        expect(fixerLaunch.initialMessage?.text).toContain(
          "Root cause: token refresh races on reconnect.",
        );

        // Advance clock past the 8-minute stall threshold and run checkStalls
        const scoutShell = world.shells.get(scoutThreadId)!;
        world.shells.set(scoutThreadId, {
          ...scoutShell,
          updatedAt: yield* DateTime.now,
          activityRunStartedAt: null,
        });
        yield* TestClock.adjust("10 minutes");
        yield* (yield* SwarmService.SwarmService).checkStalls();

        const boardAfter = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
        const stallPost = boardAfter!.posts.find((p) => p.sender === "monitor");
        expect(stallPost?.text).toContain("@scout [stall]");
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect("streams the board once, then only the posts after the last one sent", () => {
    const world = makeWorld();
    const coordId = ThreadId.make("thread:coord-stream");
    world.shells.set(
      coordId,
      shellFor(coordId, {
        projectId: ProjectId.make(PROJECT),
        title: "Live board",
        status: "running",
        activeRunId: RunId.make("run:coord-stream"),
      }),
    );
    return Effect.gen(function* () {
      const service = yield* SwarmService.SwarmService;
      yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "brief" });
      for (let index = 1; index <= 120; index++) {
        yield* service.postFromUser(coordId, `note ${index}`);
      }
      const values = yield* Queue.unbounded<unknown>();
      yield* service.subscribeBoard(coordId).pipe(
        Stream.runForEach((value) => Queue.offer(values, value)),
        Effect.forkScoped,
      );
      const first = (yield* Queue.take(values)) as SwarmService.SwarmBoardSnapshot;
      expect(first.posts).toHaveLength(100);
      expect(first.hasOlderPosts).toBe(true);
      expect("postsAfter" in first).toBe(false);
      const lastSeq = first.posts.at(-1)!.seq;

      yield* service.postFromUser(coordId, "newest note");
      yield* TestClock.adjust("200 millis");
      const next = (yield* Queue.take(values)) as SwarmService.SwarmBoardSnapshot & {
        readonly postsAfter: number;
      };
      expect(next.postsAfter).toBe(lastSeq);
      expect(next.posts.map((post) => post.text)).toEqual(["newest note"]);

      const older = yield* service.getBoardForThread(coordId, {
        beforeSeq: first.posts[0]!.seq,
        postLimit: 50,
      });
      expect(older?.posts).toHaveLength(21);
      expect(older?.posts.at(-1)!.seq).toBe(first.posts[0]!.seq - 1);
      expect(older?.hasOlderPosts).toBe(false);
    }).pipe(Effect.scoped, Effect.provide(harness(world)));
  });

  it.effect(
    "a worker that hits its limit while the board is open still moves to another model",
    () => {
      const world = makeWorld();
      return Effect.gen(function* () {
        const { coordId, worker } = yield* coordinatorWithWorker(world, "coord-read-first");
        const service = yield* SwarmService.SwarmService;
        const stopped = {
          ...world.shells.get(worker)!,
          status: "failed" as const,
          activeRunId: null,
          lastErrorClass: "usage_limit" as const,
        };
        world.shells.set(worker, stopped);

        const board = yield* service.getBoardForThread(coordId);
        expect(board!.members[0]!.state).toBe("stopped");
        yield* service.syncMemberOnThreadShell(stopped);

        const after = yield* service.getBoardForThread(coordId);
        expect(after!.posts.at(-1)?.text).toContain("[failover] @w hit its usage limit");
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect("the coordinator hears of every worker that ends without reporting", () => {
    const world = makeWorld();
    const told = (coordId: string) => messagesTo(world, coordId).map((message) => message.text);
    return Effect.gen(function* () {
      const { coordId, worker } = yield* coordinatorWithWorker(world, "coord-quiet-end");
      const service = yield* SwarmService.SwarmService;
      const endTurn = Effect.suspend(() => {
        const ended = { ...world.shells.get(worker)!, status: "idle" as const, activeRunId: null };
        world.shells.set(worker, ended);
        return service.syncMemberOnThreadShell(ended);
      });

      const post = Effect.fn(function* (text: string) {
        const shell = world.shells.get(worker)!;
        const running = { ...shell, status: "running" as const, activeRunId: RunId.make("run:w") };
        world.shells.set(worker, running);
        yield* service.syncMemberOnThreadShell(running);
        expect((yield* callAs(world, worker, "post_message", { text })).seq).toBeGreaterThan(0);
      });

      yield* post("Starting on it.");
      expect(told(coordId)).toHaveLength(0);
      yield* endTurn;
      expect(told(coordId)).toHaveLength(1);
      expect(told(coordId)[0]).toContain("[idle] @w ended its turn without posting a report.");

      // A report in bold reaches the coordinator, so the end of that turn adds no notice, even
      // when a note to another worker follows it.
      yield* callAs(world, coordId, "post_message", { text: "@w carry on" });
      yield* post("**@coordinator [done]** Shipped.");
      yield* post("@peer the branch is free now.");
      expect(told(coordId)).toHaveLength(2);
      yield* endTurn;
      expect(told(coordId)).toHaveLength(2);

      // After a reset, a report from before it no longer answers for the worker.
      yield* callAs(world, coordId, "swarm", { action: "recover", name: "w" });
      yield* post("Starting again.");
      yield* endTurn;
      expect(told(coordId)).toHaveLength(3);
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("workers share a coordinator's worktree, and a kill holds what was queued", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const { coordId } = yield* coordinatorWithWorker(world, "coord-in-worktree");
      expect(world.launches.at(-1)!.workspaceStrategy).toEqual({ type: "root" });
      world.shells.set(coordId, {
        ...world.shells.get(coordId)!,
        worktreePath: "/wt/feature",
        branch: "feature",
      });
      yield* callAs(world, coordId, "swarm", { action: "add", name: "reader", brief: "Read it" });
      const launch = world.launches.at(-1)!;
      expect(launch.workspaceStrategy).toEqual({
        type: "existing_worktree",
        worktreePath: "/wt/feature",
      });

      world.shells.set(launch.threadId!, {
        ...world.shells.get(launch.threadId!)!,
        activeRunId: RunId.make("run:reader"),
      });
      yield* callAs(world, coordId, "swarm", { action: "kill", name: "reader" });
      expect(world.commands.find((command) => command.type === "run.interrupt")).toMatchObject({
        threadId: launch.threadId,
        holdQueue: true,
      });
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("each escalation climbs from the last one, and failover keeps the raised tier", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const coordId = coordinatorOn(world, "coord-escalate", "claudeAgent");
      yield* callAs(world, coordId, "swarm", {
        action: "add",
        name: "w",
        tier: "small",
        brief: "brief",
      });
      const roleOf = Effect.fn(function* () {
        const board = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
        return board!.members[0]!.role;
      });
      expect(yield* roleOf()).toBe("small");
      yield* callAs(world, coordId, "swarm", { action: "model", name: "w", escalate: 1 });
      expect(yield* roleOf()).toBe("mid");
      yield* callAs(world, coordId, "swarm", { action: "model", name: "w", escalate: 1 });
      expect(yield* roleOf()).toBe("frontier");
    }).pipe(Effect.provide(harness(world)));
  });

  it.effect("live board: a change while the first board is read still arrives", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const { coordId, worker } = yield* coordinatorWithWorker(world, "thread:live-first");
      const reading = yield* gate;
      world.holdShellRead.set(worker, reading.hold);
      const values = yield* subscribeLive(coordId);
      yield* reading.reached;
      yield* callAs(world, coordId, "swarm", { action: "title", title: "Renamed" });
      yield* reading.open;
      expect((yield* Queue.take(values)).swarm.title).toBe("Live board");
      yield* TestClock.adjust("200 millis");
      const next = yield* Queue.poll(values);
      expect(Option.map(next, (value) => value.swarm.title)).toEqual(Option.some("Renamed"));
    }).pipe(Effect.scoped, Effect.provide(harness(world)));
  });

  it.effect("live board: a change that alters nothing for the viewer sends nothing", () => {
    const world = makeWorld();
    // An idle worker parked from #0 stays as it is on every read of the board.
    const park = (worker: string) =>
      SwarmService.SwarmService.use((service) =>
        service.swarmWait(worker, { since: 0, mentionsOnly: true }),
      );
    return Effect.gen(function* () {
      const { coordId, worker } = yield* coordinatorWithWorker(world, "thread:live-noop");
      world.shells.set(worker, { ...world.shells.get(worker)!, status: "idle" });
      expect((yield* park(worker)).result).toContain("Parked @w");
      const values = yield* subscribeLive(coordId);
      const first = yield* Queue.take(values);
      expect((yield* park(worker)).result).toContain("Parked @w");
      yield* TestClock.adjust("200 millis");
      yield* (yield* SwarmService.SwarmService).postFromUser(coordId, "a real change");
      yield* TestClock.adjust("200 millis");
      const next = yield* Queue.take(values);
      expect(next.postsAfter).toBe(first.posts.at(-1)!.seq);
      expect(next.posts.map((post) => post.text)).toEqual(["a real change"]);
    }).pipe(Effect.scoped, Effect.provide(harness(world)));
  });

  it.effect("live board: sends the whole board again once 100 posts arrive between values", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const service = yield* SwarmService.SwarmService;
      const { coordId } = yield* coordinatorWithWorker(world, "thread:live-behind");
      const values = yield* subscribeLive(coordId);
      yield* Queue.take(values);
      for (let index = 1; index <= 100; index++) {
        yield* service.postFromUser(coordId, `note ${index}`);
      }
      yield* TestClock.adjust("200 millis");
      const next = yield* Queue.take(values);
      expect("postsAfter" in next).toBe(false);
      expect(next.posts).toHaveLength(100);
      expect(next.posts.at(-1)!.text).toBe("note 100");
      expect(next.hasOlderPosts).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(harness(world)));
  });

  it.effect("live board: a new swarm started while the done one is read still arrives", () => {
    const world = makeWorld();
    return Effect.gen(function* () {
      const { coordId, worker } = yield* coordinatorWithWorker(world, "thread:live-again");
      const values = yield* subscribeLive(coordId);
      const first = yield* Queue.take(values);
      const reading = yield* gate;
      world.holdShellRead.set(worker, reading.hold);
      yield* callAs(world, coordId, "swarm", { action: "done" });
      yield* TestClock.adjust("200 millis");
      yield* reading.reached;
      yield* callAs(world, coordId, "swarm", { action: "add", name: "w", brief: "again" });
      yield* reading.open;
      expect((yield* Queue.take(values)).swarm.status).toBe("done");
      yield* TestClock.adjust("200 millis");
      const next = Option.getOrUndefined(yield* Queue.poll(values));
      expect(next?.swarm.status).toBe("active");
      expect(next?.swarm.swarmId).not.toBe(first.swarm.swarmId);
    }).pipe(Effect.scoped, Effect.provide(harness(world)));
  });

  it.effect(
    "subscribeSidebarSummaries lists coordinators before they have workers, loses no worker added during the first read, skips posts that change nothing, and keeps killed workers under their coordinator",
    () => {
      const world = makeWorld();
      const coordId = ThreadId.make("coord-sub-race");
      world.shells.set(
        coordId,
        shellFor(coordId, {
          projectId: PROJECT,
          status: "running",
          activeRunId: RunId.make("run:coord-sub-race"),
        }),
      );
      return Effect.gen(function* () {
        const swarm = yield* SwarmService.SwarmService;
        yield* coordinatorSink.record(coordId);
        const firstReadHeld = yield* gate;
        const events = yield* Queue.unbounded<
          ReadonlyArray<{
            readonly coordinatorThreadId: ThreadId;
            readonly workerThreadIds: ReadonlyArray<ThreadId>;
          }>
        >();
        let seen = 0;
        const collector = yield* swarm.subscribeSidebarSummaries().pipe(
          Stream.runForEach((summaries) =>
            Effect.gen(function* () {
              yield* Queue.offer(events, summaries);
              seen += 1;
              // Hold the consumer on the initial snapshot before Stream.concat switches to updates.
              if (seen === 1) yield* firstReadHeld.hold;
            }),
          ),
          Effect.forkScoped,
        );

        const first = yield* Queue.take(events);
        expect(first).toEqual([{ coordinatorThreadId: coordId, workerThreadIds: [] }]);
        yield* firstReadHeld.reached;

        // Publish while the consumer is still on the initial snapshot (before the update stream pulls).
        yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "worker-a",
          tier: "mid",
          brief: "Ship change",
        });
        yield* firstReadHeld.open;
        yield* TestClock.adjust("100 millis");

        const second = yield* Queue.take(events);
        expect(second).toHaveLength(1);
        expect(second[0]?.workerThreadIds).toHaveLength(1);

        // Neither the post nor killing worker-a changes the list, so the next value is the one with the new coordinator.
        yield* swarm.postFromUser(coordId, "carry on");
        yield* TestClock.adjust("100 millis");
        yield* callAs(world, coordId, "swarm", { action: "kill", name: "worker-a" });
        yield* TestClock.adjust("100 millis");
        const idleId = ThreadId.make("coord-idle");
        yield* coordinatorSink.record(idleId);
        yield* TestClock.adjust("100 millis");
        expect(yield* Queue.take(events)).toEqual([
          ...second,
          { coordinatorThreadId: idleId, workerThreadIds: [] },
        ]);
        yield* Fiber.interrupt(collector);
      }).pipe(Effect.scoped, Effect.provide(harness(world)));
    },
  );

  it.effect("the coordinators migration seeds only threads that started as coordinators", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const at = "2026-10-01T00:00:00.000Z";
      const seed = Effect.fnUntraced(function* (
        id: string,
        text: string,
        lineage: object = {},
        message: object = {},
      ) {
        const thread = JSON.stringify({
          lineage: { parentThreadId: null, ...lineage },
          delegatedFrom: null,
        });
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads
            (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
             created_at, updated_at, payload_json)
          VALUES (${id}, 'p', ${id}, 'codex', 'full-access', 'default', ${at}, ${at}, ${thread})
        `;
        const first = JSON.stringify({ text, createdBy: "user", ...message });
        yield* sql`
          INSERT INTO orchestration_v2_projection_messages
            (message_id, thread_id, role, streaming, created_at, updated_at, payload_json)
          VALUES (${`${id}:first`}, ${id}, 'user', 0, ${at}, ${at}, ${first})
        `;
      });
      yield* seed("a-plain", "Add dark mode");
      yield* seed("b-path", "/Users/x fix this");
      yield* seed("c-swarm", "/swarm ship it");
      yield* seed("solo", "/solo fix the typo");
      yield* seed("provider-command", "/compact");
      yield* seed("child", "Add dark mode", { parentThreadId: "a-plain" });
      yield* seed("side-chat", "Add dark mode", { sideChat: true });
      yield* seed("agent-created", "Add dark mode", {}, { createdBy: "agent" });
      yield* seed("scheduled", "Add dark mode", {}, { scheduledTaskId: "task" });

      const seeded = yield* SwarmStore.SwarmStore.use((store) => store.listIdleCoordinators()).pipe(
        Effect.provide(SwarmStore.layer),
      );
      expect(seeded).toEqual(["a-plain", "b-path", "c-swarm"]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );

  it.effect(
    "keeps Codex for review and small jobs: other jobs and failover skip it, crossCheck uses it first",
    () => {
      const world = makeWorld();
      const coordId = coordinatorOn(world, "thread:coord-review-only", "codex");
      const providers = [
        withUsage(CODEX, 90, 90),
        withUsage(CLAUDE, 85, 40),
        withUsage(ANTIGRAVITY, 60, 20),
      ];
      const limited = new Map<string, string>();
      const add = (params: Record<string, unknown>) =>
        callAs(world, coordId, "swarm", { action: "add", brief: "Do one task", ...params });
      const launchedOn = () => world.launches.at(-1)?.modelSelection?.instanceId;

      return Effect.gen(function* () {
        const service = yield* SwarmService.SwarmService;
        const models = yield* callAs(world, coordId, "swarm", { action: "models" });
        expect(models.result).toContain("Primary: claudeAgent");
        expect(models.result).toContain("codex (codex, reviews and small tier only)");

        // A Codex primary stored before Codex was kept for review is replaced.
        yield* callAs(world, coordId, "swarm", { action: "title", title: "Review only" });
        const store = yield* SwarmStore.SwarmStore;
        const { swarm } = (yield* store.findSwarmForThread(coordId))!;
        yield* store.setSwarmPrimaryInstance(swarm.swarmId, "codex", swarm.createdAt);
        yield* add({ name: "builder", tier: "frontier" });
        expect(launchedOn()).toBe("claudeAgent");
        const builder = world.launches.at(-1)!;
        const board = yield* service.getBoardForThread(coordId);
        expect(board?.swarm.primaryInstanceId).toBe("claudeAgent");

        // With no tier, a worker would run on the caller's model, which is Codex here.
        const untiered = yield* add({ name: "helper" });
        expect(launchedOn()).toBe("claudeAgent");
        expect(untiered.result).toContain("used the mid tier");

        yield* add({ name: "reviewer", tier: "mid", crossCheck: true });
        expect(launchedOn()).toBe("codex");

        // Failover leaves Claude for Antigravity although Codex has more usage left.
        yield* service.syncMemberOnThreadShell({
          ...world.shells.get(builder.threadId!)!,
          status: "failed",
          lastErrorClass: "usage_limit",
          usageLimitResetAt: IsoDateTime.make("2099-01-01T00:00:00Z"),
        });
        const switched = world.commands.findLast(
          (command) => command.type === "thread.model-selection.set",
        );
        expect(switched?.modelSelection.instanceId).toBe("antigravity");

        limited.set("claudeAgent", "2099-01-01T00:00:00Z");
        limited.set("antigravity", "2099-01-01T00:00:00Z");
        const launches = world.launches.length;
        for (const params of [{ name: "late", tier: "mid" }, { name: "later" }]) {
          const refused = yield* add(params);
          expect(refused.message).toContain(
            "Codex is kept for coordinating, review and small jobs",
          );
        }
        expect(world.launches).toHaveLength(launches);
        yield* add({ name: "scout", tier: "small" });
        expect(world.launches.at(-1)?.modelSelection?.model).toBe("gpt-6.2-sol");
        yield* add({
          name: "pinned",
          modelSelection: { instanceId: "codex", model: "gpt-6.2-sol" },
        });
        expect(launchedOn()).toBe("codex");

        // With Codex spent too, crossCheck still avoids the primary's family.
        limited.clear();
        limited.set("codex", "2099-01-01T00:00:00Z");
        yield* add({ name: "judge", tier: "frontier", crossCheck: true });
        expect(launchedOn()).toBe("antigravity");
      }).pipe(Effect.provide(harness(world, { providers, limitedProviders: limited })));
    },
  );

  const sharingCases: ReadonlyArray<{
    readonly name: string;
    readonly tier: "small" | "frontier";
    /** Most dollars left first, so the first account is the primary. */
    readonly accounts: ReadonlyArray<readonly [ProviderSnapshot, number]>;
    readonly expected: ReadonlyArray<string>;
  }> = [
    {
      name: "keeps every worker on a primary at 16%",
      tier: "frontier",
      accounts: [
        [CLAUDE, 16],
        [ANTIGRAVITY, 85],
      ],
      expected: ["claudeAgent", "claudeAgent"],
    },
    {
      name: "alternates between every worker account once the primary is at 15%, never Codex",
      tier: "frontier",
      accounts: [
        [CLAUDE, 15],
        [ANTIGRAVITY, 85],
        [CODEX, 90],
      ],
      expected: ["claudeAgent", "antigravity", "claudeAgent", "antigravity"],
    },
    {
      name: "gives a `small` share to an account that only has stronger models",
      tier: "small",
      accounts: [
        [CLAUDE, 10],
        [PROVIDERS[0]!, 12],
      ],
      expected: ["claudeAgent", "antigravity", "claudeAgent"],
    },
    {
      name: "shares `small` jobs with Codex while the primary has plenty left",
      tier: "small",
      accounts: [
        [CLAUDE, 80],
        [ANTIGRAVITY, 85],
        [CODEX, 16],
      ],
      expected: ["claudeAgent", "codex", "claudeAgent", "codex"],
    },
    {
      name: "keeps the last 15% of Codex for reviews",
      tier: "small",
      accounts: [
        [CLAUDE, 80],
        [CODEX, 15],
      ],
      expected: ["claudeAgent", "claudeAgent"],
    },
    {
      name: "gives no share to an account that could only run a weaker tier",
      tier: "frontier",
      accounts: [
        [ANTIGRAVITY, 15],
        [{ ...CLAUDE, models: CLAUDE.models.filter((m) => m.slug.includes("sonnet")) }, 85],
      ],
      expected: ["antigravity", "antigravity"],
    },
    {
      name: "treats Codex as an ordinary account when no other account can run a worker",
      tier: "frontier",
      accounts: [[CODEX, 60]],
      expected: ["codex"],
    },
  ];

  it.effect.each(sharingCases)("account sharing: $name", ({ tier, accounts, expected }) => {
    const world = makeWorld();
    const coordId = coordinatorOn(world, "thread:coord-low-primary", accounts[0]![0].instanceId);
    const providers = accounts.map(([provider, remainingPercent], index) =>
      withUsage(provider, remainingPercent, 90 - index * 10),
    );
    const primary = providers[0]!.instanceId;

    return Effect.gen(function* () {
      const service = yield* SwarmService.SwarmService;
      for (const [index, account] of expected.entries()) {
        const added = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: `w${index}`,
          tier,
          brief: "Do one task",
        });
        const launch = world.launches.at(-1)!;
        expect(launch.modelSelection?.instanceId).toBe(account);
        if (expected.some((id) => id !== primary)) {
          expect(added.result).toContain(`@w${index} on ${account}`);
        } else {
          expect(added.result).not.toContain("split across accounts");
        }

        // The worker finishes before the next one is added.
        world.shells.set(launch.threadId!, {
          ...world.shells.get(launch.threadId!)!,
          status: "idle",
        });
        const board = yield* service.getBoardForThread(coordId);
        expect(board?.members.some((member) => member.state === "working")).toBe(false);
        expect(board?.swarm.primaryInstanceId).toBe(primary);
        yield* TestClock.adjust("1 second");
      }
    }).pipe(Effect.provide(harness(world, { providers })));
  });
});
