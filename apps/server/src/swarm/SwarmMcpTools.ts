import { ModelSelection, OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { PipelineService } from "../pipelines/PipelineService.ts";
import { SwarmService } from "./SwarmService.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadLaunchService.ThreadLaunchService,
    PipelineService,
    SwarmService,
  ],
};

const SwarmAction = Schema.Literals([
  "status",
  "models",
  "skill",
  "resources",
  "pipelines",
  "roles",
  "gates",
  "pipeline",
  "model",
  "add",
  "kill",
  "title",
  "channel",
  "done",
]);
const SwarmChannelOp = Schema.Literals(["create", "subscribe", "unsubscribe", "list", "archive"]);
const SwarmWorkspace = Schema.Literals(["inherit", "worktree"]);

const SwarmManageTool = Tool.make("swarm", {
  ...shared,
  description:
    "Manage workers on a shared board. `skill` reads a catalog entry by `name`. `resources` reports this thread’s available quota, context and timing data. `add` starts worker(s): give `name`, `brief` and a `role` so tier routing picks an available model; `workspace: \"worktree\"` for parallel writers; `tasks` for independent assignments or `n` for requested copies. `pipelines` lists the project's pipelines (or shows one with `pipeline`); `pipeline` binds one to this swarm; `roles` shows each role's current model. `gates` runs check commands (`commands`, or `pipeline` + `stage`) without a worker; it needs a full-access thread. `model` switches a worker's model (`escalate` to go up a tier). Also `title`, `status`, `models`, `channel` (`op`), `kill`, `done`.",
  parameters: Schema.Struct({
    action: SwarmAction,
    title: Schema.optional(TrimmedNonEmptyString),
    pipeline: Schema.optional(TrimmedNonEmptyString),
    goal: Schema.optional(TrimmedNonEmptyString),
    name: Schema.optional(TrimmedNonEmptyString),
    fork: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description:
          "Only if the user requests sharing history. Roster name (or 'coordinator') whose recent conversation context is carried into the new worker so it starts warm.",
      }),
    ),
    brief: Schema.optional(TrimmedNonEmptyString),
    role: Schema.optional(TrimmedNonEmptyString),
    workspace: Schema.optional(SwarmWorkspace),
    channels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    channel: Schema.optional(TrimmedNonEmptyString),
    topic: Schema.optional(TrimmedNonEmptyString),
    op: Schema.optional(SwarmChannelOp),
    n: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
    tasks: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    modelSelection: Schema.optional(ModelSelection),
    escalate: Schema.optional(
      Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    ),
    commands: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    stage: Schema.optional(TrimmedNonEmptyString),
    cwd: Schema.optional(TrimmedNonEmptyString),
    run_folder: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({ result: Schema.String }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SwarmPostMessageTool = Tool.make("post_message", {
  ...shared,
  description:
    "Post a message to the swarm board. Mention `@<name>`, a team (`@scan` for `@scan-1`, `@scan-2`), `@all`, `@#<channel>`, or `@coordinator` to wake recipients. Refer to prior messages by `#seq` rather than duplicating their text.",
  parameters: Schema.Struct({
    text: TrimmedNonEmptyString,
    channel: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({ seq: Schema.Number, result: Schema.String }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SwarmReadBoardTool = Tool.make("read_board", {
  ...shared,
  description:
    'Read posts after `since`, or exactly one post by `seq`. Long output stops with the call that continues it (`offset` continues a long `seq` post). Pass `channel: "*"` for all channels.',
  parameters: Schema.Struct({
    since: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
    channel: Schema.optional(TrimmedNonEmptyString),
    seq: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
    offset: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  }),
  success: Schema.Struct({ headSeq: Schema.Number, result: Schema.String }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const SwarmWaitTool = Tool.make("swarm_wait", {
  ...shared,
  description:
    "Park this agent on the swarm board at zero token cost until another member posts an @mention (or any message in subscribed channels if `mentions_only` is false). Call this right before ending your turn when waiting for peers.",
  parameters: Schema.Struct({
    since: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
    mentions_only: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({ result: Schema.String }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SwarmToolkit = Toolkit.make(
  SwarmManageTool,
  SwarmPostMessageTool,
  SwarmReadBoardTool,
  SwarmWaitTool,
);
