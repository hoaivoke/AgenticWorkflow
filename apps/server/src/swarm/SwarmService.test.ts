import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2ThreadShell,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { BUG_REPRO_GUIDANCE, type ProviderSnapshot } from "@t3tools/pipelines";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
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
    readonly diskSkills?: ReadonlyArray<string>;
    readonly root?: string;
    readonly files?: ReadonlyArray<{ readonly path: string; readonly text: string }>;
  },
) => {
  const swarmLayer = SwarmService.layer.pipe(Layer.provideMerge(SwarmStore.layer));
  const pipelineLayer = PipelineService.layerTest({
    providers: pipelineOptions?.providers ?? PROVIDERS,
    ...(pipelineOptions?.diskSkills ? { diskSkills: pipelineOptions.diskSkills } : {}),
    ...(pipelineOptions?.root ? { root: pipelineOptions.root } : {}),
    ...(pipelineOptions?.files ? { files: pipelineOptions.files } : {}),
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
          role: "builder",
          workspace: "worktree",
          brief: "Implement token validation",
        });
        expect(addWriter.result).toContain("@writer");
        expect(addWriter.result).toContain("workspace=worktree");

        const writerLaunch = world.launches.at(-1)!;
        expect(writerLaunch.workspaceStrategy).toEqual({
          type: "worktree",
          baseRef: "main",
        });
        expect(writerLaunch.initialMessage?.text).toContain(BUG_REPRO_GUIDANCE);

        const addScanners = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "scan",
          role: "verifier",
          workspace: "inherit",
          tasks: ["packages/auth", "apps/server"],
          brief: "Audit module:",
        });
        expect(addScanners.result).toContain("@scan-1");
        expect(addScanners.result).toContain("@scan-2");
        expect(world.launches.at(-1)?.initialMessage?.text).not.toContain(BUG_REPRO_GUIDANCE);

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
    "binds a customizable pipeline, posts its blueprint to #main, and shows it in status",
    () => {
      const world = makeWorld();
      const coordId = ThreadId.make("thread:coord-pipe");
      world.shells.set(
        coordId,
        shellFor(coordId, {
          projectId: ProjectId.make(PROJECT),
          title: "",
          status: "running",
          activeRunId: RunId.make("run:coord-pipe"),
        }),
      );

      return Effect.gen(function* () {
        const bound = yield* callAs(world, coordId, "swarm", {
          action: "pipeline",
          pipeline: "feature",
          goal: "Ship OAuth login",
        });
        expect(bound.result).toContain('Bound pipeline "feature"');
        // The blueprint speaks to a swarm coordinator, not a PM.
        expect(bound.result).toContain('`swarm` action "add"');
        expect(bound.result).not.toContain("pm_worker_start");
        expect(bound.result).not.toContain("do yourself");
        expect(bound.result).toContain("without `fork`");

        const snapshot = yield* (yield* SwarmService.SwarmService).getBoardForThread(coordId);
        expect(snapshot?.pipeline?.name).toBe("feature");
        expect(snapshot?.pipeline?.stages.length).toBeGreaterThan(0);

        const status = yield* callAs(world, coordId, "swarm", { action: "status" });
        expect(status.result).toContain("Pipeline: feature");
        expect(status.result).toContain("feature: Ship OAuth login");

        const board = yield* callAs(world, coordId, "read_board", { since: 0, channel: "main" });
        expect(board.result).toContain("Pipeline feature:");
        expect(board.result).toContain("Goal: Ship OAuth login");
        yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "owner",
          role: "builder",
          brief: "Implement the login.",
          modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-5" },
        });
        expect(world.launches.at(-1)?.initialMessage?.text).toContain("builder (frontier tier)");
        expect(world.launches.at(-1)?.initialMessage?.text).toContain("progress.md");
        expect(world.launches.at(-1)?.initialMessage?.text).not.toContain(BUG_REPRO_GUIDANCE);
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect(
    "hot-switches a worker model with automatic usage-limit failover and discovers catalog skills without injecting them",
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
        // claudeAgent is at its usage limit -> ui-builder routes to antigravity/gemini and gets gemini skills
        const added = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "designer",
          role: "ui-builder",
          brief: "Polish the studio skills matrix",
        });
        expect(added.result).toContain("@designer");

        const launch = world.launches.at(-1)!;
        expect(launch.initialMessage?.text).toContain("gemini-frontend-design");
        expect(launch.initialMessage?.text).not.toContain("typographic hierarchy");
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
        const lookup = yield* callAs(world, launch.threadId!, "swarm", {
          action: "skill",
          name: "gemini-frontend-design",
        });
        expect(lookup.result).toContain("typographic hierarchy");
        const refused = yield* callAs(world, launch.threadId!, "swarm", {
          action: "skill",
          name: "../other.md",
        });
        expect(refused.code).toBe("invalid_request");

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
    "looks a skill up project-first: a disk SKILL.md wins, then the catalog with family notes",
    () => {
      const world = makeWorld();
      const coordId = ThreadId.make("thread:coord-skill-lookup");
      world.shells.set(
        coordId,
        shellFor(coordId, {
          projectId: ProjectId.make(PROJECT),
          title: "Skill lookup",
          status: "running",
          activeRunId: RunId.make("run:coord-skill-lookup"),
        }),
      );
      return Effect.gen(function* () {
        const disk = yield* callAs(world, coordId, "swarm", {
          action: "skill",
          name: "house-style",
        });
        // Project references resolve against the project root, since the caller may be in a worktree.
        expect(disk.result).toBe("Read /repo/.agents/skills/house-style/SKILL.md.");
        // A disk skill shadows the catalog entry of the same name, so no stale body is served.
        const shadowed = yield* callAs(world, coordId, "swarm", {
          action: "skill",
          name: "tdd-verification",
        });
        expect(shadowed.result).toContain("Read /repo/.agents/skills/tdd-verification/SKILL.md.");
        expect(shadowed.result).not.toContain("Write focused tests");
        const catalog = yield* callAs(world, coordId, "swarm", {
          action: "skill",
          name: "diff-discipline",
        });
        expect(catalog.result).toContain("Touch only the files required");
        const missing = yield* callAs(world, coordId, "swarm", {
          action: "skill",
          name: "nothing-here",
        });
        expect(missing.code).toBe("invalid_request");
        // Only the exact name is served, never another skill the lookup role happens to match.
        const omitted = yield* callAs(world, coordId, "swarm", { action: "skill" });
        expect(omitted.code).toBe("invalid_request");
      }).pipe(
        Effect.provide(
          harness(world, {
            diskSkills: ["house-style", "tdd-verification", "collision"],
            root: "/repo",
            // A catalog entry that names the lookup's own synthetic role must never answer for another name.
            files: [
              {
                path: "skills.yaml",
                text: "- { name: collision, title: C, description: C, category: docs, roles: [skill-lookup], families: [claude, codex, gemini], instructions: Collide. }\n",
              },
            ],
          }),
        ),
      );
    },
  );

  it.effect("binds the scorched-earth pipeline and shows it in status", () => {
    const world = makeWorld();
    const coordId = ThreadId.make("thread:coord-scorched");
    world.shells.set(
      coordId,
      shellFor(coordId, {
        projectId: ProjectId.make(PROJECT),
        title: "",
        status: "running",
        activeRunId: RunId.make("run:coord-scorched"),
      }),
    );
    return Effect.gen(function* () {
      const bound = yield* callAs(world, coordId, "swarm", {
        action: "pipeline",
        pipeline: "scorched-earth",
        goal: "verify worker counts",
      });
      expect(bound.result).toContain('Bound pipeline "scorched-earth"');
      expect(bound.result).toContain("scenario-generator");
      expect(bound.result).toContain("playtester");
      expect(bound.result).toContain("troubleshooter");

      const status = yield* callAs(world, coordId, "swarm", { action: "status" });
      expect(status.result).toContain("Pipeline: scorched-earth");
    }).pipe(Effect.provide(harness(world)));
  });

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
          role: "researcher",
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
          role: "builder",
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

  it.effect(
    "blocks fork on review roles and routes reviewers onto a different provider from the builder",
    () => {
      const world = makeWorld();
      const coordId = ThreadId.make("thread:coord-goldfish");
      world.shells.set(
        coordId,
        shellFor(coordId, {
          projectId: ProjectId.make(PROJECT),
          title: "Goldfish separation",
          status: "running",
          activeRunId: RunId.make("run:coord-goldfish"),
        }),
      );
      return Effect.gen(function* () {
        const addedBuilder = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "coder",
          role: "builder",
          brief: "Implement feature",
        });
        expect(addedBuilder.result).toContain("@coder");
        const builderLaunch = world.launches.at(-1)!;
        const builderInstanceId =
          builderLaunch.modelSelection && "instanceId" in builderLaunch.modelSelection
            ? builderLaunch.modelSelection.instanceId
            : undefined;
        expect(builderInstanceId).toBeDefined();
        const builderThreadId = builderLaunch.threadId!;
        const builderShell = world.shells.get(builderThreadId)!;
        world.shells.set(builderThreadId, {
          ...builderShell,
          providerInstanceId: builderInstanceId!,
        });

        // Passing fork to a reviewer is rejected so it stays cold (Goldfish).
        const forkedReview = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "badrev",
          role: "reviewer",
          fork: "coder",
          brief: "Review the diff",
        });
        expect(forkedReview.code).toBe("invalid_request");
        expect(forkedReview.message).toContain("without `fork`");

        // Fresh reviewer is automatically routed away from the builder's provider.
        const addedReviewer = yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "rev",
          role: "reviewer",
          brief: "Review the diff cold",
        });
        expect(addedReviewer.result).toContain("@rev");
        const reviewerLaunch = world.launches.at(-1)!;
        const reviewerInstanceId =
          reviewerLaunch.modelSelection && "instanceId" in reviewerLaunch.modelSelection
            ? reviewerLaunch.modelSelection.instanceId
            : undefined;
        expect(reviewerInstanceId).toBeDefined();
        expect(reviewerInstanceId).not.toBe(builderInstanceId);
      }).pipe(Effect.provide(harness(world)));
    },
  );

  it.effect("points `add` at a matching worker instead of starting a duplicate chat", () => {
    const world = makeWorld();
    const coordId = ThreadId.make("thread:coord-reuse");
    world.shells.set(
      coordId,
      shellFor(coordId, {
        projectId: ProjectId.make(PROJECT),
        title: "Reuse",
        status: "running",
        activeRunId: RunId.make("run:coord-reuse"),
      }),
    );
    const patch = (threadId: string, shell: Partial<OrchestrationV2ThreadShell>) =>
      world.shells.set(threadId, { ...world.shells.get(threadId)!, ...shell });
    return Effect.gen(function* () {
      // New workers are bound to a worktree so only `coder` can match later adds.
      const park = () => patch(world.launches.at(-1)!.threadId!, { worktreePath: "/tmp/w" });
      const add = (name: string, role: string, extra = {}) =>
        callAs(world, coordId, "swarm", { action: "add", name, role, brief: "Do it", ...extra });
      yield* add("coder", "builder");
      const coder = world.launches.at(-1)!.threadId!;
      const sent = () => messagesTo(world, coder).length;

      // Idle and busy matches both start nothing and deliver nothing; the result names them.
      patch(coder, { status: "idle" });
      const before = sent();
      const idle = yield* add("coder-2", "builder");
      expect(idle.result).toContain("Not started: @coder");
      expect(idle.result).toContain("idle");
      expect(idle.result).not.toContain("also reaches");
      patch(coder, { status: "running" });
      const busy = yield* add("coder-3", "builder", { tasks: ["only one"] });
      expect(busy.result).toContain("Not started: @coder");
      expect(busy.result).toContain("busy");
      expect(world.launches).toHaveLength(1);
      expect(sent()).toBe(before);

      // An approval-blocked run is not idle.
      patch(coder, { status: "idle", pendingRuntimeRequest: {} as never });
      const approval = yield* add("coder-4", "builder");
      expect(approval.result).toContain("waiting on approval");
      patch(coder, { status: "idle", pendingRuntimeRequest: null });

      // Reviewers (even a second on the same model), `fresh` and a worktree-bound worker start fresh.
      yield* add("rev", "reviewer");
      patch(world.launches.at(-1)!.threadId!, { status: "idle" });
      yield* add("rev-2", "reviewer");
      expect(world.launches).toHaveLength(3);
      patch(coder, { worktreePath: "/tmp/worktree" });
      yield* add("coder-w", "builder");
      park();
      expect(world.launches).toHaveLength(4);
      patch(coder, { worktreePath: null });
      // A handed-off worker or one moved to another project cannot take a follow-up.
      patch(coder, { handoff: { state: "pending" } as never });
      yield* add("coder-h", "builder");
      park();
      expect(world.launches).toHaveLength(5);
      patch(coder, { handoff: undefined, projectId: ProjectId.make("project:other") });
      yield* add("coder-p", "builder");
      park();
      expect(world.launches).toHaveLength(6);
      patch(coder, { projectId: ProjectId.make(PROJECT) });
      yield* add("coder-1", "builder", { fresh: true });
      park();
      const teamNote = yield* add("coder-n", "builder");
      expect(teamNote.result).toContain("Note: @coder also reaches @coder-1.");
      expect(world.launches).toHaveLength(7);
      const fresh = yield* add("coder-b", "builder", { fresh: true });
      expect(fresh.result).toContain("Added @coder-b");
      expect(world.launches).toHaveLength(8);

      // A killed worker is never matched.
      yield* callAs(world, coordId, "swarm", { action: "kill", name: "coder" });
      yield* callAs(world, coordId, "swarm", { action: "kill", name: "coder-b" });
      yield* add("coder-c", "builder");
      expect(world.launches).toHaveLength(9);
    }).pipe(Effect.provide(harness(world)));
  });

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

  it.effect("routes a reviewer to another model family, not Claude through Antigravity", () => {
    const world = makeWorld();
    const coordId = ThreadId.make("thread:coord-family");
    world.shells.set(
      coordId,
      shellFor(coordId, {
        projectId: ProjectId.make(PROJECT),
        title: "Family separation",
        status: "running",
        activeRunId: RunId.make("run:coord-family"),
      }),
    );
    const providers: ReadonlyArray<ProviderSnapshot> = [
      PROVIDERS[1]!,
      {
        ...PROVIDERS[0]!,
        models: [
          { slug: "claude-sonnet-5-5-high", name: "Claude Sonnet 5.5 (High)" },
          ...PROVIDERS[0]!.models,
        ],
      },
    ];
    return Effect.gen(function* () {
      yield* callAs(world, coordId, "swarm", {
        action: "add",
        name: "coder",
        role: "builder",
        brief: "Implement feature",
      });
      const builder = world.launches.at(-1)!;
      expect(builder.modelSelection?.model).toBe("claude-sonnet-5-5");
      world.shells.set(builder.threadId!, {
        ...world.shells.get(builder.threadId!)!,
        providerInstanceId: ProviderInstanceId.make("claudeAgent"),
      });
      yield* callAs(world, coordId, "swarm", {
        action: "add",
        name: "rev",
        role: "reviewer",
        brief: "Review the diff cold",
      });
      const reviewer = world.launches.at(-1)!;
      expect(reviewer.modelSelection?.model).toBe("gemini-4-neon");

      // Moving the reviewer off its account must not land it on the builder's family.
      world.shells.set(reviewer.threadId!, {
        ...world.shells.get(reviewer.threadId!)!,
        providerInstanceId: ProviderInstanceId.make("antigravity"),
        modelSelection: reviewer.modelSelection!,
      });
      yield* callAs(world, coordId, "swarm", { action: "model", name: "rev" });
      const switched = world.commands.filter((cmd) => cmd.type === "thread.model-selection.set");
      expect(switched.at(-1)?.modelSelection.model).toMatch(/^gemini-/);
    }).pipe(Effect.provide(harness(world, { providers })));
  });

  it.effect(
    "subscribeSidebarSummaries attaches before the first read so worker additions before the update stream runs are not lost",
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
        const firstReadHeld = yield* gate;
        const events =
          yield* Queue.unbounded<
            ReadonlyArray<{ readonly workerThreadIds: ReadonlyArray<ThreadId> }>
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
        expect(first).toEqual([]);
        yield* firstReadHeld.reached;

        // Publish while the consumer is still on the initial snapshot (before the update stream pulls).
        yield* callAs(world, coordId, "swarm", {
          action: "add",
          name: "worker-a",
          role: "builder",
          brief: "Ship change",
        });
        yield* firstReadHeld.open;
        yield* TestClock.adjust("100 millis");

        const second = yield* Queue.take(events);
        expect(second).toHaveLength(1);
        expect(second[0]?.workerThreadIds).toHaveLength(1);
        yield* Fiber.interrupt(collector);
      }).pipe(Effect.scoped, Effect.provide(harness(world)));
    },
  );
});
