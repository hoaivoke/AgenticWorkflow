import * as NodeUtil from "node:util";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Random from "effect/Random";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  type OrchestrationV2LinkOrigin,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import { PmError } from "@t3tools/contracts/pm";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { type ProviderInteractionMode, type RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  accountQuotaFor,
  detectModelFamily,
  escalateTier,
  rankAccounts,
  remainingQuotaFor,
  resolveTier,
  resolveTierPool,
  selectedTier,
  workerAccounts,
  type EligibleTierOption,
  type ModelFamily,
  type ProviderSnapshot,
  type Tier,
} from "@t3tools/pipelines";

import { coordinatorSink } from "../agentspace/AgentSpacePrompt.ts";
import { pstack } from "../agentspace/Pstack.ts";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { PipelineService } from "../pipelines/PipelineService.ts";
import { limitedAccountsFor } from "../pipelines/PmRouting.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import {
  byteLength,
  excerptPost,
  READ_BOARD_MAX_BYTES,
  READ_BOARD_MAX_POSTS,
  readBoardCall,
  sliceBytes,
  WAKE_TOTAL_BYTES,
} from "./SwarmBoardText.ts";
import {
  applyAutomaticFallback,
  applyProgressCheckpoint,
  initialWorkerProgress,
  isContextOverflowError,
  recordVerifiedGateChecks,
  renderBoundedResumeContext,
  renderProgressSummaryList,
  renderWorkerProgress,
  type SwarmWorkerProgressRow,
} from "./SwarmProgress.ts";
import {
  decodeProfile,
  encodeProfile,
  kickoffLines,
  mayEdit,
  renderSwarmWorkerEnvelope,
  type WorkerProfile,
} from "./SwarmKickoff.ts";
import {
  LOW_QUOTA_THRESHOLD,
  planSwarmSizing,
  splitAcrossAccounts,
  type EligibleCapacityOption,
} from "./SwarmSizing.ts";
import {
  SwarmStore,
  type SwarmChannelRow,
  type SwarmMemberRow,
  type SwarmMemberState,
  type SwarmPostRow,
  type SwarmRow,
} from "./SwarmStore.ts";

const WORKER_NAME_RE = /^(?!all$|coordinator$|coordinator-)[a-z0-9][a-z0-9_-]{0,23}$/;
const CHANNEL_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
const RUNNING_STATUSES = new Set(["preparing", "queued", "starting", "running"]);
const STOPPED_STATUSES = new Set(["interrupted", "failed", "cancelled"]);
const SWARM_STALL_AFTER_MS = 8 * 60_000;
const FORK_CONTEXT_CHAR_LIMIT = 6_000;
/** Posts scanned for one wakeup; older unseen ones are named so the member can `read_board`. */
const WAKE_POST_LIMIT = 40;
/**
 * Worker posts that @mention another worker, in a row with no coordinator or user post between,
 * after which they stop waking workers until the coordinator or user posts: a termination
 * condition like AutoGen's max consecutive auto-replies (10 a side for a pair). The posts stay on
 * the board, and the reader's cursor stays put, so the next wakeup still carries them.
 */
const PEER_CHAIN_LIMIT = 20;
/** Posts in one `pm.swarm.get` page, and in the first value of a board subscription. */
const BOARD_PAGE_POSTS = 300;
const LIVE_BOARD_POSTS = 100;
/** How much of a worker's last reply goes into an idle notice to the coordinator. */
const NOTICE_TAIL_CHARS = 800;
const NUDGE_MEMORY_MS = 24 * 60 * 60_000;
/** Actions that only read: they never create a swarm. */
const READ_ACTIONS = new Set(["status", "models", "gates"]);

const decodeModelSelection = Schema.decodeUnknownSync(ModelSelection);
const invalid = (message: string) => new PmError({ code: "invalid_request", message });
const notFound = (message: string) => new PmError({ code: "not_found", message });
const conflict = (message: string) => new PmError({ code: "conflict", message });
const unavailable = (message: string) => () => new PmError({ code: "unavailable", message });
const nowIso = DateTime.now.pipe(Effect.map(DateTime.formatIso));

export interface SwarmBoardSnapshot {
  readonly swarm: SwarmRow;
  readonly members: ReadonlyArray<SwarmMemberRow>;
  readonly channels: ReadonlyArray<SwarmChannelRow>;
  readonly posts: ReadonlyArray<SwarmPostRow>;
  readonly viewerRole: "coordinator" | "member";
  readonly viewerName: string;
  readonly hasOlderPosts: boolean;
}

export interface SwarmManageInput {
  readonly action:
    | "status"
    | "models"
    | "resources"
    | "gates"
    | "model"
    | "progress"
    | "recover"
    | "add"
    | "kill"
    | "title"
    | "channel"
    | "done";
  readonly title?: string | undefined;
  readonly name?: string | undefined;
  readonly fork?: string | undefined;
  readonly brief?: string | undefined;
  /** `add`: the model tier to route to; omitted, the worker runs on the caller's model. */
  readonly tier?: Tier | undefined;
  /** `add`: route to a different model family than this swarm's primary provider. */
  readonly crossCheck?: boolean | undefined;
  /** `add`: `poteto-agent` makes the worker read pstack's agent file and poteto-mode skill. */
  readonly agent?: "poteto-agent" | undefined;
  /** `add`: the worker shares the caller's checkout and must not edit files. */
  readonly readonly?: boolean | undefined;
  readonly workspace?: "inherit" | "worktree" | undefined;
  readonly channels?: ReadonlyArray<string> | undefined;
  readonly channel?: string | undefined;
  readonly topic?: string | undefined;
  readonly op?: "create" | "subscribe" | "unsubscribe" | "list" | "archive" | undefined;
  readonly n?: number | undefined;
  readonly tasks?: ReadonlyArray<string> | undefined;
  readonly independent?: boolean | undefined;
  readonly assignment?: string | undefined;
  readonly completed?: ReadonlyArray<string> | undefined;
  readonly verification?: ReadonlyArray<string> | undefined;
  readonly nextAction?: string | undefined;
  readonly blockers?: ReadonlyArray<string> | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly escalate?: number | undefined;
  /** `gates`: the shell commands to run. */
  readonly commands?: ReadonlyArray<string> | undefined;
  readonly cwd?: string | undefined;
}

const tail = (text: string, limit: number) =>
  text.length <= limit ? text : `…${text.slice(text.length - limit)}`;

/** A team name addresses its numbered copies, never unrelated hyphenated names. */
const matchesMember = (memberName: string, target: string) =>
  memberName === target ||
  (memberName.startsWith(`${target}-`) && /^\d+$/.test(memberName.slice(target.length + 1)));

function parseMentions(text: string): ReadonlyArray<string> {
  const seen = new Set<string>();
  const mentions: Array<string> = [];
  // Markdown may open right before the mention, as in `**@coordinator [done]**`.
  for (const match of text.matchAll(/(?:^|[\s*([])@(#?[a-z0-9][a-z0-9_-]*)/giu)) {
    const token = match[1]?.toLowerCase();
    if (!token || seen.has(token)) continue;
    seen.add(token);
    mentions.push(token);
  }
  return mentions;
}

function receivesPost(member: SwarmMemberRow, post: SwarmPostRow) {
  if (member.state === "killed" || member.name === post.sender) return false;
  return (
    (!member.mentionsOnly && (post.channel === "main" || member.channels.includes(post.channel))) ||
    post.mentions.some(
      (tag) =>
        tag === "all" ||
        (tag.startsWith("#")
          ? member.channels.includes(tag.slice(1))
          : matchesMember(member.name, tag)),
    )
  );
}

/** Whether a worker's post wakes the coordinator, so the coordinator knows how the turn went. */
const reachesCoordinator = (post: SwarmPostRow) =>
  post.mentions.includes("coordinator") ||
  post.mentions.includes("all") ||
  post.mentions.includes(`#${post.channel.toLowerCase()}`) ||
  /^\[(?:done|blocked)\]/i.test(post.text);

/** A worker's post that wakes other workers rather than reporting to the coordinator. */
const isPeerPost = (post: SwarmPostRow) =>
  post.sender !== "user" &&
  post.sender !== "coordinator" &&
  post.sender !== "monitor" &&
  post.mentions.some((tag) => tag !== "coordinator" && !tag.startsWith("coordinator-"));

const formatPost = (post: SwarmPostRow, text = post.text) =>
  `[#${post.seq} #${post.channel} @${post.sender}] ${text}`;

function formatBoardPosts(posts: ReadonlyArray<SwarmPostRow>): string {
  if (posts.length === 0) return "(no new posts)";
  return posts.map((post) => formatPost(post)).join("\n\n");
}

/**
 * Posts for one wakeup, newest last. Long posts keep their start and end, and the oldest posts
 * drop first once the wakeup is full; the user's own words are never cut.
 */
function formatWakePosts(posts: ReadonlyArray<SwarmPostRow>, member: SwarmMemberRow | null) {
  const entries = posts.map((post) => {
    const readsAll =
      member === null || post.channel === "main" || post.channel === member.primaryChannel;
    return formatPost(
      post,
      post.sender === "user"
        ? post.text
        : excerptPost(post.text, post.seq, readsAll ? {} : { channel: "*" }),
    );
  });
  let kept = entries.length - 1;
  let size = byteLength(entries[kept] ?? "");
  while (kept > 0 && size + 2 + byteLength(entries[kept - 1]!) <= WAKE_TOTAL_BYTES) {
    kept -= 1;
    size += 2 + byteLength(entries[kept]!);
  }
  return { text: entries.slice(kept).join("\n\n"), dropped: kept };
}

const make = Effect.gen(function* () {
  const store = yield* SwarmStore;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const launches = yield* ThreadLaunch.ThreadLaunchService;
  const pipelines = yield* PipelineService;
  const changes = yield* PubSub.unbounded<string>();

  const newId = Effect.gen(function* () {
    const ms = yield* Clock.currentTimeMillis;
    const salt = yield* Random.nextIntBetween(0, 2 ** 31);
    return `${ms.toString(36)}${salt.toString(36).padStart(6, "0")}`;
  });

  const changed = (swarmId: string) => PubSub.publish(changes, swarmId).pipe(Effect.asVoid);

  const shellOf = (threadId: string) =>
    threads
      .getThreadShell(ThreadId.make(threadId))
      .pipe(Effect.mapError(unavailable(`Could not read thread ${threadId}.`)));

  /** Accounts out of usage right now, including ones these threads stopped on. */
  const limitedFor = (
    threadIds: ReadonlyArray<string>,
    providers: ReadonlyArray<ProviderSnapshot>,
    stopped?: OrchestrationV2ThreadShell,
  ) =>
    limitedAccountsFor(threadIds, providers, stopped).pipe(
      Effect.provideService(PipelineService, pipelines),
      Effect.provideService(ThreadManagement.ThreadManagementService, threads),
      Effect.orElseSucceed(() => ({ limited: new Map<string, string>(), providers })),
    );

  const dispatchWakeup = Effect.fn("SwarmService.dispatchWakeup")(function* (input: {
    readonly targetThreadId: string;
    readonly swarmId: string;
    readonly key: string;
    readonly text: string;
    readonly senderThreadId?: string | undefined;
    readonly freshContext?: boolean | undefined;
  }) {
    const messageId = MessageId.make(`message:swarm:${input.key}`);
    return yield* threads
      .dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`command:swarm:${input.key}`),
        threadId: ThreadId.make(input.targetThreadId),
        messageId,
        text: input.text,
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "mcp",
        ...(input.freshContext === true ? { freshContext: true } : {}),
        ...(input.senderThreadId === undefined
          ? {}
          : { senderThreadId: ThreadId.make(input.senderThreadId) }),
      })
      .pipe(Effect.tapError(Effect.logWarning), Effect.isSuccess);
  });

  const ensureWorkerProgress = Effect.fn("SwarmService.ensureWorkerProgress")(function* (
    swarmId: string,
    member: SwarmMemberRow,
  ): Effect.fn.Return<SwarmWorkerProgressRow, PmError> {
    const existing = yield* store.getWorkerProgress(swarmId, member.name);
    if (existing !== null) return existing;
    const created = initialWorkerProgress({
      swarmId,
      memberName: member.name,
      threadId: member.threadId,
      assignment: "",
      at: yield* nowIso,
    });
    yield* store.upsertWorkerProgress(created);
    return created;
  });

  /**
   * Captures a bounded fallback snapshot using only this worker's own thread assistant messages
   * and stop metadata—never unrelated board or sibling chat logs.
   */
  const captureFallbackProgress = Effect.fn("SwarmService.captureFallbackProgress")(function* (
    swarm: SwarmRow,
    member: SwarmMemberRow,
    stopReason?: string,
  ): Effect.fn.Return<SwarmWorkerProgressRow, PmError> {
    const current = yield* ensureWorkerProgress(swarm.swarmId, member);
    const records = yield* threads
      .getThreadRecords(ThreadId.make(member.threadId), ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    const latestAssistant = (records?.messages ?? [])
      .filter((message) => message.role === "assistant" && message.text.trim().length > 0)
      .at(-1);
    const at = yield* nowIso;
    const updated = applyAutomaticFallback(current, {
      stopReason,
      lastAssistantReply: latestAssistant?.text,
      lastAssistantAt:
        latestAssistant?.updatedAt === undefined
          ? undefined
          : DateTime.formatIso(latestAssistant.updatedAt),
      at,
    });
    if (updated !== current) {
      yield* store.upsertWorkerProgress(updated);
    }
    return updated;
  });

  /**
   * The swarm a call that starts work runs in. A coordinator whose last swarm is `done` gets a
   * fresh one, so a second task in the same thread starts clean (names free, stall monitor on).
   */
  const ensureCoordinatorSwarm = Effect.fn("SwarmService.ensureCoordinatorSwarm")(function* (
    callerThreadId: string,
    defaultTitle?: string,
  ) {
    const existing = yield* store.findSwarmForThread(callerThreadId);
    if (existing !== null && (existing.member !== null || existing.swarm.status === "active")) {
      return existing;
    }
    const shell = yield* shellOf(callerThreadId);
    if (shell === null) return yield* notFound(`Thread ${callerThreadId} is gone.`);
    const swarm = yield* store.createSwarm({
      swarmId: `swarm-${yield* newId}`,
      projectId: shell.projectId,
      coordinatorThreadId: callerThreadId,
      title: defaultTitle?.trim() || shell.title || "Swarm",
      at: yield* nowIso,
    });
    return { swarm, memberName: "coordinator", member: null } as const;
  });

  /** A board note from the monitor that wakes only the coordinator. */
  const notifyCoordinator = Effect.fn("SwarmService.notifyCoordinator")(function* (
    swarm: SwarmRow,
    text: string,
  ) {
    const post = yield* store.appendPost({
      swarmId: swarm.swarmId,
      channel: "main",
      sender: "monitor",
      text: `@coordinator ${text}`,
      mentions: ["coordinator"],
      at: yield* nowIso,
    });
    yield* dispatchWakeup({
      targetThreadId: swarm.coordinatorThreadId,
      swarmId: swarm.swarmId,
      key: `${swarm.swarmId}-${post.seq}-coord-${yield* newId}`,
      text: [
        `<swarm_wakeup swarm="${swarm.title || swarm.swarmId}" as="@coordinator">`,
        formatBoardPosts([post]),
        "</swarm_wakeup>",
      ].join("\n"),
    });
    yield* changed(swarm.swarmId);
    return post;
  });

  // One delivery at a time per swarm: each reads and advances member cursors, so concurrent posts
  // cannot both send the same backlog or move a cursor past a post that was never dispatched.
  // Other swarms deliver meanwhile, and a lock goes away once nothing holds or waits on it.
  const deliveryLocks = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();
  const inDeliveryOrder = <A, E, R>(
    effect: Effect.Effect<A, E, R>,
    { swarm }: { readonly swarm: SwarmRow },
  ) =>
    Effect.suspend(() => {
      const entry = deliveryLocks.get(swarm.swarmId) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
      deliveryLocks.set(swarm.swarmId, entry);
      entry.users += 1;
      return Effect.ensuring(
        entry.lock.withPermits(1)(effect),
        Effect.sync(() => {
          entry.users -= 1;
          if (entry.users === 0) deliveryLocks.delete(swarm.swarmId);
        }),
      );
    });
  const deliverBoardWakeups = Effect.fn("SwarmService.deliverBoardWakeups")(function* (input: {
    readonly swarm: SwarmRow;
    readonly post: SwarmPostRow;
    readonly senderThreadId?: string | undefined;
    readonly resumeContextByMember?: ReadonlyMap<string, string> | undefined;
  }) {
    const mentionSet = new Set(input.post.mentions);

    let peerChain = 0;
    let loopNoticeSent = false;
    if (isPeerPost(input.post)) {
      const recent = yield* store
        .listPosts({
          swarmId: input.swarm.swarmId,
          since: 0,
          before: input.post.seq + 1,
          limit: PEER_CHAIN_LIMIT * 3,
          newest: true,
        })
        .pipe(Effect.orElseSucceed(() => [input.post]));
      for (const post of recent.toReversed()) {
        if (post.sender === "user" || post.sender === "coordinator") break;
        if (isPeerPost(post)) peerChain += 1;
        if (post.sender === "monitor" && post.text.startsWith("@coordinator [loop]"))
          loopNoticeSent = true;
      }
    }
    const peersPaused = peerChain > PEER_CHAIN_LIMIT;
    if (peersPaused && !loopNoticeSent) {
      yield* notifyCoordinator(
        input.swarm,
        `[loop] Workers have sent ${PEER_CHAIN_LIMIT} posts to each other since you or the user last posted, so posts between workers no longer wake them (latest #${input.post.seq}). Read the board, then @mention the workers who should continue, or stop the swarm.`,
      ).pipe(Effect.ignore({ log: true }));
    }

    for (const member of peersPaused ? [] : yield* store.listMembers(input.swarm.swarmId)) {
      if (!receivesPost(member, input.post)) continue;
      // An earlier wakeup already carried this post (deliveries can run out of order).
      if (member.waitSinceSeq >= input.post.seq) continue;
      // Apply the same delivery rules to backlog and trigger, including cross-channel mentions.
      const sincePosts = yield* store.listPosts({
        swarmId: input.swarm.swarmId,
        since: member.waitSinceSeq,
        before: input.post.seq + 1,
        limit: WAKE_POST_LIMIT,
        newest: true,
      });
      const include = sincePosts.some((post) => post.seq === input.post.seq)
        ? sincePosts.filter((post) => receivesPost(member, post))
        : [input.post];
      const firstScanned = sincePosts[0]?.seq ?? input.post.seq;
      const shown = formatWakePosts(include, member);
      const skipped = firstScanned - 1 > member.waitSinceSeq || shown.dropped > 0;
      const privateResume = input.resumeContextByMember?.get(member.name);
      const id = yield* newId;
      const delivered = yield* dispatchWakeup({
        targetThreadId: member.threadId,
        swarmId: input.swarm.swarmId,
        key: `${input.swarm.swarmId}-${input.post.seq}-${member.name}-${id}`,
        senderThreadId: input.senderThreadId,
        text: [
          `<swarm_wakeup swarm="${input.swarm.title || input.swarm.swarmId}" as="@${member.name}">`,
          `Board update on #${input.post.channel}:`,
          ...(skipped
            ? [
                `(Older posts after #${member.waitSinceSeq} are not shown; to read them: ${readBoardCall({ since: member.waitSinceSeq, channel: "*" })}.)`,
              ]
            : []),
          "",
          shown.text,
          ...(privateResume ? ["", privateResume] : []),
          "</swarm_wakeup>",
        ].join("\n"),
      });
      // Keep the cursor on a failed dispatch so the next wakeup carries these posts again.
      if (!delivered) continue;
      yield* store.updateMemberState({
        swarmId: input.swarm.swarmId,
        name: member.name,
        state: "working",
        waitSinceSeq: input.post.seq,
      });
    }

    // A user post that names no one is for the coordinator.
    const userPostForCoordinator = input.post.sender === "user" && mentionSet.size === 0;
    const wakeCoordinator =
      input.post.sender !== "coordinator" &&
      (reachesCoordinator(input.post) ||
        userPostForCoordinator ||
        /^\[stall\]/i.test(input.post.text));
    if (wakeCoordinator) {
      const id = yield* newId;
      yield* dispatchWakeup({
        targetThreadId: input.swarm.coordinatorThreadId,
        swarmId: input.swarm.swarmId,
        key: `${input.swarm.swarmId}-${input.post.seq}-coord-${id}`,
        senderThreadId: input.senderThreadId,
        text: [
          `<swarm_wakeup swarm="${input.swarm.title || input.swarm.swarmId}" as="@coordinator">`,
          formatWakePosts([input.post], null).text,
          "</swarm_wakeup>",
        ].join("\n"),
      });
    }
    return { peersPaused };
  }, inDeliveryOrder);

  /** Names writers the coordinator is sending back to work after two or more `[done]` reports. */
  const reviewRoundReminder = Effect.fn("SwarmService.reviewRoundReminder")(function* (
    swarmId: string,
    mentions: ReadonlyArray<string>,
  ) {
    const writers = (yield* store.listMembers(swarmId)).filter(
      (member) =>
        mayEdit(decodeProfile(member.role)) &&
        mentions.some((mention) => matchesMember(member.name, mention)),
    );
    const counts = yield* Effect.forEach(writers, (member) =>
      store
        .countDoneReports(swarmId, member.name)
        .pipe(Effect.map((count) => ({ name: member.name, count }))),
    );
    const repeat = counts.filter(({ count }) => count >= 2);
    return repeat.length === 0
      ? ""
      : ` ${repeat.map(({ name, count }) => `@${name} has already posted [done] ${count} times`).join(", ")}; if this is another review round, ship or cut scope instead.`;
  });

  const postMessage = Effect.fn("SwarmService.postMessage")(function* (
    callerThreadId: string,
    input: { readonly text: string; readonly channel?: string | undefined },
  ) {
    const ctx = yield* store.findSwarmForThread(callerThreadId);
    if (ctx === null) {
      return yield* invalid(
        'This thread is not part of a swarm. Start a swarm first with `swarm { action: "add", ... }`.',
      );
    }
    const channel = (input.channel?.trim() || ctx.member?.primaryChannel || "main").replace(
      /^#/,
      "",
    );
    const at = yield* nowIso;
    const mentions = parseMentions(input.text);
    const post = yield* store.appendPost({
      swarmId: ctx.swarm.swarmId,
      channel,
      sender: ctx.memberName,
      text: input.text.trim(),
      mentions,
      at,
    });
    const { peersPaused } = yield* deliverBoardWakeups({
      swarm: ctx.swarm,
      post,
      senderThreadId: callerThreadId,
    });
    yield* changed(ctx.swarm.swarmId);
    const reminder =
      ctx.member === null && mentions.length > 0
        ? yield* reviewRoundReminder(ctx.swarm.swarmId, mentions).pipe(
            Effect.orElseSucceed(() => ""),
          )
        : "";
    return {
      seq: post.seq,
      result: `Posted #${post.seq} to #${post.channel}${mentions.length > 0 ? ` (mentions: ${mentions.map((m) => `@${m}`).join(", ")})` : ""}.${peersPaused ? ` Other workers were not woken: workers have posted to each other ${PEER_CHAIN_LIMIT}+ times since the coordinator last posted, and the coordinator has been told. Post your result to @coordinator, or call swarm_wait and end your turn.` : ""}${reminder}`,
    };
  });

  const readBoard = Effect.fn("SwarmService.readBoard")(function* (
    callerThreadId: string,
    input: {
      readonly since?: number | undefined;
      readonly channel?: string | undefined;
      readonly seq?: number | undefined;
      readonly offset?: number | undefined;
    },
  ) {
    const ctx = yield* store.findSwarmForThread(callerThreadId);
    if (ctx === null) {
      return yield* invalid("This thread is not part of a swarm.");
    }
    if (input.offset !== undefined && input.seq === undefined) {
      return yield* invalid("`offset` continues a post read with `seq`.");
    }
    const channelFilter =
      input.channel !== undefined
        ? input.channel.replace(/^#/, "")
        : ctx.member === null
          ? "*"
          : ctx.member.primaryChannel;
    // The head is the board's last post, whatever the filter or window shows.
    const headSeq = Math.max(ctx.swarm.nextSeq - 1, 0);
    const again = (args: Record<string, string | number>) =>
      readBoardCall({
        ...args,
        ...(input.channel === undefined ? {} : { channel: input.channel }),
      });

    if (input.seq !== undefined) {
      const [post] = yield* store.listPosts({
        swarmId: ctx.swarm.swarmId,
        since: input.seq - 1,
        before: input.seq + 1,
        channel: channelFilter,
        limit: 1,
      });
      if (post === undefined) {
        return {
          headSeq,
          result:
            input.seq > headSeq
              ? `No post #${input.seq} (head #${headSeq}).`
              : `Post #${input.seq} is outside ${channelFilter === "main" ? "#main" : `#${channelFilter} and #main`}; add channel "*" to read it.`,
        };
      }
      const header = formatPost(post, "").trimEnd();
      const offset = input.offset ?? 0;
      const window = sliceBytes(post.text, offset, offset + READ_BOARD_MAX_BYTES);
      const partial = window.start > 0 || window.end < window.total;
      return {
        headSeq,
        result: [
          partial ? `${header} (bytes ${window.start}–${window.end} of ${window.total})` : header,
          window.text,
          ...(window.end < window.total
            ? [`[Continues: ${again({ seq: post.seq, offset: window.end })}]`]
            : []),
        ].join("\n"),
      };
    }

    const since = input.since ?? 0;
    const rows = yield* store.listPosts({
      swarmId: ctx.swarm.swarmId,
      since,
      channel: channelFilter,
      limit: READ_BOARD_MAX_POSTS + 1,
    });
    if (rows.length === 0) {
      return { headSeq, result: `No posts after #${since} (head #${headSeq}).` };
    }
    const shown: Array<string> = [];
    let size = 0;
    let last = since;
    let continuation: string | null = null;
    for (const post of rows.slice(0, READ_BOARD_MAX_POSTS)) {
      const entry = formatPost(post);
      const entrySize = byteLength(entry) + (shown.length > 0 ? 2 : 0);
      if (size + entrySize <= READ_BOARD_MAX_BYTES) {
        shown.push(entry);
        size += entrySize;
        last = post.seq;
        continue;
      }
      if (shown.length === 0) {
        const header = formatPost(post, "").trimEnd();
        const window = sliceBytes(post.text, 0, READ_BOARD_MAX_BYTES);
        shown.push(`${header} (bytes 0–${window.end} of ${window.total})\n${window.text}`);
        last = post.seq;
        continuation = `The rest of #${post.seq}: ${again({ seq: post.seq, offset: window.end })}, then continue with ${again({ since: post.seq })}`;
      }
      break;
    }
    const more = rows.length > shown.length;
    return {
      headSeq,
      result: [
        `Board posts (${shown.length}, head #${headSeq}):\n\n${shown.join("\n\n")}`,
        ...(continuation !== null
          ? [`\n[${continuation}]`]
          : more
            ? [`\n[More posts follow: ${again({ since: last })}]`]
            : []),
      ].join(""),
    };
  });

  const swarmWait = Effect.fn("SwarmService.swarmWait")(function* (
    callerThreadId: string,
    input: { readonly since?: number | undefined; readonly mentionsOnly?: boolean | undefined },
  ) {
    const ctx = yield* store.findSwarmForThread(callerThreadId);
    if (ctx === null) {
      return yield* invalid("This thread is not part of a swarm.");
    }
    if (ctx.member === null) {
      return {
        result:
          "Coordinator is now parked at zero cost. End your turn; new board posts mentioning `@coordinator`, `[done]` and `[blocked]` reports and worker stop or idle notices will wake this thread.",
      };
    }
    const parked = ctx.member;
    const callerShell = yield* threads
      .getThreadShell(ThreadId.make(callerThreadId))
      .pipe(Effect.orElseSucceed(() => null));
    if (callerShell?.latestRunId) {
      parkedRunIdByThread.set(callerThreadId, callerShell.latestRunId);
    }
    // Under the delivery lock, and never past a post this member should get but was not sent (a
    // failed dispatch, or one still queued for delivery), so that post still wakes it.
    const waitSinceSeq = yield* Effect.gen(function* () {
      const current = yield* store.findSwarmForThread(callerThreadId);
      const swarm = current?.swarm ?? ctx.swarm;
      const member = current?.member ?? parked;
      let since = input.since;
      if (since === undefined) {
        const scanned = yield* store.listPosts({
          swarmId: swarm.swarmId,
          since: member.waitSinceSeq,
          limit: 500,
        });
        const unsent = scanned.find((post) => receivesPost(member, post));
        since =
          unsent !== undefined
            ? unsent.seq - 1
            : scanned.length === 500
              ? scanned.at(-1)!.seq
              : Math.max(0, swarm.nextSeq - 1);
      }
      yield* store.updateMemberState({
        swarmId: swarm.swarmId,
        name: member.name,
        state: "waiting",
        waitSinceSeq: since,
        mentionsOnly: input.mentionsOnly ?? true,
      });
      return since;
    }).pipe((effect) => inDeliveryOrder(effect, ctx));
    yield* changed(ctx.swarm.swarmId);
    return {
      result: `Parked @${ctx.member.name} in waiting state from #${waitSinceSeq}. End your turn now; you will wake at zero idle cost when @mentioned.`,
    };
  });

  /**
   * A model for `member` on another account or tier: its tier's routing, skipping accounts at
   * their usage limit, and preferring another vendor when the current one still has usage.
   */
  const pickModelFor = Effect.fn("SwarmService.pickModelFor")(function* (input: {
    readonly member: SwarmMemberRow;
    readonly current: { readonly instanceId: string; readonly model: string };
    readonly escalate?: number | undefined;
    readonly threadIds: ReadonlyArray<string>;
    readonly stopped?: OrchestrationV2ThreadShell;
  }) {
    const { providers, limited } = yield* limitedFor(
      input.threadIds,
      yield* pipelines.providers,
      input.stopped,
    );
    const profile = decodeProfile(input.member.role);
    const tier = profile.tier ?? selectedTier(pipelines.tiers, providers, input.current, "mid");
    const currentDriver = providers.find((p) => p.instanceId === input.current.instanceId)?.driver;
    const preferDifferentDriver =
      input.escalate === undefined &&
      currentDriver !== undefined &&
      input.stopped === undefined &&
      !limited.has(input.current.instanceId);
    const onWorkerAccount = workerAccounts(
      providers,
      pipelines.tiers,
      profile.review ? undefined : (profile.tier ?? undefined),
    ).some((p) => p.instanceId === input.current.instanceId);
    const accounts = onWorkerAccount
      ? workerAccounts(providers, pipelines.tiers, escalateTier(tier, input.escalate))
      : providers;
    const route = (avoidDrivers: ReadonlyArray<string>) =>
      resolveTier({
        tiers: pipelines.tiers,
        tier,
        providers: accounts,
        limited,
        escalate: input.escalate,
        avoidDrivers,
      });
    let resolution = route(preferDifferentDriver ? [currentDriver] : []);
    if (!resolution.ok && preferDifferentDriver) resolution = route([]);
    if (!resolution.ok) {
      return yield* new PmError({
        code: "unavailable",
        message: `Could not resolve a model for @${input.member.name}: ${resolution.reason}`,
      });
    }
    return {
      /** The tier asked for, kept even when another tier's model had to stand in. */
      raisedTier: input.escalate === undefined ? undefined : escalateTier(tier, input.escalate),
      selection: decodeModelSelection({
        instanceId: ProviderInstanceId.make(resolution.selection.instanceId),
        model: resolution.selection.model,
        ...(resolution.selection.options.length === 0
          ? {}
          : { options: resolution.selection.options }),
      }),
    };
  });

  const setMemberModel = Effect.fn("SwarmService.setMemberModel")(function* (
    member: SwarmMemberRow,
    modelSelection: ModelSelection,
  ) {
    yield* threads
      .dispatch({
        type: "thread.model-selection.set",
        commandId: CommandId.make(`command:swarm-model:${yield* newId}`),
        threadId: ThreadId.make(member.threadId),
        modelSelection,
      })
      .pipe(Effect.mapError(unavailable(`Could not switch model for @${member.name}.`)));
  });

  const projectShellFor = Effect.fn("SwarmService.projectShellFor")(function* (threadId: string) {
    const shell = yield* shellOf(threadId);
    if (shell === null) return yield* notFound(`Thread ${threadId} is gone.`);
    return shell;
  });

  /** The kickoff lines again, for a worker whose model or context just changed. */
  const switchGuidance = (member: SwarmMemberRow) =>
    kickoffLines(pstack.root(), decodeProfile(member.role)).join(" ");

  const swarmAction = Effect.fn("SwarmService.swarmAction")(function* (
    callerThreadId: string,
    callContext: {
      readonly runtimeMode: RuntimeMode;
      readonly interactionMode: ProviderInteractionMode;
      readonly linkOrigin?: OrchestrationV2LinkOrigin | undefined;
    },
    input: SwarmManageInput,
  ) {
    if (input.action === "resources") {
      const shell = yield* projectShellFor(callerThreadId);
      const provider = (yield* pipelines.providers).find(
        (p) => p.instanceId === shell.modelSelection.instanceId,
      );
      const quota = provider && remainingQuotaFor(provider, shell.modelSelection.model);
      const lines: string[] = [];
      if (quota?.remainingPercent !== undefined) {
        lines.push(`Tightest applicable quota: ${quota.remainingPercent}% remaining.`);
        if (quota.exhaustedResetAt && quota.exhaustedResetAt !== "usage limit resets")
          lines.push(`Reset: ${quota.exhaustedResetAt}.`);
      }
      if (shell.activeProviderThreadId) {
        const records = yield* threads
          .getThreadRecords(shell.id, ["providerThreads"])
          .pipe(Effect.orElseSucceed(() => null));
        const usage = records?.providerThreads.find(
          (session) => session.id === shell.activeProviderThreadId,
        )?.contextUsage;
        if (usage) {
          lines.push(
            `Last reported context: ${usage.usedTokens} tokens used${usage.maxTokens === undefined ? "" : `, ${Math.max(0, usage.maxTokens - usage.usedTokens)} remaining`}.`,
          );
          if (usage.totalProcessedTokens !== undefined)
            lines.push(`Session tokens processed: ${usage.totalProcessedTokens}.`);
        }
      }
      if (shell.activeRunId && shell.latestRunStartedAt) {
        const elapsed =
          (yield* Clock.currentTimeMillis) - DateTime.toEpochMillis(shell.latestRunStartedAt);
        if (elapsed >= 0) lines.push(`Current run: ${Math.floor(elapsed / 1000)}s elapsed.`);
      }
      return {
        result: lines.join("\n") || "No usage, quota or timing data available for this thread.",
      };
    }

    if (input.action === "models") {
      const providers = yield* pipelines.providers;
      const limited = yield* pipelines.limitedProviders;
      const existing = yield* store
        .findSwarmForThread(callerThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      const workers = workerAccounts(providers, pipelines.tiers);
      const smallWorkers = workerAccounts(providers, pipelines.tiers, "small");
      const ranked = rankAccounts(workers, pipelines.tiers, limited);
      const storedPrimary = existing?.swarm.primaryInstanceId ?? null;
      const primary =
        storedPrimary !== null && ranked.some((p) => p.instanceId === storedPrimary)
          ? storedPrimary
          : (ranked[0]?.instanceId ?? null);
      const enabled = providers.filter((p) => p.enabled);
      if (enabled.length === 0) {
        return { result: "No enabled providers with models." };
      }
      const formatAccountQuota = (provider: ProviderSnapshot) => {
        if (limited.has(provider.instanceId)) return "limited";
        const quota = accountQuotaFor(provider, pipelines.tiers);
        if (quota.exhausted) return "exhausted";
        if (quota.remainingUsd !== undefined) return `$${quota.remainingUsd.toFixed(2)} left`;
        if (quota.remainingPercent !== undefined)
          return `${Math.round(quota.remainingPercent)}% left`;
        return "usage unknown";
      };
      const header = `Primary: ${primary ?? "none"} (${enabled.map((p) => `${p.instanceId}: ${formatAccountQuota(p)}`).join(", ")})`;
      const lines = enabled.map(
        (p) =>
          `- ${p.instanceId} (${p.driver}${workers.includes(p) ? "" : smallWorkers.includes(p) ? ", reviews and small tier only" : ", reviews only"}): ${p.models.map((m) => m.slug).join(", ") || "no models"}`,
      );
      return {
        result: [header, ...lines].join("\n"),
      };
    }

    if (input.action === "gates") {
      if (callContext.runtimeMode !== "full-access" || callContext.interactionMode !== "default") {
        return yield* new PmError({
          code: "disabled",
          message:
            "Running gate commands needs a full-access thread. Run them with your own shell tool instead, which asks the user as usual.",
        });
      }
      const callerShell = yield* projectShellFor(callerThreadId);
      const root = yield* pipelines.workspaceRootFor(callerShell.projectId);
      if (root === null) return yield* invalid("This project has no workspace root on disk.");
      const commands = (input.commands ?? []).map((c) => c.trim()).filter((c) => c.length > 0);
      if (commands.length === 0) return yield* invalid("Pass `commands` to run.");
      const outcome = yield* pipelines.runGates({
        commands,
        workspaceRoot: callerShell.worktreePath ?? root,
        extraRoots: [root],
        cwd: input.cwd,
      });
      const swarmCtx = yield* store
        .findSwarmForThread(callerThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (swarmCtx !== null) {
        const target =
          swarmCtx.member !== null
            ? swarmCtx.member
            : input.name
              ? yield* store
                  .getMember(swarmCtx.swarm.swarmId, input.name.trim().toLowerCase())
                  .pipe(Effect.orElseSucceed(() => null))
              : null;
        if (target !== null && target.state !== "killed") {
          const existing = yield* ensureWorkerProgress(swarmCtx.swarm.swarmId, target).pipe(
            Effect.orElseSucceed(() => null),
          );
          if (existing !== null) {
            const updated = recordVerifiedGateChecks(existing, outcome.results, yield* nowIso);
            yield* store.upsertWorkerProgress(updated).pipe(Effect.ignore);
          }
        }
      }
      return { result: outcome.report };
    }

    if (input.action === "status") {
      const existing = yield* store.findSwarmForThread(callerThreadId);
      if (existing === null) {
        return {
          result:
            'No swarm in this thread yet. Add a worker with `swarm` action "add" to start one.',
        };
      }
      const { swarm } = existing;
      const members = yield* store.listMembers(swarm.swarmId);
      const channels = yield* store.listChannels(swarm.swarmId);
      const headSeq = Math.max(0, swarm.nextSeq - 1);
      const memberLines =
        members.length === 0
          ? ["(no workers added yet)"]
          : members.map(
              (m) =>
                `- @${m.name} [${m.state}]${m.role ? ` ${m.role}` : ""} workspace=${m.workspaceMode} channels=${m.channels.map((c) => `#${c}`).join(",")} thread=${m.threadId}`,
            );
      const channelLines = channels.map(
        (c) => `#${c.name}${c.archived ? " (archived)" : ""}${c.topic ? `: ${c.topic}` : ""}`,
      );
      return {
        result: [
          `Swarm: ${swarm.title || swarm.swarmId} (${swarm.status}, head #${headSeq})`,
          `Channels: ${channelLines.join(", ")}`,
          "Members:",
          ...memberLines,
        ].join("\n"),
      };
    }

    // Starting work may open a new swarm; managing workers needs the one that exists.
    const startsWork =
      input.action === "add" ||
      input.action === "title" ||
      (input.action === "channel" && input.op === "create");
    const ctx = startsWork
      ? yield* ensureCoordinatorSwarm(
          callerThreadId,
          input.action === "title" ? input.title : undefined,
        )
      : yield* store.findSwarmForThread(callerThreadId);
    if (ctx === null || READ_ACTIONS.has(input.action)) {
      return yield* invalid(
        'This thread has no swarm yet. Add a worker with `swarm` action "add" to start one.',
      );
    }
    const { swarm, memberName } = ctx;

    if (input.action === "title") {
      if (memberName !== "coordinator") {
        return yield* invalid("Only the swarm coordinator can set the swarm title.");
      }
      const nextTitle = input.title?.trim() ?? "";
      if (!nextTitle) return yield* invalid("Pass `title` when calling action `title`.");
      yield* store.setSwarmTitle(swarm.swarmId, nextTitle, yield* nowIso);
      yield* changed(swarm.swarmId);
      return { result: `Swarm titled "${nextTitle}".` };
    }

    if (input.action === "done") {
      if (memberName !== "coordinator") {
        return yield* invalid("Only the coordinator can mark a swarm done.");
      }
      if (swarm.status === "done") {
        return { result: `Swarm "${swarm.title || swarm.swarmId}" is already done.` };
      }
      yield* store.setSwarmStatus(swarm.swarmId, "done", yield* nowIso);
      yield* changed(swarm.swarmId);
      return {
        result: `Swarm "${swarm.title || swarm.swarmId}" marked done. Adding a worker later starts a new swarm in this thread.`,
      };
    }

    if (input.action === "progress") {
      const hasUpdate =
        input.assignment !== undefined ||
        input.completed !== undefined ||
        input.verification !== undefined ||
        input.nextAction !== undefined ||
        input.blockers !== undefined;
      const requestedName = input.name?.trim().toLowerCase();

      if (hasUpdate) {
        const targetName =
          ctx.member !== null ? (requestedName ?? ctx.member.name) : (requestedName ?? "");
        if (!targetName) {
          return yield* invalid("Pass `name` when updating a worker's progress as coordinator.");
        }
        if (ctx.member !== null && targetName !== ctx.member.name) {
          return yield* invalid(
            `@${ctx.member.name} may only update its own progress, not @${targetName}'s.`,
          );
        }
        const target = yield* store.getMember(swarm.swarmId, targetName);
        if (target === null || target.state === "killed") {
          return yield* notFound(`No active swarm member @${targetName}.`);
        }
        const current = yield* ensureWorkerProgress(swarm.swarmId, target);
        const updated = applyProgressCheckpoint(
          current,
          {
            assignment: input.assignment,
            completed: input.completed,
            selfReportedVerification: input.verification,
            nextAction: input.nextAction,
            blockers: input.blockers,
          },
          yield* nowIso,
        );
        yield* store.upsertWorkerProgress(updated);
        return {
          result: `Saved progress checkpoint for @${target.name} (rev ${updated.revision}).\n${renderWorkerProgress(updated)}`,
        };
      }

      if (ctx.member === null && !requestedName) {
        const activeNames = new Set(
          (yield* store.listMembers(swarm.swarmId))
            .filter((m) => m.state !== "killed")
            .map((m) => m.name),
        );
        const rows = (yield* store.listWorkerProgress(swarm.swarmId)).filter((row) =>
          activeNames.has(row.memberName),
        );
        return { result: renderProgressSummaryList(rows) };
      }

      const targetName = requestedName ?? ctx.member!.name;
      const target = yield* store.getMember(swarm.swarmId, targetName);
      if (target === null) {
        return yield* notFound(`No swarm member @${targetName}.`);
      }
      if (ctx.member !== null && target.name !== ctx.member.name) {
        if (target.addedBy !== ctx.member.name) {
          return yield* invalid(
            `@${ctx.member.name} may only read its own progress or workers it added.`,
          );
        }
      }
      const progress = yield* ensureWorkerProgress(swarm.swarmId, target);
      return { result: renderWorkerProgress(progress) };
    }

    if (input.action === "recover") {
      const targetName = input.name?.trim().toLowerCase() ?? ctx.member?.name ?? "";
      if (!targetName) {
        return yield* invalid("Pass `name` when calling action `recover` as coordinator.");
      }
      const target = yield* store.getMember(swarm.swarmId, targetName);
      if (target === null || target.state === "killed") {
        return yield* notFound(`No active swarm member @${targetName}.`);
      }
      if (
        memberName !== "coordinator" &&
        target.addedBy !== memberName &&
        target.name !== memberName
      ) {
        return yield* invalid(
          `@${memberName} may only recover itself or workers it added (@${target.name} was added by @${target.addedBy}).`,
        );
      }
      const targetShell = yield* shellOf(target.threadId);
      if (targetShell === null) {
        return yield* notFound(`Thread ${target.threadId} for @${target.name} is gone.`);
      }
      const progress = yield* captureFallbackProgress(swarm, target);
      const resumeBlock = renderBoundedResumeContext(progress, "context_reset");
      const guidance = switchGuidance(target);
      yield* store.updateMemberState({
        swarmId: swarm.swarmId,
        name: target.name,
        state: "working",
      });
      const at = yield* nowIso;
      const post = yield* store.appendPost({
        swarmId: swarm.swarmId,
        channel: target.primaryChannel,
        sender: "monitor",
        text: `[recover] @${target.name} context reset and resumed from persisted progress (rev ${progress.revision}).`,
        mentions: [],
        at,
      });
      yield* dispatchWakeup({
        targetThreadId: target.threadId,
        swarmId: swarm.swarmId,
        key: `${swarm.swarmId}-recover-${target.name}-${yield* newId}`,
        senderThreadId: callerThreadId,
        freshContext: true,
        text: [
          `<swarm_notice>Your context was reset for recovery. Continue your assignment from the persisted progress below. ${guidance}</swarm_notice>`,
          resumeBlock,
        ].join("\n"),
      });
      yield* changed(swarm.swarmId);
      return {
        result: `Reset context for @${target.name} with bounded resume context (rev ${progress.revision}, post #${post.seq}).`,
      };
    }

    if (input.action === "model") {
      const targetName = input.name?.trim().toLowerCase() ?? "";
      if (!targetName) {
        return yield* invalid("Pass `name` when calling action `model`.");
      }
      const target = yield* store.getMember(swarm.swarmId, targetName);
      if (target === null || target.state === "killed") {
        return yield* notFound(`No active swarm member @${targetName}.`);
      }
      if (
        memberName !== "coordinator" &&
        target.addedBy !== memberName &&
        target.name !== memberName
      ) {
        return yield* invalid(
          `@${memberName} may only switch models for itself or workers it added (@${target.name} was added by @${target.addedBy}).`,
        );
      }
      const targetShell = yield* shellOf(target.threadId);
      if (targetShell === null) {
        return yield* notFound(`Thread ${target.threadId} for @${target.name} is gone.`);
      }

      const next = input.modelSelection
        ? { selection: input.modelSelection, raisedTier: undefined }
        : yield* pickModelFor({
            member: target,
            current: targetShell.modelSelection,
            escalate: input.escalate,
            threadIds: [target.threadId],
          });
      const nextModelSelection = next.selection;
      const guidance = switchGuidance(target);
      const progress = yield* captureFallbackProgress(swarm, target);
      const resumeBlock = renderBoundedResumeContext(progress, "model_switch");
      yield* setMemberModel(target, nextModelSelection);
      if (next.raisedTier !== undefined) {
        yield* store.updateMemberRole({
          swarmId: swarm.swarmId,
          name: target.name,
          role: encodeProfile({ ...decodeProfile(target.role), tier: next.raisedTier }),
        });
      }
      const at = yield* nowIso;
      const post = yield* store.appendPost({
        swarmId: swarm.swarmId,
        channel: target.primaryChannel,
        sender: memberName,
        text: `@${target.name} model switched to ${nextModelSelection.instanceId}/${nextModelSelection.model}. Continue your current work without restarting. ${guidance}`,
        mentions: [target.name],
        at,
      });
      yield* deliverBoardWakeups({
        swarm,
        post,
        senderThreadId: callerThreadId,
        resumeContextByMember: new Map([[target.name, resumeBlock]]),
      });
      yield* changed(swarm.swarmId);
      return {
        result: `Switched @${target.name} to ${nextModelSelection.instanceId}/${nextModelSelection.model} (post #${post.seq}).`,
      };
    }

    if (input.action === "channel") {
      const op = input.op ?? "list";
      const channels = yield* store.listChannels(swarm.swarmId);
      if (op === "list") {
        return {
          result: channels
            .map(
              (c) => `#${c.name}${c.archived ? " [archived]" : ""}${c.topic ? `: ${c.topic}` : ""}`,
            )
            .join("\n"),
        };
      }
      const ch = input.channel?.trim().replace(/^#/, "").toLowerCase() ?? "";
      if (!ch || !CHANNEL_NAME_RE.test(ch)) {
        return yield* invalid("Channel name must match [a-z0-9][a-z0-9_-]{0,23}.");
      }
      if (op === "create") {
        yield* store.upsertChannel({
          swarmId: swarm.swarmId,
          name: ch,
          topic: input.topic?.trim() ?? "",
          archived: false,
          createdBy: memberName,
          createdAt: yield* nowIso,
        });
        yield* changed(swarm.swarmId);
        return { result: `Channel #${ch} ready.` };
      }
      if (op === "archive") {
        if (ch === "main") return yield* invalid("Cannot archive #main.");
        yield* store.archiveChannel(swarm.swarmId, ch);
        yield* changed(swarm.swarmId);
        return { result: `Channel #${ch} archived.` };
      }
      const targetName = input.name?.trim().toLowerCase() ?? memberName;
      const target = yield* store.getMember(swarm.swarmId, targetName);
      if (target === null) return yield* notFound(`No swarm member @${targetName}.`);
      if (
        memberName !== "coordinator" &&
        target.name !== memberName &&
        target.addedBy !== memberName
      ) {
        return yield* invalid(
          `@${memberName} may only change channels for itself or workers it added.`,
        );
      }
      const next =
        op === "subscribe"
          ? [...new Set([...target.channels, ch])]
          : target.channels.filter((c) => c !== ch);
      if (!next.includes("main")) next.unshift("main");
      yield* store.updateMemberChannels({
        swarmId: swarm.swarmId,
        name: target.name,
        channels: next,
        primaryChannel: op === "subscribe" ? ch : next[0],
      });
      yield* changed(swarm.swarmId);
      return { result: `@${target.name} channels: ${next.map((c) => `#${c}`).join(", ")}.` };
    }

    if (input.action === "kill") {
      const targetName = input.name?.trim().toLowerCase() ?? "";
      if (!targetName) return yield* invalid("Pass `name` to kill a worker.");
      const members = yield* store.listMembers(swarm.swarmId);
      const targets = members.filter(
        (m) => m.state !== "killed" && matchesMember(m.name, targetName),
      );
      if (targets.length === 0) return yield* notFound(`No active swarm member "${targetName}".`);
      for (const m of targets) {
        if (memberName !== "coordinator" && m.addedBy !== memberName) {
          return yield* invalid(
            `@${memberName} may only kill workers it added (@${m.name} was added by @${m.addedBy}).`,
          );
        }
      }
      for (const m of targets) {
        yield* store.updateMemberState({ swarmId: swarm.swarmId, name: m.name, state: "killed" });
        const targetShell = yield* shellOf(m.threadId).pipe(Effect.orElseSucceed(() => null));
        if (targetShell?.activeRunId) {
          yield* threads
            .dispatch({
              type: "run.interrupt",
              commandId: CommandId.make(`command:swarm-kill:${yield* newId}`),
              threadId: ThreadId.make(m.threadId),
              runId: targetShell.activeRunId,
              reason: "Killed from swarm board",
              // Otherwise a wakeup queued behind this run starts the killed worker again.
              holdQueue: true,
            })
            .pipe(Effect.ignore);
        }
      }
      yield* changed(swarm.swarmId);
      return { result: `Killed ${targets.map((m) => `@${m.name}`).join(", ")}.` };
    }

    // action === "add"
    const baseName = input.name?.trim().toLowerCase() ?? "";
    const brief = input.brief?.trim() ?? "";
    if (!baseName || !brief) {
      return yield* invalid('`swarm { action: "add" }` requires `name` and `brief`.');
    }
    const callerShell = yield* shellOf(callerThreadId);
    if (callerShell === null) return yield* notFound(`Caller thread ${callerThreadId} is gone.`);

    const liveProviders = yield* pipelines.providers;
    const existingMembers = yield* store.listMembers(swarm.swarmId);

    const activeWorkersByInstance = new Map<string, number>();
    const assignedInstanceIds: Array<string> = [];
    const memberShells = yield* Effect.forEach(
      existingMembers,
      (member) => shellOf(member.threadId).pipe(Effect.orElseSucceed(() => null)),
      { concurrency: "unbounded" },
    );
    for (const [index, shell] of memberShells.entries()) {
      if (shell === null) continue;
      const instanceId = shell.modelSelection.instanceId;
      assignedInstanceIds.push(instanceId);
      if (existingMembers[index]!.state !== "working") continue;
      activeWorkersByInstance.set(instanceId, (activeWorkersByInstance.get(instanceId) ?? 0) + 1);
    }

    const { providers: routableProviders, limited } = yield* limitedFor(
      existingMembers.map((m) => m.threadId),
      liveProviders,
    );
    const workers = workerAccounts(routableProviders, pipelines.tiers);
    const callerIsReviewOnly = routableProviders.some(
      (p) => p.instanceId === callerShell.modelSelection.instanceId && !workers.includes(p),
    );
    const tier =
      input.tier ??
      (callerIsReviewOnly && input.modelSelection === undefined && input.crossCheck !== true
        ? "mid"
        : undefined);
    const profile: WorkerProfile = {
      tier: tier ?? null,
      agent: input.agent ?? null,
      readonly: input.readonly === true,
      review: input.crossCheck === true,
    };
    const rankedAccounts = rankAccounts(workers, pipelines.tiers, limited);
    const primaryInstanceId =
      swarm.primaryInstanceId !== null &&
      rankedAccounts.some((p) => p.instanceId === swarm.primaryInstanceId)
        ? swarm.primaryInstanceId
        : (rankedAccounts[0]?.instanceId ?? null);
    if (primaryInstanceId !== swarm.primaryInstanceId) {
      yield* store.setSwarmPrimaryInstance(swarm.swarmId, primaryInstanceId, yield* nowIso);
    }

    let routedPool: ReadonlyArray<EligibleTierOption> = [];
    let eligibleOptions: ReadonlyArray<EligibleCapacityOption> = [];
    const routingNotes: Array<string> = [];
    let splitReason: string | null = null;
    if (tier !== input.tier) {
      routingNotes.push(
        `Codex is kept for coordinating, review and small jobs, so this used the ${tier} tier instead of your model.`,
      );
    }
    if (input.modelSelection !== undefined) {
      const pinnedProvider = routableProviders.find(
        (p) => p.instanceId === input.modelSelection!.instanceId,
      );
      eligibleOptions = [
        {
          instanceId: input.modelSelection.instanceId,
          model: input.modelSelection.model,
          remainingPercent: pinnedProvider
            ? remainingQuotaFor(pinnedProvider, input.modelSelection.model).remainingPercent
            : undefined,
        },
      ];
    } else if (tier !== undefined || input.crossCheck === true) {
      const targetTier: Tier = tier ?? "mid";
      const jobAccounts = workerAccounts(
        routableProviders,
        pipelines.tiers,
        escalateTier(targetTier, input.escalate),
      );
      const resolvePool = (
        providers: ReadonlyArray<ProviderSnapshot>,
        avoidFamilies?: ReadonlyArray<ModelFamily>,
      ) =>
        resolveTierPool({
          tiers: pipelines.tiers,
          tier: targetTier,
          providers,
          limited,
          escalate: input.escalate,
          avoidFamilies,
        });
      let pool: ReturnType<typeof resolveTierPool>;
      if (input.crossCheck === true) {
        pool = resolvePool(routableProviders.filter((p) => !workers.includes(p)));
        if (!pool.ok) {
          const primaryProvider = routableProviders.find((p) => p.instanceId === primaryInstanceId);
          const primaryFamily = primaryProvider
            ? (detectModelFamily(primaryProvider.driver) ??
              detectModelFamily(primaryProvider.instanceId))
            : null;
          const avoidFamilies = primaryFamily !== null ? [primaryFamily] : undefined;
          pool = resolvePool(
            routableProviders.filter((p) => p.instanceId !== primaryInstanceId),
            avoidFamilies,
          );
          if (!pool.ok && primaryInstanceId !== null) {
            pool = resolvePool(routableProviders, avoidFamilies);
            if (pool.ok) {
              routingNotes.push(
                `No other provider was available for crossCheck; fell back to full pool.`,
              );
            }
          }
        }
      } else if (primaryInstanceId !== null) {
        const resolveAccount = (instanceId: string) =>
          resolvePool(jobAccounts.filter((p) => p.instanceId === instanceId));
        // Each account resolves alone: a shared pool keeps only the best tier's accounts, which
        // drops one that has to climb because it has no model on this tier.
        const optionsFor = (accounts: ReadonlyArray<ProviderSnapshot>) =>
          accounts.flatMap((account) => {
            const resolved = resolveAccount(account.instanceId);
            return resolved.ok ? resolved.options.slice(0, 1) : [];
          });
        pool = resolveAccount(primaryInstanceId);
        const primaryOption = pool.ok ? pool.options[0] : undefined;
        if (pool.ok && primaryOption !== undefined) {
          const isLow = (option: EligibleTierOption) =>
            option.remainingPercent !== undefined && option.remainingPercent <= LOW_QUOTA_THRESHOLD;
          // Codex takes turns on `small` jobs until it is low, which leaves it room for reviews.
          const sharing = optionsFor(jobAccounts.filter((p) => !workers.includes(p))).filter(
            (option) => !isLow(option),
          );
          const options = splitAcrossAccounts({
            primaryOption,
            accountOptions: [
              ...(isLow(primaryOption) ? optionsFor(rankedAccounts) : [primaryOption]),
              ...sharing,
            ],
            tier: targetTier,
            escalate: input.escalate ?? 0,
            assignedInstanceIds,
          });
          if (options.some((option) => option.selection.instanceId !== primaryInstanceId)) {
            pool = { ...pool, options };
            splitReason = isLow(primaryOption)
              ? `Primary provider ${primaryInstanceId} has ${Math.round(primaryOption.remainingPercent!)}% left, so new workers are split across accounts`
              : `Codex shares ${targetTier} jobs with ${primaryInstanceId}`;
          }
        }
        if (!pool.ok) {
          pool = resolvePool(jobAccounts);
          if (pool.ok) {
            routingNotes.push(
              `Primary provider ${primaryInstanceId} had no eligible ${targetTier} option; routed across full pool.`,
            );
          }
        }
      } else {
        pool = resolvePool(jobAccounts);
      }
      if (!pool.ok && callerIsReviewOnly && input.crossCheck !== true) {
        return yield* new PmError({
          code: "unavailable",
          message: `No worker account has usage left. Codex is kept for coordinating, review and small jobs; pass \`modelSelection\` to run this worker on it anyway.`,
        });
      }
      if (pool.ok) {
        routedPool = pool.options;
        eligibleOptions = pool.options.map((option) => ({
          instanceId: option.selection.instanceId,
          model: option.selection.model,
          remainingPercent: option.remainingPercent,
        }));
      }
    } else {
      const callerProvider = routableProviders.find(
        (p) => p.instanceId === callerShell.modelSelection.instanceId,
      );
      eligibleOptions = [
        {
          instanceId: callerShell.modelSelection.instanceId,
          model: callerShell.modelSelection.model,
          remainingPercent: callerProvider
            ? remainingQuotaFor(callerProvider, callerShell.modelSelection.model).remainingPercent
            : undefined,
        },
      ];
    }

    const sizing = planSwarmSizing({
      baseName,
      brief,
      tasks: input.tasks,
      requestedCopies: input.n,
      independent: input.independent,
      readOnly: profile.readonly,
      requestedWorkspace: input.workspace,
      canUseWorktree: true,
      runtimeMode: callContext.runtimeMode,
      interactionMode: callContext.interactionMode,
      eligibleOptions,
      activeWorkersByInstance,
    });
    const slices = sizing.slices;

    const modelFor = (slice: (typeof slices)[number]) => {
      const pickedOption =
        input.modelSelection === undefined && slice.optionIndex !== null
          ? routedPool[slice.optionIndex]
          : undefined;
      return (
        input.modelSelection ??
        (pickedOption !== undefined
          ? decodeModelSelection({
              instanceId: ProviderInstanceId.make(pickedOption.selection.instanceId),
              model: pickedOption.selection.model,
              ...(pickedOption.selection.options.length === 0
                ? {}
                : { options: pickedOption.selection.options }),
            })
          : callerShell.modelSelection)
      );
    };

    if (splitReason !== null) {
      routingNotes.push(
        `${splitReason}: ${slices.map((slice) => `@${slice.workerName} on ${modelFor(slice).instanceId}`).join(", ")}.`,
      );
    }

    for (const slice of slices) {
      if (!WORKER_NAME_RE.test(slice.workerName)) {
        return yield* invalid(
          `Invalid worker name "${slice.workerName}". Use lowercase letters, digits, '-' or '_' (max 24 chars, not all/coordinator).`,
        );
      }
      if ((yield* store.getMember(swarm.swarmId, slice.workerName)) !== null) {
        return yield* conflict(`Swarm member @${slice.workerName} already exists.`);
      }
    }

    const memberChannels =
      input.channels && input.channels.length > 0
        ? [
            ...new Set([
              "main",
              ...input.channels
                .map((c) => c.trim().replace(/^#/, "").toLowerCase())
                .filter(Boolean),
            ]),
          ]
        : ["main"];
    const primaryChannel = memberChannels.find((c) => c !== "main") ?? "main";
    for (const ch of memberChannels) {
      if (ch !== "main") {
        yield* store.upsertChannel({
          swarmId: swarm.swarmId,
          name: ch,
          topic: "",
          archived: false,
          createdBy: memberName,
          createdAt: yield* nowIso,
        });
      }
    }

    const workspaceMode = sizing.workspaceMode;
    const workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy =
      workspaceMode === "worktree"
        ? { type: "worktree", baseRef: callerShell.branch ?? "main" }
        : callerShell.worktreePath !== null
          ? // No branch: the launch would rename a temporary one to fit the worker's task.
            { type: "existing_worktree", worktreePath: callerShell.worktreePath }
          : { type: "root" };

    let forkContextBlock = "";
    if (input.fork !== undefined) {
      const forkName = input.fork.trim().replace(/^@/, "").toLowerCase();
      let sourceThreadId: string | null = null;
      if (forkName === "coordinator") {
        sourceThreadId = swarm.coordinatorThreadId;
      } else {
        const sourceMember = yield* store.getMember(swarm.swarmId, forkName);
        if (sourceMember === null) {
          return yield* notFound(`Cannot fork from unknown swarm member @${forkName}.`);
        }
        sourceThreadId = sourceMember.threadId;
      }
      const records = yield* threads
        .getThreadRecords(ThreadId.make(sourceThreadId), ["messages"])
        .pipe(Effect.orElseSucceed(() => null));
      const recent = (records?.messages ?? [])
        .filter((msg) => msg.text.trim().length > 0)
        .slice(-12)
        .map((msg) => `[${msg.role}] ${msg.text.trim()}`);
      if (recent.length > 0) {
        const joined = recent.join("\n\n");
        const trimmed =
          joined.length > FORK_CONTEXT_CHAR_LIMIT
            ? `…${joined.slice(-FORK_CONTEXT_CHAR_LIMIT)}`
            : joined;
        forkContextBlock = `## Forked Context (from @${forkName})\n${trimmed}\n\n`;
      }
    }

    const spawned: Array<{
      readonly name: string;
      readonly threadId: string;
      readonly seq: number;
    }> = [];
    for (const slice of slices) {
      const id = yield* newId;
      const workerThreadId = ThreadId.make(`swarm-worker-${id}`);
      const at = yield* nowIso;
      const sliceModelSelection = modelFor(slice);
      const post = yield* store.appendPost({
        swarmId: swarm.swarmId,
        channel: primaryChannel,
        sender: memberName,
        text: `@${slice.workerName} ${slice.sliceBrief}`,
        mentions: [slice.workerName],
        at,
      });
      // The member exists before its thread starts, so its first board call finds it.
      yield* store.insertMember({
        swarmId: swarm.swarmId,
        name: slice.workerName,
        threadId: workerThreadId,
        role: encodeProfile(profile),
        workspaceMode,
        channels: memberChannels,
        primaryChannel,
        addedBy: memberName,
        state: "working",
        waitSinceSeq: post.seq,
        mentionsOnly: true,
        createdAt: at,
      });
      yield* store.upsertWorkerProgress(
        initialWorkerProgress({
          swarmId: swarm.swarmId,
          memberName: slice.workerName,
          threadId: workerThreadId,
          assignment: slice.sliceBrief,
          at,
        }),
      );
      const launched = yield* launches
        .launch({
          commandId: CommandId.make(`command:swarm-add:${id}`),
          threadId: workerThreadId,
          projectId: callerShell.projectId,
          title: `Swarm: @${slice.workerName}`,
          modelSelection: sliceModelSelection,
          runtimeMode: callContext.runtimeMode,
          interactionMode: callContext.interactionMode,
          workspaceStrategy,
          initialMessage: {
            messageId: MessageId.make(`message:swarm-brief:${id}`),
            senderThreadId: ThreadId.make(callerThreadId),
            text: renderSwarmWorkerEnvelope({
              pstackRoot: pstack.root(),
              swarmTitle: swarm.title,
              memberName: slice.workerName,
              coordinatorThreadId: swarm.coordinatorThreadId,
              primaryChannel,
              profile,
              brief: `${forkContextBlock}${slice.sliceBrief}`,
            }),
            attachments: [],
          },
          createdBy: "agent",
          creationSource: "mcp",
          ...(callContext.linkOrigin === undefined ? {} : { linkOrigin: callContext.linkOrigin }),
        })
        .pipe(Effect.result);
      if (launched._tag === "Failure") {
        // Never leave a member without a thread: it would block the name and show as working.
        yield* store.deleteMember(swarm.swarmId, slice.workerName).pipe(Effect.ignore);
        yield* store.deleteWorkerProgress(swarm.swarmId, slice.workerName).pipe(Effect.ignore);
        yield* store
          .appendPost({
            swarmId: swarm.swarmId,
            channel: primaryChannel,
            sender: "monitor",
            text: `@${slice.workerName} could not be started; the name is free again.`,
            mentions: [],
            at: yield* nowIso,
          })
          .pipe(Effect.ignore);
        yield* changed(swarm.swarmId);
        const cause = launched.failure;
        return yield* new PmError({
          code: "unavailable",
          message: `${spawned.length > 0 ? `Started ${spawned.map((s) => `@${s.name}`).join(", ")}, but c` : "C"}ould not launch swarm worker @${slice.workerName}: ${cause instanceof Error ? cause.message : String(cause)}`,
        });
      }
      spawned.push({ name: slice.workerName, threadId: workerThreadId, seq: post.seq });
    }
    yield* changed(swarm.swarmId);
    return {
      result: `Added ${spawned.map((s) => `@${s.name} (thread ${s.threadId}, post #${s.seq})`).join(", ")} on workspace=${workspaceMode}.${sizing.rationale ? ` Sizing: ${sizing.rationale}` : ""}${routingNotes.length > 0 ? ` ${routingNotes.join(" ")}` : ""}`,
    };
  });

  const listSidebarSummaries = Effect.fn("SwarmService.listSidebarSummaries")(function* () {
    const groups = yield* store.listAllSwarmWorkers().pipe(Effect.orElseSucceed(() => []));
    const idle = yield* store.listIdleCoordinators().pipe(Effect.orElseSucceed(() => []));
    return [
      ...groups,
      ...idle.map((coordinatorThreadId) => ({ coordinatorThreadId, workerThreadIds: [] })),
    ].map((group) => ({
      coordinatorThreadId: ThreadId.make(group.coordinatorThreadId),
      workerThreadIds: group.workerThreadIds.map((id) => ThreadId.make(id)),
    }));
  });

  const recordCoordinator = Effect.fn("SwarmService.recordCoordinator")(function* (
    threadId: string,
  ) {
    yield* store.recordCoordinator(threadId, yield* nowIso);
    // No swarm has this id, so only the summaries and boards without an active swarm read again.
    yield* changed(threadId);
  });
  coordinatorSink.set((threadId) => recordCoordinator(threadId).pipe(Effect.ignore({ log: true })));

  /** The newest `limit` posts before `beforeSeq`, and whether older ones exist. */
  const newestPosts = (swarmId: string, limit: number, beforeSeq?: number) =>
    store.listPosts({ swarmId, since: 0, before: beforeSeq, limit: limit + 1, newest: true }).pipe(
      Effect.map((rows) => ({
        posts: rows.length > limit ? rows.slice(1) : rows,
        hasOlderPosts: rows.length > limit,
      })),
    );

  /** Whether a parked member is still finishing the turn that called swarm_wait. */
  const isFinishingParkTurn = (member: SwarmMemberRow, shell: OrchestrationV2ThreadShell) =>
    member.state === "waiting" &&
    shell.latestRunId !== null &&
    parkedRunIdByThread.get(member.threadId) === shell.latestRunId;

  const observedState = (
    member: SwarmMemberRow,
    shell: OrchestrationV2ThreadShell,
  ): SwarmMemberState => {
    if (RUNNING_STATUSES.has(shell.status)) {
      return isFinishingParkTurn(member, shell) ? member.state : "working";
    }
    if (STOPPED_STATUSES.has(shell.status)) return "stopped";
    return member.state === "working" ? "waiting" : member.state;
  };

  const boardFor = Effect.fn("SwarmService.boardFor")(function* (
    threadId: string,
    readPosts: (
      swarmId: string,
    ) => Effect.Effect<
      { readonly posts: ReadonlyArray<SwarmPostRow>; readonly hasOlderPosts: boolean },
      PmError
    >,
  ): Effect.fn.Return<SwarmBoardSnapshot | null, PmError> {
    const ctx = yield* store.findSwarmForThread(threadId);
    if (ctx === null) return null;
    // Shown from the live threads and never saved: syncMemberOnThreadShell acts on the change from
    // the saved state, so a read that saved it would hide a stop from failover and the coordinator.
    const storedMembers = yield* store.listMembers(ctx.swarm.swarmId);
    const members = yield* Effect.forEach(storedMembers, (member) =>
      member.state === "killed"
        ? Effect.succeed(member)
        : threads.getThreadShell(ThreadId.make(member.threadId)).pipe(
            Effect.orElseSucceed(() => null),
            Effect.map((shell) =>
              shell === null ? member : { ...member, state: observedState(member, shell) },
            ),
          ),
    );
    const channels = yield* store.listChannels(ctx.swarm.swarmId);
    const { posts, hasOlderPosts } = yield* readPosts(ctx.swarm.swarmId);
    return {
      swarm: ctx.swarm,
      members,
      channels,
      posts,
      viewerRole: ctx.member === null ? "coordinator" : "member",
      viewerName: ctx.memberName,
      hasOlderPosts,
    };
  });

  const getBoardForThread = (
    threadId: string,
    options?: { readonly beforeSeq?: number | undefined; readonly postLimit?: number | undefined },
  ) =>
    boardFor(threadId, (swarmId) =>
      newestPosts(
        swarmId,
        Math.min(Math.max(Math.floor(options?.postLimit ?? BOARD_PAGE_POSTS), 1), BOARD_PAGE_POSTS),
        options?.beforeSeq,
      ),
    );

  /**
   * The board, then one value per change to its swarm: the whole board with its newest posts
   * first, then the same board with only posts after the last one sent (`postsAfter`).
   */
  const subscribeBoard = (threadId: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before the first read so no change between the two is missed.
        const subscription = yield* PubSub.subscribe(changes);
        let started = false;
        let refreshing = false;
        let sent: {
          readonly swarmId: string;
          readonly active: boolean;
          readonly lastSeq: number;
          readonly rest: Omit<SwarmBoardSnapshot, "posts" | "hasOlderPosts">;
        } | null = null;
        // `undefined` means nothing changed for this viewer.
        const read = Effect.gen(function* () {
          const previous = sent;
          const first = !started;
          started = true;
          let appended = false;
          const board = yield* boardFor(threadId, (swarmId) => {
            if (previous === null || previous.swarmId !== swarmId) {
              return newestPosts(swarmId, LIVE_BOARD_POSTS);
            }
            return store
              .listPosts({ swarmId, since: previous.lastSeq, limit: LIVE_BOARD_POSTS })
              .pipe(
                Effect.flatMap((posts) => {
                  // Too far behind to append: start over from the newest posts.
                  if (posts.length >= LIVE_BOARD_POSTS)
                    return newestPosts(swarmId, LIVE_BOARD_POSTS);
                  appended = true;
                  return Effect.succeed({ posts, hasOlderPosts: false });
                }),
              );
          });
          sent = null;
          if (board === null) return first || previous !== null ? null : undefined;
          const { posts, hasOlderPosts: _hasOlderPosts, ...rest } = board;
          sent = {
            swarmId: board.swarm.swarmId,
            active: board.swarm.status === "active",
            lastSeq: posts.at(-1)?.seq ?? (appended && previous !== null ? previous.lastSeq : 0),
            rest,
          };
          if (!appended || previous === null) return board;
          if (posts.length === 0 && NodeUtil.isDeepStrictEqual(rest, previous.rest))
            return undefined;
          return { ...rest, posts, postsAfter: previous.lastSeq };
        });
        const next = Effect.suspend(() => {
          refreshing = true;
          return read.pipe(Effect.ensuring(Effect.sync(() => (refreshing = false))));
        });
        return Stream.concat(
          Stream.fromEffect(next),
          Stream.fromSubscription(subscription).pipe(
            // A coordinator whose swarm ended may get a new swarm under another id. While a read is
            // in flight `sent` may be stale, so every change then gets a later read.
            Stream.filter(
              (swarmId) => refreshing || sent === null || !sent.active || swarmId === sent.swarmId,
            ),
            Stream.debounce("100 millis"),
            Stream.mapEffect(() => next),
          ),
        ).pipe(Stream.filter((value) => value !== undefined));
      }),
    );

  /** Sidebar swarm summaries, subscribing before the first read so no change in between is missed. */
  const subscribeSidebarSummaries = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        const read = listSidebarSummaries().pipe(Effect.orElseSucceed(() => []));
        return Stream.concat(
          Stream.fromEffect(read),
          Stream.fromSubscription(subscription).pipe(
            Stream.debounce("100 millis"),
            Stream.mapEffect(() => read),
          ),
          // Every board post publishes a change, and most leave this list as it was.
        ).pipe(Stream.changesWith((a, b) => NodeUtil.isDeepStrictEqual(a, b)));
      }),
    );

  const postFromUser = Effect.fn("SwarmService.postFromUser")(function* (
    threadId: string,
    text: string,
    channel?: string,
  ) {
    const ctx = yield* store.findSwarmForThread(threadId);
    if (ctx === null) return yield* notFound("No active swarm on this thread.");
    const at = yield* nowIso;
    const targetChannel = (channel ?? "main").trim().toLowerCase() || "main";
    const mentions = parseMentions(text);
    const post = yield* store.appendPost({
      swarmId: ctx.swarm.swarmId,
      channel: targetChannel,
      sender: "user",
      text: text.trim(),
      mentions,
      at,
    });
    yield* deliverBoardWakeups({ swarm: ctx.swarm, post });
    yield* changed(ctx.swarm.swarmId);
    return post;
  });

  /** On a usage limit: resume the worker on an eligible model, or tell the coordinator. */
  const failOver = Effect.fn("SwarmService.failOver")(function* (
    swarm: SwarmRow,
    member: SwarmMemberRow,
    shell: OrchestrationV2ThreadShell,
    progress?: SwarmWorkerProgressRow,
  ) {
    const members = yield* store.listMembers(swarm.swarmId);
    const current = `${shell.modelSelection.instanceId}/${shell.modelSelection.model}`;
    const next = yield* pickModelFor({
      member,
      current: shell.modelSelection,
      threadIds: members.map((m) => m.threadId),
      stopped: shell,
    }).pipe(Effect.result);
    if (
      next._tag === "Failure" ||
      (next.success.selection.instanceId === shell.modelSelection.instanceId &&
        next.success.selection.model === shell.modelSelection.model)
    ) {
      const reset = shell.usageLimitResetAt ? ` It resets at ${shell.usageLimitResetAt}.` : "";
      yield* notifyCoordinator(
        swarm,
        `[stopped] @${member.name} hit its usage limit on ${current} and no other model in its tier can take over right now.${reset}`,
      );
      return;
    }
    const target = next.success.selection;
    const guidance = switchGuidance(member);
    const latestProgress = progress ?? (yield* captureFallbackProgress(swarm, member));
    const resumeBlock = renderBoundedResumeContext(latestProgress, "failover");
    yield* setMemberModel(member, target);
    yield* store.updateMemberState({ swarmId: swarm.swarmId, name: member.name, state: "working" });
    yield* store.appendPost({
      swarmId: swarm.swarmId,
      channel: member.primaryChannel,
      sender: "monitor",
      text: `[failover] @${member.name} hit its usage limit on ${current}; moved to ${target.instanceId}/${target.model} and resumed.`,
      mentions: [],
      at: yield* nowIso,
    });
    yield* dispatchWakeup({
      targetThreadId: member.threadId,
      swarmId: swarm.swarmId,
      key: `${swarm.swarmId}-failover-${member.name}-${yield* newId}`,
      text: [
        `<swarm_notice>Your previous model (${current}) hit its usage limit. You now run on ${target.instanceId}/${target.model}. Continue your assignment where you left off. ${guidance}</swarm_notice>`,
        resumeBlock,
      ].join("\n"),
    });
    yield* changed(swarm.swarmId);
  });

  /**
   * Keeps a member's state in step with its thread, and tells the coordinator when a worker
   * stops, or ends a turn without reporting to the coordinator, instead of waiting for the stall monitor.
   */
  const syncMemberOnThreadShell = Effect.fn("SwarmService.syncMemberOnThreadShell")(function* (
    shell: OrchestrationV2ThreadShell,
  ) {
    const member = yield* store.getMemberByThread(shell.id).pipe(Effect.orElseSucceed(() => null));
    if (member === null || member.state === "killed") return;
    const swarm = yield* store.getSwarm(member.swarmId).pipe(Effect.orElseSucceed(() => null));
    if (swarm === null) return;
    const update = (state: SwarmMemberState) =>
      store
        .updateMemberState({ swarmId: member.swarmId, name: member.name, state })
        .pipe(Effect.ignore);

    if (RUNNING_STATUSES.has(shell.status)) {
      if (!isFinishingParkTurn(member, shell) && member.state !== "working") {
        parkedRunIdByThread.delete(shell.id);
        yield* update("working");
        yield* changed(member.swarmId);
      }
      return;
    }

    parkedRunIdByThread.delete(shell.id);

    if (STOPPED_STATUSES.has(shell.status)) {
      if (member.state === "stopped") return;
      yield* update("stopped");
      yield* changed(member.swarmId);
      const stopReason = `Stopped (${shell.status}${shell.lastErrorClass ? `, ${shell.lastErrorClass}` : ""})${shell.lastError ? `: ${tail(shell.lastError, 180)}` : ""}`;
      const progress = yield* captureFallbackProgress(swarm, member, stopReason).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (shell.lastErrorClass === "usage_limit") {
        yield* failOver(swarm, member, shell, progress).pipe(Effect.ignore({ log: true }));
        return;
      }
      const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
      if (
        progress !== undefined &&
        isContextOverflowError(shell.lastError) &&
        nudgeOnce(
          `${swarm.swarmId}:overflow:${member.name}:${shell.latestRunId ?? DateTime.formatIso(shell.updatedAt)}`,
          nowMs,
        )
      ) {
        const guidance = switchGuidance(member);
        const resumeBlock = renderBoundedResumeContext(progress, "context_reset");
        yield* update("working");
        yield* store
          .appendPost({
            swarmId: swarm.swarmId,
            channel: member.primaryChannel,
            sender: "monitor",
            text: `[recover] @${member.name} hit context limit; reset context and resumed from persisted progress (rev ${progress.revision}).`,
            mentions: [],
            at: yield* nowIso,
          })
          .pipe(Effect.ignore);
        yield* dispatchWakeup({
          targetThreadId: member.threadId,
          swarmId: swarm.swarmId,
          key: `${swarm.swarmId}-overflow-${member.name}-${yield* newId}`,
          freshContext: true,
          text: [
            `<swarm_notice>Your previous session hit its context limit and was reset. Continue your assignment from the persisted progress below. ${guidance}</swarm_notice>`,
            resumeBlock,
          ].join("\n"),
        }).pipe(Effect.ignore({ log: true }));
        yield* changed(swarm.swarmId);
        return;
      }
      const reason = shell.lastError ? `: ${tail(shell.lastError, 300)}` : "";
      yield* notifyCoordinator(
        swarm,
        `[stopped] @${member.name}'s run ${shell.status}${reason}`,
      ).pipe(Effect.ignore({ log: true }));
      return;
    }

    if (member.state !== "working") return;
    yield* update("waiting");
    yield* changed(member.swarmId);
    const posts = yield* store
      .listPosts({ swarmId: member.swarmId, since: member.waitSinceSeq, limit: 500 })
      .pipe(Effect.orElseSucceed(() => []));
    // A reset worker starts over, so what it reported before the reset does not count. The cursor
    // stays put: it also marks the posts the worker has yet to see.
    const reset = posts.findLastIndex(
      (post) => post.sender === "monitor" && post.text.startsWith(`[recover] @${member.name} `),
    );
    const reported = posts
      .slice(reset + 1)
      .some((post) => post.sender === member.name && reachesCoordinator(post));
    if (reported) return;
    yield* captureFallbackProgress(swarm, member).pipe(Effect.ignore({ log: true }));
    const records = yield* threads
      .getThreadRecords(ThreadId.make(member.threadId), ["messages"])
      .pipe(Effect.orElseSucceed(() => null));
    const lastReply = (records?.messages ?? [])
      .filter((message) => message.role === "assistant" && message.text.trim().length > 0)
      .at(-1)
      ?.text.trim();
    yield* notifyCoordinator(
      swarm,
      `[idle] @${member.name} ended its turn without posting a report.${lastReply ? ` Its last reply:\n${tail(lastReply, NOTICE_TAIL_CHARS)}` : ""}`,
    ).pipe(Effect.ignore({ log: true }));
  });

  /** Run IDs that called swarm_wait, so we don't flip them back to working before that turn ends. */
  const parkedRunIdByThread = new Map<string, string>();
  /** Nudges already sent, by key, with when; forgotten after a day so the set stays small. */
  const stallNudges = new Map<string, number>();
  const nudgeOnce = (key: string, nowMs: number) => {
    for (const [seen, at] of stallNudges) {
      if (nowMs - at > NUDGE_MEMORY_MS) stallNudges.delete(seen);
    }
    if (stallNudges.has(key)) return false;
    stallNudges.set(key, nowMs);
    return true;
  };

  /** Built-in stall monitor: wakes quiet working members or a stalled coordinator after 8 minutes. */
  const checkStalls = Effect.fn("SwarmService.checkStalls")(function* () {
    const activeSwarms = yield* store.listActiveSwarms().pipe(Effect.orElseSucceed(() => []));
    if (activeSwarms.length === 0) return;
    const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
    const at = DateTime.formatIso(DateTime.makeUnsafe(nowMs));

    for (const swarm of activeSwarms) {
      const members = yield* store.listMembers(swarm.swarmId).pipe(Effect.orElseSucceed(() => []));
      const alive = members.filter((m) => m.state !== "killed");
      if (alive.length === 0) continue;

      const working = alive.filter((m) => m.state === "working");
      if (working.length > 0) {
        for (const member of working) {
          const shell = yield* threads
            .getThreadShell(ThreadId.make(member.threadId))
            .pipe(Effect.orElseSucceed(() => null));
          if (shell === null) continue;
          const lastActivityMs = Math.max(
            DateTime.toEpochMillis(shell.updatedAt),
            shell.activityRunStartedAt ? DateTime.toEpochMillis(shell.activityRunStartedAt) : 0,
          );
          if (nowMs - lastActivityMs < SWARM_STALL_AFTER_MS) continue;
          if (!nudgeOnce(`${swarm.swarmId}:${member.name}@${lastActivityMs}`, nowMs)) continue;
          const post = yield* store
            .appendPost({
              swarmId: swarm.swarmId,
              channel: "main",
              sender: "monitor",
              text: `@${member.name} [stall] No activity for 8+ minutes. If a long command is still running, let it finish and carry on; if you are waiting on another agent, call swarm_wait.`,
              mentions: [member.name],
              at,
            })
            .pipe(Effect.orElseSucceed(() => null));
          if (post !== null) {
            yield* deliverBoardWakeups({ swarm, post }).pipe(Effect.ignore);
            yield* changed(swarm.swarmId);
          }
        }
        continue;
      }

      // Everyone is waiting. A coordinator that is busy is not stalled.
      const coordinator = yield* threads
        .getThreadShell(ThreadId.make(swarm.coordinatorThreadId))
        .pipe(Effect.orElseSucceed(() => null));
      if (coordinator !== null && RUNNING_STATUSES.has(coordinator.status)) continue;
      const posts = yield* store
        .listPosts({ swarmId: swarm.swarmId, since: Math.max(0, swarm.nextSeq - 2), limit: 5 })
        .pipe(Effect.orElseSucceed(() => []));
      const latest = posts.at(-1);
      if (!latest) continue;
      if (latest.sender === "monitor" || latest.text.includes("[done]")) continue;
      const latestMs = Date.parse(latest.createdAt);
      if (!Number.isFinite(latestMs) || nowMs - latestMs < SWARM_STALL_AFTER_MS) continue;
      if (!nudgeOnce(`${swarm.swarmId}:coordinator@${latest.seq}`, nowMs)) continue;
      yield* notifyCoordinator(
        swarm,
        `[stall] All workers are waiting and no post since #${latest.seq}; assign the next step or mark the swarm done.`,
      ).pipe(Effect.ignore);
    }
  });

  return {
    swarmAction,
    postMessage,
    readBoard,
    swarmWait,
    getBoardForThread,
    subscribeBoard,
    listSidebarSummaries,
    subscribeSidebarSummaries,
    postFromUser,
    syncMemberOnThreadShell,
    checkStalls,
  };
});

export class SwarmService extends Context.Service<SwarmService, Effect.Success<typeof make>>()(
  "t3/swarm/SwarmService",
) {}

export const layer = Layer.effect(SwarmService, make);

export const layerWatcher = Layer.effectDiscard(
  Effect.gen(function* () {
    const swarm = yield* SwarmService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const threads = yield* ThreadManagement.ThreadManagementService;
    const scheduler = yield* Scheduler.Scheduler;
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
        if (event.type !== "run.updated") {
          return Effect.void;
        }
        return threads.getThreadShell(event.threadId).pipe(
          Effect.flatMap((shell) => (shell ? swarm.syncMemberOnThreadShell(shell) : Effect.void)),
          Effect.ignore({ log: true }),
        );
      }),
    );
    yield* scheduler.register("swarm-stall-monitor", swarm.checkStalls().pipe(Effect.ignore));
  }),
);
