// agentspace: Swarm and Agent Space settings wire contracts.
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "./auth.ts";
import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PmSwarmSidebarSummary = Schema.Struct({
  coordinatorThreadId: ThreadId,
  workerThreadIds: Schema.Array(ThreadId),
});
export type PmSwarmSidebarSummary = typeof PmSwarmSidebarSummary.Type;

export const PmSubscribeEvent = Schema.Struct({
  /** Legacy wire field for mixed-version clients; always false now that PM3 is removed. */
  enabled: Schema.Boolean,
  /** Legacy wire field for mixed-version clients; always empty now that PM3 is removed. */
  pms: Schema.Array(Schema.Unknown),
  swarms: Schema.optional(Schema.Array(PmSwarmSidebarSummary)),
});
export type PmSubscribeEvent = typeof PmSubscribeEvent.Type;

/** How a new thread's first message runs: as a Swarm coordinator, or as one agent. */
export const AgentSpaceDefaultMode = Schema.Literals(["swarm", "single"]);
export type AgentSpaceDefaultMode = typeof AgentSpaceDefaultMode.Type;

export const PmSettings = Schema.Struct({
  /** Legacy wire field for mixed-version clients; always false. */
  enabled: Schema.Boolean,
  /** Older servers omit it; read a missing value as Swarm. */
  defaultMode: Schema.optional(AgentSpaceDefaultMode),
  /** Legacy wire fields for mixed-version clients; always 0 / empty. */
  playbookVersion: Schema.Number,
  playbookOverrides: Schema.Array(Schema.String),
});
export type PmSettings = typeof PmSettings.Type;

export class PmError extends Schema.TaggedError<PmError>()("PmError", {
  code: Schema.Literals(["disabled", "not_found", "invalid_request", "conflict", "unavailable"]),
  message: Schema.String,
}) {}

export const PmSwarmState = Schema.Literals(["active", "done"]);
export type PmSwarmState = typeof PmSwarmState.Type;

export const PmSwarmMemberState = Schema.Literals(["working", "waiting", "stopped", "killed"]);
export type PmSwarmMemberState = typeof PmSwarmMemberState.Type;

export const PmSwarmWorkspaceMode = Schema.Literals(["inherit", "worktree"]);
export type PmSwarmWorkspaceMode = typeof PmSwarmWorkspaceMode.Type;

export const PmSwarm = Schema.Struct({
  swarmId: Schema.String,
  projectId: Schema.String,
  coordinatorThreadId: Schema.String,
  title: Schema.String,
  status: PmSwarmState,
  nextSeq: Schema.Number,
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type PmSwarm = typeof PmSwarm.Type;

export const PmSwarmChannel = Schema.Struct({
  swarmId: Schema.String,
  name: Schema.String,
  topic: Schema.String,
  archived: Schema.Boolean,
  createdBy: Schema.String,
  createdAt: Schema.String,
});
export type PmSwarmChannel = typeof PmSwarmChannel.Type;

export const PmSwarmMember = Schema.Struct({
  swarmId: Schema.String,
  name: Schema.String,
  threadId: Schema.String,
  role: Schema.NullOr(Schema.String),
  workspaceMode: PmSwarmWorkspaceMode,
  channels: Schema.Array(Schema.String),
  primaryChannel: Schema.String,
  addedBy: Schema.String,
  state: PmSwarmMemberState,
  waitSinceSeq: Schema.Number,
  mentionsOnly: Schema.Boolean,
  createdAt: Schema.String,
});
export type PmSwarmMember = typeof PmSwarmMember.Type;

export const PmSwarmPost = Schema.Struct({
  swarmId: Schema.String,
  seq: Schema.Number,
  channel: Schema.String,
  sender: Schema.String,
  text: Schema.String,
  mentions: Schema.Array(Schema.String),
  createdAt: Schema.String,
});
export type PmSwarmPost = typeof PmSwarmPost.Type;

export const PmSwarmBoard = Schema.Struct({
  swarm: PmSwarm,
  members: Schema.Array(PmSwarmMember),
  channels: Schema.Array(PmSwarmChannel),
  posts: Schema.Array(PmSwarmPost),
  viewerRole: Schema.Literals(["coordinator", "member"]),
  viewerName: Schema.String,
  /** Posts older than the first one here exist; ask `pm.swarm.get` with `beforeSeq` for them. */
  hasOlderPosts: Schema.optional(Schema.Boolean),
});
export type PmSwarmBoard = typeof PmSwarmBoard.Type;

/**
 * One `pm.swarm.subscribe` value. Without `postsAfter` it is the whole board with its newest
 * posts; with it, `posts` holds only posts after that seq, to append to the previous value.
 */
export const PmSwarmBoardEvent = Schema.Struct({
  ...PmSwarmBoard.fields,
  postsAfter: Schema.optional(Schema.Number),
});
export type PmSwarmBoardEvent = typeof PmSwarmBoardEvent.Type;

// pipelines: zero-token app verification (`pm_verify_app`).
export const PmAppVerifyTargetKind = Schema.Literals([
  "website",
  "web_app",
  "fullstack_app",
  "cli_or_api",
]);
export type PmAppVerifyTargetKind = typeof PmAppVerifyTargetKind.Type;

export const PmAppVerifyCheck = Schema.Struct({
  command: Schema.String,
  exitCode: Schema.Number,
  durationMs: Schema.Number,
  passed: Schema.Boolean,
  summary: Schema.String,
});
export type PmAppVerifyCheck = typeof PmAppVerifyCheck.Type;

export const PmAppVerifyScreenshot = Schema.Struct({
  viewport: Schema.String,
  route: Schema.String,
  path: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  horizontalOverflow: Schema.Boolean,
});
export type PmAppVerifyScreenshot = typeof PmAppVerifyScreenshot.Type;

export const PmAppVerifyA11yIssue = Schema.Struct({
  severity: Schema.Literals(["error", "warning"]),
  route: Schema.String,
  rule: Schema.String,
  message: Schema.String,
  count: Schema.Number,
});
export type PmAppVerifyA11yIssue = typeof PmAppVerifyA11yIssue.Type;

export const PmAppVerifyReport = Schema.Struct({
  passed: Schema.Boolean,
  targetKind: PmAppVerifyTargetKind,
  checkedAt: Schema.String,
  durationMs: Schema.Number,
  checks: Schema.Array(PmAppVerifyCheck),
  routesChecked: Schema.Array(
    Schema.Struct({
      route: Schema.String,
      status: Schema.Number,
      ok: Schema.Boolean,
      latencyMs: Schema.Number,
    }),
  ),
  screenshots: Schema.Array(PmAppVerifyScreenshot),
  consoleErrors: Schema.Array(Schema.String),
  a11yIssues: Schema.Array(PmAppVerifyA11yIssue),
  browserUsed: Schema.Boolean,
  browserNote: Schema.NullOr(Schema.String),
  reportPath: Schema.NullOr(Schema.String),
  summary: Schema.String,
});
export type PmAppVerifyReport = typeof PmAppVerifyReport.Type;

const PmRpcError = Schema.Union([PmError, EnvironmentAuthorizationError]);

export const PM_WS_METHODS = {
  subscribe: "pm.subscribe",
  settingsGet: "pm.settings.get",
  settingsSet: "pm.settings.set",
  swarmGet: "pm.swarm.get",
  swarmSubscribe: "pm.swarm.subscribe",
  swarmPost: "pm.swarm.post",
} as const;

/** The streaming `pm.*` methods, for the client runtime's subscription factory. */
export type PmSubscriptionRpcTag =
  | typeof PM_WS_METHODS.subscribe
  | typeof PM_WS_METHODS.swarmSubscribe;

export const PmRpcGroup = RpcGroup.make(
  Rpc.make(PM_WS_METHODS.subscribe, {
    payload: Schema.Struct({ projectId: Schema.optional(ProjectId) }),
    success: PmSubscribeEvent,
    error: PmRpcError,
    stream: true,
  }),
  Rpc.make(PM_WS_METHODS.settingsGet, {
    payload: Schema.Struct({}),
    success: PmSettings,
    error: PmRpcError,
  }),
  Rpc.make(PM_WS_METHODS.settingsSet, {
    payload: Schema.Struct({
      defaultMode: Schema.optional(AgentSpaceDefaultMode),
    }),
    success: PmSettings,
    error: PmRpcError,
  }),
  Rpc.make(PM_WS_METHODS.swarmGet, {
    payload: Schema.Struct({
      threadId: ThreadId,
      /** Only posts before this seq: a page of older history. Older servers ignore it. */
      beforeSeq: Schema.optional(Schema.Number),
      postLimit: Schema.optional(Schema.Number),
    }),
    success: Schema.NullOr(PmSwarmBoard),
    error: PmRpcError,
  }),
  Rpc.make(PM_WS_METHODS.swarmSubscribe, {
    payload: Schema.Struct({ threadId: ThreadId }),
    success: Schema.NullOr(PmSwarmBoardEvent),
    error: PmRpcError,
    stream: true,
  }),
  Rpc.make(PM_WS_METHODS.swarmPost, {
    payload: Schema.Struct({
      threadId: ThreadId,
      text: TrimmedNonEmptyString,
      channel: Schema.optional(TrimmedNonEmptyString),
    }),
    success: PmSwarmPost,
    error: PmRpcError,
  }),
);

/** What a client needs before it offers an Agent Space action; the server checks `PM_RPC_SCOPES`. */
export const PM_CLIENT_GUARDED_RPC_SCOPES = {
  [PM_WS_METHODS.settingsSet]: AuthSettingsWriteScope,
  [PM_WS_METHODS.swarmPost]: AuthOrchestrationOperateScope,
} as const;

/** Read methods; with the guarded ones above, every `pm.*` method has exactly one scope. */
export const PM_READ_RPC_SCOPES = {
  [PM_WS_METHODS.subscribe]: AuthOrchestrationReadScope,
  [PM_WS_METHODS.settingsGet]: AuthOrchestrationReadScope,
  [PM_WS_METHODS.swarmGet]: AuthOrchestrationReadScope,
  [PM_WS_METHODS.swarmSubscribe]: AuthOrchestrationReadScope,
} as const;
