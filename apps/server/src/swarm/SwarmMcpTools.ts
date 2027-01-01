import { TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { PmAppVerifyTargetKind } from "@t3tools/contracts/pm";
import { Tier } from "@t3tools/pipelines";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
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
  "resources",
  "gates",
  "model",
  "progress",
  "recover",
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
    'Manage workers on a shared board. `add` starts worker(s) from a `name` and `brief`. `tier` ("small", "mid" or "frontier") routes each worker to this swarm\'s primary provider, the account with the most dollars of usage left; without `tier` or `modelSelection` it runs on your model. `agent: "poteto-agent"` makes the worker read pstack\'s agent file and poteto-mode skill. `readonly: true` forbids file edits. Every `add` starts a fresh worker; send a follow-up to a known one with `post_message @name`. `tasks` auto-sizes independent work across eligible capacity without dropping tasks (`independent: false` keeps dependent work together; `n` sets an explicit count; parallel writers isolate in worktrees or serialize on `workspace: "inherit"`). `progress` saves or reads concise worker-scoped progress (`assignment`, `completed`, `verification`, `next_action`, `blockers`; self-reports stay separate from server-run `gates`). `recover` resets a worker\'s context with its bounded progress. `resources` reports this thread’s quota, context and timing data. `gates` runs `commands` (full-access; optional `name` records verified checks for that worker), `model` (`escalate` moves a worker up a tier), `title`, `status`, `models`, `channel` (`op`), `kill`, `done`.',
  parameters: Schema.Struct({
    action: SwarmAction,
    title: Schema.optional(TrimmedNonEmptyString),
    name: Schema.optional(TrimmedNonEmptyString),
    fork: Schema.optional(
      TrimmedNonEmptyString.annotate({
        description:
          "Only if the user requests sharing history. Roster name (or 'coordinator') whose recent conversation context is carried into the new worker so it starts warm.",
      }),
    ),
    brief: Schema.optional(TrimmedNonEmptyString),
    tier: Schema.optional(Tier),
    crossCheck: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Route to a different model family than this swarm's primary provider, for reviews, second opinions and judges.",
      }),
    ),
    agent: Schema.optional(Schema.Literal("poteto-agent")),
    readonly: Schema.optional(Schema.Boolean),
    workspace: Schema.optional(SwarmWorkspace),
    channels: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    channel: Schema.optional(TrimmedNonEmptyString),
    topic: Schema.optional(TrimmedNonEmptyString),
    op: Schema.optional(SwarmChannelOp),
    n: Schema.optional(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
    tasks: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    independent: Schema.optional(Schema.Boolean),
    assignment: Schema.optional(TrimmedNonEmptyString),
    completed: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    verification: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    next_action: Schema.optional(TrimmedNonEmptyString),
    blockers: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    modelSelection: Schema.optional(ModelSelection),
    escalate: Schema.optional(
      Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
    ),
    commands: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    cwd: Schema.optional(TrimmedNonEmptyString),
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

const PmVerifyAppTool = Tool.make("pm_verify_app", {
  ...shared,
  description:
    "Verify a website or app (`website`, `web_app`, `fullstack_app`, `cli_or_api`) without an LLM: runs check commands (or the package.json typecheck/lint/build/test scripts) in this thread's worktree, optionally boots a dev server to probe routes, and runs headless desktop and mobile screenshots with console, overflow and accessibility checks. Needs a full-access thread.",
  parameters: Schema.Struct({
    target_kind: Schema.optional(PmAppVerifyTargetKind),
    cwd: Schema.optional(TrimmedNonEmptyString),
    commands: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    start_command: Schema.optional(TrimmedNonEmptyString),
    url: Schema.optional(TrimmedNonEmptyString),
    routes: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
    run_folder: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Struct({ result: Schema.String }),
})
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const SwarmToolkit = Toolkit.make(
  SwarmManageTool,
  SwarmPostMessageTool,
  SwarmReadBoardTool,
  SwarmWaitTool,
  PmVerifyAppTool,
);
