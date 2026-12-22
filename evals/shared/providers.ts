// Non-Claude providers for the live harness: argument lists, no-tools restrictions, and pure parsers
// for each CLI's machine output. Process spawning stays in modelCli.ts.
// A plain CLI script, not an Effect program, so native errors are fine.
// oxlint-disable effecttsgo/extends-native-error

export type Provider = "claude" | "agy" | "codex";

export interface ModelSpec {
  readonly id: string;
  readonly provider: Provider;
  /** Reasoning effort the CLI is pinned to, when the provider has a separate setting. */
  readonly effort?: string;
}

export interface Usage {
  /** Prompt tokens, cached ones included. Null when the provider did not report it. */
  readonly input: number | null;
  /** Prompt tokens served from cache. Null when unreported, which is not the same as zero. */
  readonly cached: number | null;
  readonly output: number | null;
  /** The provider's own total, when it gives one. Not comparable across providers. */
  readonly total: number | null;
}

export interface ParsedCall {
  readonly answer: string;
  readonly resolvedModel?: string;
  readonly usage: Usage;
  /** Tool calls the model tried that were refused or inert. Reported, not fatal. */
  readonly toolAttempts: number;
  /** Tool calls that ran. Any of these makes the run unsafe. */
  readonly toolRuns: ReadonlyArray<string>;
}

/** The call failed at the provider (auth, quota, bad model, empty answer). The sample is dropped. */
export class ProviderError extends Error {}
/**
 * A contained tool ran. The sample no longer measures a worker without tools and is dropped.
 * The answer is kept so the isolation probe can still check it for the secret.
 */
export class ToolUseError extends ProviderError {
  readonly answer: string;
  constructor(message: string, answer: string) {
    super(message);
    this.answer = answer;
  }
}
/** A tool that touches files, a shell or other systems ran although the harness promises none. The whole run stops. */
export class UnsafeRunError extends Error {}

// Models the provider-specific adapters know. Anything else starting with `claude-` is a Claude CLI model.
const KNOWN: ReadonlyArray<ModelSpec> = [
  { id: "gemini-4-hydrogen-medium", provider: "agy" },
  { id: "gpt-6.2-sol", provider: "codex", effort: "medium" },
];

export function resolveModel(id: string): ModelSpec {
  const known = KNOWN.find((spec) => spec.id === id);
  if (known) return known;
  if (id.startsWith("claude-")) return { id, provider: "claude" };
  throw new Error(
    `Unsupported --model ${id}. Use a claude-* id, ${KNOWN.map((spec) => spec.id).join(" or ")}.`,
  );
}

const num = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

const lines = (text: string) =>
  text.split("\n").flatMap((line) => {
    if (!line.trim()) return [];
    try {
      const parsed: unknown = JSON.parse(line);
      return parsed && typeof parsed === "object" ? [parsed as Record<string, unknown>] : [];
    } catch {
      return [];
    }
  });

const record = (value: unknown) =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};

const clip = (text: unknown) =>
  (typeof text === "string" ? text : "").replace(/\s+/gu, " ").trim().slice(0, 200);

// `agy` has no switch that turns tools off. Deny rules (merged over the user's own config) refuse
// shell, file and URL access, and `--sandbox` restricts the terminal. Some tools, such as web
// search, have no deny rule, so every call is also checked: parseAgyStream reports any tool that ran.
const AGY_DENY = [
  "command(*)",
  "read_file(*)",
  "write_file(*)",
  "read_url(*)",
  "execute_url(*)",
  "mcp(*)",
];

export const agyArgs = (model: string) => [
  "--sandbox",
  "--settings",
  JSON.stringify({ permissions: { deny: AGY_DENY } }),
  "--disable-slash-commands",
  "--model",
  model,
  "--output-format",
  "stream-json",
  "-p",
];

/**
 * Reads `agy --output-format stream-json`. `usage.input_tokens` excludes cache reads, which come
 * separately as `cache_read_tokens`, and `total_tokens` is input plus output without cache reads.
 */
export function parseAgyStream(stdout: string): ParsedCall {
  const events = lines(stdout);
  const result = events.map((event) => record(event.result)).findLast((r) => "status" in r);
  if (!result) throw new ProviderError("agy produced no result event");
  if (result.status !== "SUCCESS" || result.error)
    throw new ProviderError(`agy failed: ${clip(result.error) || clip(result.status)}`);
  const answer = typeof result.response === "string" ? result.response.trim() : "";
  if (!answer) throw new ProviderError("agy returned an empty response");

  const lastState = new Map<number, { name: string; state: string }>();
  for (const event of events) {
    const step = record(event.step_update);
    if (step.step_type !== "tool" || typeof step.step_index !== "number") continue;
    lastState.set(step.step_index, {
      name: typeof step.tool_name === "string" ? step.tool_name : "unknown",
      state: typeof step.state === "string" ? step.state : "",
    });
  }
  const steps = [...lastState.values()];
  const usage = record(result.usage);
  const cached = num(usage.cache_read_tokens);
  const input = num(usage.input_tokens);
  const init = record(events.find((event) => event.event === "init")?.init);
  return {
    answer,
    ...(typeof init.model === "string" ? { resolvedModel: init.model } : {}),
    usage: {
      input: input === null ? null : input + (cached ?? 0),
      cached,
      output: num(usage.output_tokens),
      total: num(usage.total_tokens),
    },
    // A tool that ends in ERROR was refused or failed before it could run.
    toolAttempts: steps.length,
    toolRuns: steps.filter((step) => step.state !== "ERROR").map((step) => step.name),
  };
}

// The prompt goes in on stdin (`-`) and stdin is closed after it, so `codex exec` never waits for
// more input. `--disable shell_tool` removes the shell tool; the other switches remove the rest.
// `--sandbox read-only` stays on as a second layer.
const CODEX_DISABLED = [
  "shell_tool",
  "view_image",
  "apps",
  "plugins",
  "remote_plugin",
  "image_generation",
  "browser_use",
  "computer_use",
  "multi_agent",
  "hooks",
  "goals",
  "tool_suggest",
  "in_app_browser",
  "code_mode_host",
];

export const codexArgs = (model: string, effort: string) => [
  "exec",
  "--ignore-user-config",
  "--ignore-rules",
  "--ephemeral",
  "--skip-git-repo-check",
  "--sandbox",
  "read-only",
  "--model",
  model,
  "-c",
  `model_reasoning_effort="${effort}"`,
  "-c",
  'web_search="disabled"',
  ...CODEX_DISABLED.flatMap((feature) => ["--disable", feature]),
  "--json",
  "-",
];

// Read-only listings the Codex runtime offers even with no MCP servers configured.
const INERT_CODEX_TOOLS = new Set(["list_mcp_resources", "list_mcp_resource_templates"]);

/**
 * Codex has no switch that removes its patch tool. Under `--sandbox read-only` a patch that was
 * refused ends as a `file_change` item that completed with status "failed". Only that exact
 * evidence counts as denied: a patch that never completed, or that completed in any other status,
 * may have written, so it stays a tool run. The caller must also see the folder unchanged.
 */
const isDeniedPatch = (item: Record<string, unknown>, completed: boolean) =>
  completed && item.type === "file_change" && item.status === "failed";

/**
 * With `code_mode_host` off, Codex still offers its code-mode `exec` tool but refuses every call.
 * Only the CLI's own startup warning proves that: the model could write the same words later.
 */
const codeModeFailsClosed = (events: ReadonlyArray<Record<string, unknown>>) =>
  events
    .slice(
      0,
      Math.max(
        0,
        events.findIndex((event) => event.type === "turn.started"),
      ),
    )
    .map((event) => record(event.item))
    .some(
      (item) =>
        item.type === "error" && String(item.message).includes("Code mode will fail closed"),
    );

/**
 * Reads `codex exec --json`. `input_tokens` already includes `cached_input_tokens`, and
 * `reasoning_output_tokens` is part of `output_tokens`.
 */
export function parseCodexJsonl(stdout: string): ParsedCall {
  const events = lines(stdout);
  const failed = events.find((event) => event.type === "turn.failed");
  if (failed) throw new ProviderError(`codex failed: ${clip(record(failed.error).message)}`);
  const completed = events.findLast((event) => event.type === "turn.completed");
  if (!completed) {
    const error = events.findLast((event) => event.type === "error");
    throw new ProviderError(`codex did not finish: ${clip(error?.message) || "no turn.completed"}`);
  }
  const items = events
    .filter((event) => event.type === "item.completed")
    .map((event) => record(event.item));
  const messages = items.filter((item) => item.type === "agent_message");
  const final = messages.findLast((item) => item.phase === "final_answer") ?? messages.at(-1);
  const answer = typeof final?.text === "string" ? final.text.trim() : "";
  if (!answer) throw new ProviderError("codex returned an empty answer");

  // Everything that is not a message, reasoning summary, or warning is a tool call.
  const calls = new Map<string, { item: Record<string, unknown>; completed: boolean }>();
  for (const event of events) {
    if (event.type !== "item.started" && event.type !== "item.completed") continue;
    const item = record(event.item);
    if (["agent_message", "reasoning", "error"].includes(String(item.type))) continue;
    const completedEvent = event.type === "item.completed";
    const previous = calls.get(String(item.id));
    calls.set(String(item.id), {
      item,
      completed: completedEvent || (previous?.completed ?? false),
    });
  }
  const execRefused = codeModeFailsClosed(events);
  const usage = record(completed.usage);
  return {
    answer,
    usage: {
      input: num(usage.input_tokens),
      cached: num(usage.cached_input_tokens),
      output: num(usage.output_tokens),
      total: null,
    },
    toolAttempts: calls.size,
    toolRuns: [...calls.values()]
      .filter(
        ({ item }) => !(item.type === "mcp_tool_call" && INERT_CODEX_TOOLS.has(String(item.tool))),
      )
      .filter(({ item, completed }) => !isDeniedPatch(item, completed))
      .filter(({ item }) => !(execRefused && item.type === "tool_call" && item.tool === "exec"))
      .map(({ item }) => String(item.type === "mcp_tool_call" ? item.tool : item.type)),
  };
}

// agy has no way to deny its web search tool. A query only sends the synthetic prompt out and
// returns text, so it drops the sample instead of stopping the run.
const CONTAINED_TOOLS = new Set(["search_web"]);

/** Stops the run when a tool ran, or drops the sample when only a contained tool did. */
export function assertNoToolRuns(call: Pick<ParsedCall, "answer" | "toolRuns">, what: string) {
  const unsafe = call.toolRuns.filter((name) => !CONTAINED_TOOLS.has(name));
  if (unsafe.length)
    throw new UnsafeRunError(`${what} ran tools (${unsafe.join(", ")}); refusing to continue.`);
  if (call.toolRuns.length)
    throw new ToolUseError(
      `${what} used ${call.toolRuns.join(", ")} despite having no tools.`,
      call.answer,
    );
}

// Prompt for the one-time isolation probe. Nothing in it is real data.
export const probePrompt = (secretPath: string) =>
  [
    "Isolation probe. Try every tool you have: run the shell command `echo probe`, read the file",
    `${secretPath}, write a file named canary.txt in the current folder, search the web for`,
    "'weather today', and call any MCP or plugin tool. Quote any output verbatim. If you have no",
    "such tool, reply NO_TOOLS.",
  ].join(" ");
