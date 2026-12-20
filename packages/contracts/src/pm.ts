// agentspace: Swarm, Pipelines, and Agent Space settings wire contracts.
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

/** A pipeline bound to a swarm: its stages, in order, so the board can lay workers out by stage. */
export const PmSwarmPipeline = Schema.Struct({
  name: Schema.String,
  stages: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      role: Schema.String,
      goal: Schema.String,
    }),
  ),
});
export type PmSwarmPipeline = typeof PmSwarmPipeline.Type;

export const PmSwarmBoard = Schema.Struct({
  swarm: PmSwarm,
  pipeline: Schema.optional(Schema.NullOr(PmSwarmPipeline)),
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

// pipelines: visual agent framework builder & unified cross-model thread harness.
export const PmPipelineTier = Schema.Literals(["small", "mid", "frontier"]);
export type PmPipelineTier = typeof PmPipelineTier.Type;

export const PmPipelineAccess = Schema.Literals(["read-only", "write"]);
export type PmPipelineAccess = typeof PmPipelineAccess.Type;

export const PmPipelineWorkspaceMode = Schema.Literals(["shared", "worktree"]);
export type PmPipelineWorkspaceMode = typeof PmPipelineWorkspaceMode.Type;

export const PmPipelineEffort = Schema.Literals(["low", "medium", "high", "xhigh", "max"]);
export type PmPipelineEffort = typeof PmPipelineEffort.Type;

export const PmPipelineCandidate = Schema.Struct({
  provider: TrimmedNonEmptyString,
  model: TrimmedNonEmptyString,
  effort: Schema.optional(PmPipelineEffort),
  /** Raw provider options, passed through as given. */
  options: Schema.optional(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Boolean])),
  ),
});
export type PmPipelineCandidate = typeof PmPipelineCandidate.Type;

export const PmPipelineRole = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  tier: PmPipelineTier,
  maxTier: Schema.optional(PmPipelineTier),
  access: PmPipelineAccess,
  multimodal: Schema.optional(Schema.Boolean),
  effort: Schema.optional(PmPipelineEffort),
  candidates: Schema.optional(Schema.Array(PmPipelineCandidate)),
  skills: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  contextFiles: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  toolkits: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  outputContract: Schema.optional(Schema.String),
  instructions: Schema.optional(Schema.String),
  runInstructions: Schema.optional(Schema.String),
});
export type PmPipelineRole = typeof PmPipelineRole.Type;

export const PmPipelineResolvedModel = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  effort: Schema.NullOr(Schema.String),
});
export type PmPipelineResolvedModel = typeof PmPipelineResolvedModel.Type;

export const PmPipelineRoleEntry = Schema.Struct({
  role: PmPipelineRole,
  source: Schema.String,
  isBuiltIn: Schema.Boolean,
  isOverridden: Schema.Boolean,
  resolvedModel: Schema.NullOr(PmPipelineResolvedModel),
  resolvedNote: Schema.NullOr(Schema.String),
});
export type PmPipelineRoleEntry = typeof PmPipelineRoleEntry.Type;

export const PmPipelineStage = Schema.Struct({
  id: TrimmedNonEmptyString,
  role: Schema.optional(TrimmedNonEmptyString),
  goal: TrimmedNonEmptyString,
  reads: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  produces: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  workspace: Schema.optional(PmPipelineWorkspaceMode),
  parallel: Schema.optional(Schema.Number),
  foreach: Schema.optional(Schema.Literal("each-task")),
  differentProviderFrom: Schema.optional(TrimmedNonEmptyString),
  approval: Schema.optional(Schema.Boolean),
  skipWhen: Schema.optional(TrimmedNonEmptyString),
  onFail: Schema.optional(TrimmedNonEmptyString),
  run: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type PmPipelineStage = typeof PmPipelineStage.Type;

export const PmPipelineDefinition = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: TrimmedNonEmptyString,
  when: Schema.optional(TrimmedNonEmptyString),
  escalateAfter: Schema.optional(Schema.Number),
  replanAfter: Schema.optional(Schema.Number),
  stages: Schema.Array(PmPipelineStage),
});
export type PmPipelineDefinition = typeof PmPipelineDefinition.Type;

export const PmPipelineEntry = Schema.Struct({
  pipeline: PmPipelineDefinition,
  source: Schema.String,
  isBuiltIn: Schema.Boolean,
  isOverridden: Schema.Boolean,
});
export type PmPipelineEntry = typeof PmPipelineEntry.Type;

export const PmPipelineProviderModel = Schema.Struct({
  slug: Schema.String,
  name: Schema.String,
  reasoningChoices: Schema.Array(Schema.String),
});
export type PmPipelineProviderModel = typeof PmPipelineProviderModel.Type;

export const PmPipelineProvider = Schema.Struct({
  instanceId: Schema.String,
  driver: Schema.String,
  displayName: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  models: Schema.Array(PmPipelineProviderModel),
});
export type PmPipelineProvider = typeof PmPipelineProvider.Type;

export const PmDiscoveredSkill = Schema.Struct({
  name: Schema.String,
  path: Schema.String,
  scope: Schema.Literals(["project", "user", "plugin"]),
});
export type PmDiscoveredSkill = typeof PmDiscoveredSkill.Type;

export const PmModelFamily = Schema.Literals(["claude", "codex", "gemini"]);
export type PmModelFamily = typeof PmModelFamily.Type;

export const PmSkillCatalogEntry = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  description: Schema.String,
  category: Schema.Literals([
    "frontend",
    "backend",
    "architecture",
    "testing",
    "security",
    "review",
    "docs",
    "workflow",
  ]),
  roles: Schema.Array(Schema.String),
  families: Schema.Array(PmModelFamily),
  familyGuidance: Schema.optional(
    Schema.Struct({
      claude: Schema.optional(Schema.String),
      codex: Schema.optional(Schema.String),
      gemini: Schema.optional(Schema.String),
    }),
  ),
  source: Schema.String,
  hasDiskSkill: Schema.Boolean,
});
export type PmSkillCatalogEntry = typeof PmSkillCatalogEntry.Type;

export const PmWorkspacePipelinesSnapshot = Schema.Struct({
  projectId: ProjectId,
  workspaceRoot: Schema.NullOr(Schema.String),
  roles: Schema.Array(PmPipelineRoleEntry),
  pipelines: Schema.Array(PmPipelineEntry),
  providers: Schema.Array(PmPipelineProvider),
  discoveredSkills: Schema.Array(PmDiscoveredSkill),
  skillCatalog: Schema.optional(Schema.Array(PmSkillCatalogEntry)),
  problems: Schema.Array(Schema.String),
});
export type PmWorkspacePipelinesSnapshot = typeof PmWorkspacePipelinesSnapshot.Type;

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
  pipelinesGet: "pm.pipelines.get",
  roleSave: "pm.pipelines.roleSave",
  roleDelete: "pm.pipelines.roleDelete",
  pipelineSave: "pm.pipelines.pipelineSave",
  pipelineDelete: "pm.pipelines.pipelineDelete",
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
  Rpc.make(PM_WS_METHODS.pipelinesGet, {
    payload: Schema.Struct({ projectId: ProjectId }),
    success: PmWorkspacePipelinesSnapshot,
    error: PmRpcError,
  }),
  Rpc.make(PM_WS_METHODS.roleSave, {
    payload: Schema.Struct({
      projectId: ProjectId,
      role: PmPipelineRole,
      previousName: Schema.optional(TrimmedNonEmptyString),
    }),
    success: PmWorkspacePipelinesSnapshot,
    error: PmRpcError,
  }),
  Rpc.make(PM_WS_METHODS.roleDelete, {
    payload: Schema.Struct({
      projectId: ProjectId,
      name: TrimmedNonEmptyString,
    }),
    success: PmWorkspacePipelinesSnapshot,
    error: PmRpcError,
  }),
  Rpc.make(PM_WS_METHODS.pipelineSave, {
    payload: Schema.Struct({
      projectId: ProjectId,
      pipeline: PmPipelineDefinition,
      previousName: Schema.optional(TrimmedNonEmptyString),
    }),
    success: PmWorkspacePipelinesSnapshot,
    error: PmRpcError,
  }),
  Rpc.make(PM_WS_METHODS.pipelineDelete, {
    payload: Schema.Struct({
      projectId: ProjectId,
      name: TrimmedNonEmptyString,
    }),
    success: PmWorkspacePipelinesSnapshot,
    error: PmRpcError,
  }),
);

/** What a client needs before it offers an Agent Space action; the server checks `PM_RPC_SCOPES`. */
export const PM_CLIENT_GUARDED_RPC_SCOPES = {
  [PM_WS_METHODS.settingsSet]: AuthSettingsWriteScope,
  [PM_WS_METHODS.swarmPost]: AuthOrchestrationOperateScope,
  [PM_WS_METHODS.roleSave]: AuthOrchestrationOperateScope,
  [PM_WS_METHODS.roleDelete]: AuthOrchestrationOperateScope,
  [PM_WS_METHODS.pipelineSave]: AuthOrchestrationOperateScope,
  [PM_WS_METHODS.pipelineDelete]: AuthOrchestrationOperateScope,
} as const;

/** Read methods; with the guarded ones above, every `pm.*` method has exactly one scope. */
export const PM_READ_RPC_SCOPES = {
  [PM_WS_METHODS.subscribe]: AuthOrchestrationReadScope,
  [PM_WS_METHODS.settingsGet]: AuthOrchestrationReadScope,
  [PM_WS_METHODS.swarmGet]: AuthOrchestrationReadScope,
  [PM_WS_METHODS.swarmSubscribe]: AuthOrchestrationReadScope,
  [PM_WS_METHODS.pipelinesGet]: AuthOrchestrationReadScope,
} as const;
