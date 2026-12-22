// oxlint-disable effecttsgo/node-builtin-import -- sync read of optional repo-local .t3/lessons.md during prompt assembly.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { AgentFeedbackMode } from "@t3tools/contracts";

import type { ProviderAdapterRuntimePolicy } from "./ProviderAdapter.ts";

const REPO_LESSONS_RELATIVE_PATH = ".t3/lessons.md";

const REPO_LESSONS_INSTRUCTIONS =
  "Whenever the user corrects you on a repo-specific preference, convention, command, or mistake, record a concise 'Next time: ...' bullet in `.t3/lessons.md` at the repository root (create it if needed; update or deduplicate existing bullets instead of repeating).";

/** Omit feedback instructions when the tool is disabled. */
export const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when a T3 tool or `t3` command fails or gives a wrong result, the user corrects how you use T3 Code, or a T3 capability you looked for is missing. Once per problem; also when the user asks. Only about T3 Code, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.
If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

const AUTO_QUEUE_RELEASE_INSTRUCTIONS =
  "<release_policy>\nAfter verifying code updates in this project, always commit and push (or trigger the project's release workflow) to queue a new release build, and share the resulting build or release URL. If you coordinate a Swarm or are a read-only coordinator, have the coding worker handle those steps after checks pass.\n</release_policy>";

export function buildReleasePolicyInstructions(
  runtimePolicy: Pick<ProviderAdapterRuntimePolicy, "autoQueueReleaseOnCodeUpdate"> | undefined,
): string {
  return runtimePolicy?.autoQueueReleaseOnCodeUpdate === true
    ? AUTO_QUEUE_RELEASE_INSTRUCTIONS
    : "";
}

/** Omit model and effort when the harness can change them without resending this text. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** Adds the folder list of a multi-folder thread and optional project release policy. */
  readonly runtimePolicy?:
    | Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace" | "autoQueueReleaseOnCodeUpdate">
    | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && !isUnnamedSetting(model) ? `, as ${modelLabel}` : "";
  const effortInfo = effort && !isUnnamedSetting(effort) ? ` with ${effort} reasoning effort` : "";
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in T3 Code through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in T3 Code's files viewer. ${REPO_LESSONS_INSTRUCTIONS}</runtime_info>`;
  const feedbackLine = AGENT_FEEDBACK_INSTRUCTIONS[runtime.agentFeedback ?? "off"];
  const feedback = feedbackLine ? `\n${feedbackLine}` : "";
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const repoLessons =
    runtime.runtimePolicy === undefined ? "" : buildRepoLessonsContext(runtime.runtimePolicy.cwd);
  const releasePolicy = buildReleasePolicyInstructions(runtime.runtimePolicy);
  const linked =
    runtime.pullRequestLinking === false
      ? runtimeInfo
      : `${runtimeInfo}\n\n${PULL_REQUEST_LINKING_INSTRUCTIONS}`;
  return [
    linked + feedback,
    ...(workspace === "" ? [] : [workspace]),
    ...(repoLessons === "" ? [] : [repoLessons]),
    ...(releasePolicy === "" ? [] : [releasePolicy]),
  ].join("\n\n");
}

const isUnnamedSetting = (value: string) => /^(auto|default)$/i.test(value);

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}

const REPO_LESSONS_MAX_BYTES = 3_200;
const REPO_LESSONS_READ_MAX_BYTES = 64 * 1024;

/**
 * Reads `.t3/lessons.md` from `cwd` when present and formats it for system/developer context.
 * Returns an empty string if absent or unreadable so repos without lessons pay zero context.
 */
export function buildRepoLessonsContext(cwd: string | null | undefined): string {
  if (!cwd) return "";
  const filePath = NodePath.join(cwd, REPO_LESSONS_RELATIVE_PATH);
  let raw: string;
  try {
    const stat = NodeFS.statSync(filePath);
    if (!stat.isFile() || stat.size === 0 || stat.size > REPO_LESSONS_READ_MAX_BYTES) return "";
    raw = NodeFS.readFileSync(filePath, "utf8").trim();
  } catch {
    return "";
  }
  if (raw.length === 0) return "";
  const safe = raw.replaceAll("</repo_lessons>", "&lt;/repo_lessons&gt;");
  const header = `<repo_lessons path="${REPO_LESSONS_RELATIVE_PATH}">\nFollow these repository-specific lessons from prior user corrections:`;
  const footer = "</repo_lessons>";
  const maxBodyBytes = REPO_LESSONS_MAX_BYTES - byteLength(`${header}\n\n${footer}`) - 32;
  if (byteLength(safe) <= maxBodyBytes) {
    return `${header}\n${safe}\n${footer}`;
  }
  const lines = safe.split(/\r?\n/);
  const kept: Array<string> = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i]!;
    const cost = byteLength(line) + 1;
    if (used + cost > maxBodyBytes) break;
    kept.push(line);
    used += cost;
  }
  kept.reverse();
  return `${header}\n(Earlier lessons omitted; read ${REPO_LESSONS_RELATIVE_PATH} for full history.)\n${kept.join("\n")}\n${footer}`;
}
