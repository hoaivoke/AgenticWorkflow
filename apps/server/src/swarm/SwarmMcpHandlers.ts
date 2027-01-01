import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { type PmError } from "@t3tools/contracts/pm";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { PipelineService } from "../pipelines/PipelineService.ts";
import { SwarmToolkit } from "./SwarmMcpTools.ts";
import { SwarmService } from "./SwarmService.ts";

const toFailure = (error: PmError) =>
  new OrchestratorMcpFailure({
    code:
      error.code === "disabled"
        ? "capability_denied"
        : error.code === "unavailable"
          ? "orchestration_error"
          : "invalid_request",
    message: error.message,
  });

const asCaller = Effect.fn("SwarmMcp.asCaller")(function* <A, R = never>(
  run: (service: SwarmService["Service"], threadId: string) => Effect.Effect<A, PmError, R>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const caller = yield* McpInvocationContext.requireThreadScope(scope, "Swarm tools");
  const service = yield* SwarmService;
  return yield* run(service, caller.thread.threadId).pipe(Effect.mapError(toFailure));
});

export const layer = McpToolAccess.toLayer(SwarmToolkit, {
  swarm: McpToolAccess.startsThreads(
    () => ({}),
    ({ next_action, ...input }, { runtimeMode, interactionMode, linkOrigin }) =>
      asCaller((service, threadId) =>
        service.swarmAction(
          threadId,
          { runtimeMode, interactionMode, linkOrigin },
          { ...input, nextAction: next_action },
        ),
      ),
    "stamped",
  ),
  post_message: McpToolAccess.actsAsCaller((input) =>
    asCaller((service, threadId) => service.postMessage(threadId, input)),
  ),
  read_board: McpToolAccess.reads((input) =>
    asCaller((service, threadId) => service.readBoard(threadId, input)),
  ),
  swarm_wait: McpToolAccess.actsAsCaller(({ mentions_only, ...input }) =>
    asCaller((service, threadId) =>
      service.swarmWait(threadId, { ...input, mentionsOnly: mentions_only }),
    ),
  ),
  // pipelines: runs shell commands and dev servers, so only a caller with the broadest access may use it.
  pm_verify_app: McpToolAccess.writesOwnerWork(
    "run app verification commands",
    ({ target_kind, cwd, commands, start_command, url, routes, run_folder }) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const caller = yield* McpInvocationContext.requireThreadScope(scope, "pm_verify_app");
        const threads = yield* ThreadManagement.ThreadManagementService;
        const shell = yield* threads.getThreadShell(caller.thread.threadId).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("pm_verify_app could not read caller thread", cause),
          ),
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Could not read caller thread.",
              }),
          ),
        );
        if (shell === null) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Caller thread not found.",
          });
        }
        const pipelines = yield* PipelineService;
        const root = yield* pipelines.workspaceRootFor(shell.projectId);
        if (root === null) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "This project has no workspace root on disk.",
          });
        }
        // A worktree caller verifies its own tree; the run folder may live under the project root.
        const report = yield* pipelines.verifyApp({
          workspaceRoot: shell.worktreePath ?? root,
          extraRoots: [root],
          targetKind: target_kind ?? "web_app",
          cwd,
          commands,
          startCommand: start_command,
          url,
          routes,
          runFolder: run_folder,
        });
        const lines = [
          report.summary,
          ...report.checks.map(
            (check) =>
              `- check \`${check.command}\`: exit ${check.exitCode} (${check.durationMs}ms)${check.summary && !check.passed ? `\n  ${check.summary}` : ""}`,
          ),
          ...report.routesChecked.map(
            (route) => `- route \`${route.route}\`: HTTP ${route.status} (${route.latencyMs}ms)`,
          ),
          ...report.a11yIssues.map(
            (issue) =>
              `- a11y [${issue.severity}] ${issue.route} (${issue.rule}): ${issue.message}`,
          ),
          ...report.consoleErrors.map((err) => `- console: ${err}`),
        ];
        return { result: lines.join("\n") };
      }),
  ),
});
