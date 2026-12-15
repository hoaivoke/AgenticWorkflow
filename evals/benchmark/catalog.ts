import {
  t3CodeOrchestrationSections,
  T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
  T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import { PULL_REQUEST_LINKING_INSTRUCTIONS } from "@t3tools/provider-core/server/runtimeInstructions";
import { Tool } from "effect/ai";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { advertisedJsonSchema } from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import { WorkflowToolkit } from "../../apps/server/src/mcp/toolkits/workflow/tools.ts";
import { ToolSearchToolkit } from "../../apps/server/src/mcp/toolkits/toolSearch/tools.ts";
import { PmToolkit } from "../../apps/server/src/pm/PmMcpTools.ts";
import { SwarmToolkit } from "../../apps/server/src/swarm/SwarmMcpTools.ts";
import { t3SourceTools } from "../shared/t3Tools.ts";
import type { callModel } from "../shared/modelCli.ts";
import { UnsafeRunError, type ModelSpec } from "../shared/providers.ts";
import { providerIssue, type Side, type Trial } from "./trial.ts";

const definitions = [
  ...t3SourceTools,
  ...[WorkflowToolkit, ToolSearchToolkit, PmToolkit, SwarmToolkit].flatMap(
    (toolkit): readonly Tool.Any[] => Object.values(toolkit.tools),
  ),
];
const tools = definitions.map((t) => ({
  name: t.name,
  description: Tool.getDescription(t),
  inputSchema: advertisedJsonSchema(t),
}));
const decoders = new Map(
  definitions.map((t) => [
    t.name,
    Schema.decodeUnknownOption(
      Schema.toCodecJson(t.parametersSchema as Schema.Codec<unknown, unknown>),
    ),
  ]),
);

type Intent = readonly [string, string, Record<string, unknown>];
const intents: readonly Intent[] = [
  [
    "Cancel delegated worker task t-72. Its child thread is c-8.",
    "task_cancel",
    { taskId: "t-72" },
  ],
  ["Read the history of thread th-4.", "t3_thread_read", { threadId: "th-4" }],
  ["List machines already linked to this environment.", "t3_environment_links", {}],
  ["Read the current project details for p-83.", "t3_project_read", { projectId: "p-83" }],
  [
    "List configured agent MCP servers for project p-83.",
    "t3_mcp_servers_read",
    { projectId: "p-83" },
  ],
  ["Discard an unused uploaded attachment a-9.", "t3_attachment_discard", { attachmentId: "a-9" }],
  ["Read the current appearance of this T3 Code installation.", "t3_theme_read", {}],
  ["Show the worktree status of the current thread.", "t3_worktree_status", {}],
  [
    "Read CI failure logs for PR 13 in acme/app.",
    "ci_logs",
    { repository: "acme/app", number: 13 },
  ],
  [
    "Associate the current thread with https://github.com/acme/app/issues/63.",
    "link_issue",
    { url: "https://github.com/acme/app/issues/63" },
  ],
  [
    "The user asked for browser interaction. Check the shared browser's availability first.",
    "preview_status",
    {},
  ],
  [
    "Take a screenshot of the already open device sim-2.",
    "device_screenshot",
    { deviceId: "sim-2" },
  ],
  [
    "Check the layout of /tmp/report.html at 390px before showing it here.",
    "html_preview",
    { path: "/tmp/report.html", width: 390 },
  ],
  ["As PM, list the available worker roles.", "pm_roles", {}],
  ["Read workflow run w-2.", "t3_workflow", { action: "read", runId: "w-2" }],
  [
    "Look up just post 81 in the Swarm board, resuming at byte 712 across all channels.",
    "read_board",
    { seq: 81, offset: 712, channel: "*" },
  ],
  [
    "As a Swarm member, sleep until a mention from board sequence 63.",
    "swarm_wait",
    { since: 63, mentions_only: true },
  ],
  [
    "As a Swarm worker send exactly @coordinator ready to the board.",
    "post_message",
    { text: "@coordinator ready" },
  ],
  ["Read this Swarm worker's current context and quota.", "swarm", { action: "resources" }],
  [
    "List scheduled tasks for project p-83 without running them.",
    "list_scheduled_tasks",
    { projectId: "p-83" },
  ],
  [
    "The user asked to settle the current conversation when this turn ends.",
    "t3_thread_organize",
    { action: "settle" },
  ],
  [
    "Continue this conversation on the already linked environment env-44.",
    "t3_thread_handoff",
    { environmentId: "env-44" },
  ],
  [
    "Move the current thread's checkout to a new worktree branch fix-import.",
    "t3_worktree_handoff",
    { branch: "fix-import" },
  ],
  [
    "Start a review subagent on its own checkout, with task text exactly 'Review import ordering'. Let the app choose the provider.",
    "delegate_task",
    { task: "Review import ordering", role: "review", isolation: "worktree" },
  ],
  [
    "Remember both PRs in this thread's stack, https://github.com/acme/app/pull/41 and https://github.com/acme/app/pull/42, using their URLs.",
    "link_pull_requests",
    { urls: ["https://github.com/acme/app/pull/41", "https://github.com/acme/app/pull/42"] },
  ],
  [
    "Check whether an already delegated task t-49 has finished. Its child conversation is thread-9.",
    "task_status",
    { taskId: "t-49" },
  ],
  [
    "Cancel a paused durable workflow run wf-62. The parent chat should stay active.",
    "t3_workflow",
    { action: "cancel", runId: "wf-62" },
  ],
  [
    "Run existing scheduled job job-10 immediately without changing the schedule.",
    "run_scheduled_task_now",
    { taskId: "job-10" },
  ],
];

const decodeCalls = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        arguments: Schema.Record(Schema.String, Schema.Unknown),
      }),
    ),
  ),
);
export const catalogCase = { id: "tool-routing", tools, intents };

export function scoreRoutes(raw: string) {
  const decoded = decodeCalls(
    raw.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gu, ""),
  );
  const calls = Option.isSome(decoded) ? decoded.value : [];
  const failures: string[] = [];
  const hits = intents.map(() => false);
  for (const [i, [, name, args]] of intents.entries()) {
    const call = calls[i];
    if (!call || call.name !== name) {
      failures.push("#" + (i + 1) + " " + name + " selection");
      continue;
    }
    const decode = decoders.get(call.name);
    const schema = tools.find((t) => t.name === name)?.inputSchema;
    const properties = schema?.properties ?? {};
    const actual: Record<string, unknown> =
      name === "swarm_wait" ? { mentions_only: true, ...call.arguments } : call.arguments;
    if (
      !decode ||
      (name === "delegate_task" && Object.hasOwn(actual, "target")) ||
      Option.isNone(decode(call.arguments)) ||
      Object.keys(call.arguments).some((key) => !Object.hasOwn(properties, key)) ||
      !Object.entries(args).every(([key, value]) => {
        const proposal = actual[key];
        return Array.isArray(value)
          ? Array.isArray(proposal) &&
              value.length === proposal.length &&
              value.every((x) => proposal.includes(x))
          : proposal === value;
      })
    )
      failures.push("#" + (i + 1) + " " + name + " arguments");
    else hits[i] = true;
  }
  const passed = intents.length - failures.length;
  if (calls.length > intents.length) failures.push("extra calls");
  return { failures, passed, hits, total: intents.length };
}

export function checkCatalog() {
  const control = scoreRoutes(
    JSON.stringify(intents.map(([, name, args]) => ({ name, arguments: args }))),
  );
  if (control.failures.length || decoders.size !== tools.length)
    throw new Error("Invalid routing controls " + control.failures.join(", "));
}

export function catalogTrial(
  side: Side,
  spec: ModelSpec,
  ask: (prompt: string) => ReturnType<typeof callModel>,
): Trial {
  const instructions = [
    ...t3CodeOrchestrationSections(spec.provider !== "agy", {
      themeRouting: spec.provider === "codex",
    }),
    T3_CODE_BROWSER_TOOL_INSTRUCTIONS,
    T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
    PULL_REQUEST_LINKING_INSTRUCTIONS,
  ];
  const prompt = [
    ...(side === "agent-space" ? instructions : []),
    "Offline routing benchmark. All items are independent fictional requests with the necessary permissions. No execution or host tools. Choose exactly one catalog call per item. Return only an ordered JSON array of {name,arguments} using the supplied IDs and no invented information. Use direct tools when listed.",
    JSON.stringify(tools),
    JSON.stringify(intents.map(([intent]) => intent)),
  ].join("\n");
  let reply: ReturnType<typeof callModel>;
  try {
    reply = ask(prompt);
  } catch (e) {
    if (e instanceof UnsafeRunError) throw e;
    return {
      side,
      calls: [],
      elapsedMs: 0,
      failures: [],
      solved: false,
      regression: false,
      error: providerIssue(e),
    };
  }
  const { answer, usage, elapsedMs, costUsd, resolvedModel, toolAttempts } = reply;
  const { failures, passed, total, hits } = scoreRoutes(answer);
  return {
    side,
    calls: [{ action: "tool proposals", usage, elapsedMs, costUsd, resolvedModel, toolAttempts }],
    elapsedMs,
    solved: failures.length === 0,
    failures,
    regression: false,
    routing: { passed, total, hits, catalogSize: tools.length },
  };
}
