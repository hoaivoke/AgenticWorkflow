// pipelines: glue between PM threads and the role router. Kept out of PmService so the PM3code
// files stay close to their upstream.
import {
  ModelSelection,
  PmError,
  ProviderInstanceId,
  ThreadId,
  type ModelSelection as ModelSelectionType,
  type OrchestrationV2ThreadShell,
  type ScheduledTaskUpsertSchedule,
} from "@t3tools/contracts";
import {
  detectModelFamily,
  renderPipeline,
  renderPipelineList,
  renderRoleBrief,
  renderRoles,
  renderScheduledWorkerPrompt,
  resolveRole,
  selectedTier,
  usageWindowScope,
  workerGuidance,
  type ModelFamily,
  type ProviderSnapshot,
} from "@t3tools/pipelines";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { PmStore } from "../pm/PmStore.ts";
import { PipelineService } from "./PipelineService.ts";

const invalid = (message: string) => new PmError({ code: "invalid_request", message });
const unavailable = (message: string) => () => new PmError({ code: "unavailable", message });

const decodeSelection = Schema.decodeUnknownSync(ModelSelection);

const shellOf = Effect.fn("PmRouting.shellOf")(function* (threadId: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return yield* threads
    .getThreadShell(ThreadId.make(threadId))
    .pipe(Effect.mapError(unavailable(`Could not read thread ${threadId}.`)));
});

/** A worker can hit a bucket limit before the next registry refresh. Keep that limit local to
 * this routing decision, including the just-stopped worker even if it has no reset time yet. */
export const limitedAccountsFor = Effect.fn("PmRouting.limitedAccountsFor")(function* (
  threadIds: Iterable<string>,
  providers: ReadonlyArray<ProviderSnapshot>,
  stopped?: OrchestrationV2ThreadShell,
) {
  const pipelines = yield* PipelineService;
  const now = yield* DateTime.now;
  const limited = new Map(yield* pipelines.limitedProviders);
  const accounts = new Map(providers.map((p) => [p.instanceId, p]));
  for (const threadId of threadIds) {
    const shell =
      threadId === stopped?.id
        ? stopped
        : yield* shellOf(threadId).pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.lastErrorClass !== "usage_limit") continue;
    const reset = shell.usageLimitResetAt;
    const resetAt = reset == null ? undefined : DateTime.makeUnsafe(reset);
    if (
      shell !== stopped &&
      (resetAt === undefined || DateTime.isLessThanOrEqualTo(resetAt, now))
    ) {
      continue;
    }
    const { instanceId, model } = shell.modelSelection;
    const provider = accounts.get(instanceId);
    const windows = provider?.usageWindows ?? [];
    const scoped = windows.filter((window) => usageWindowScope(window)?.(model));
    const accountWide = windows.filter((window) => usageWindowScope(window) === undefined);
    // The error does not say which limit it hit. Blame the model's bucket only when the account has
    // no account-wide limit, or that bucket is visibly spent while every account-wide one is not.
    const bucketOnly =
      scoped.length > 0 &&
      (accountWide.length === 0 ||
        (scoped.some((window) => window.remainingPercent <= 0) &&
          accountWide.every((window) => window.remainingPercent > 0)));
    if (provider && bucketOnly) {
      accounts.set(instanceId, {
        ...provider,
        usageWindows: windows.map((window) =>
          usageWindowScope(window)?.(model)
            ? { ...window, remainingPercent: 0, resetsAt: reset ?? window.resetsAt }
            : window,
        ),
      });
      continue;
    }
    const iso = resetAt === undefined ? "usage limit resets" : DateTime.formatIso(resetAt);
    const known = limited.get(instanceId);
    if (known === undefined || known === "usage limit resets" || iso > known) {
      limited.set(instanceId, iso);
    }
  }
  return { limited, providers: [...accounts.values()] };
});

const limitedAccounts = Effect.fn("PmRouting.limitedAccounts")(function* (
  pm: string,
  providers: ReadonlyArray<ProviderSnapshot>,
) {
  const store = yield* PmStore;
  const workers = yield* store
    .listWorkers(pm)
    .pipe(Effect.mapError(unavailable("Could not list workers.")));
  return yield* limitedAccountsFor(
    workers.map((worker) => worker.workerThreadId),
    providers,
  );
});

const projectOf = Effect.fn("PmRouting.projectOf")(function* (pm: string) {
  const shell = yield* shellOf(pm);
  if (shell === null) return yield* invalid(`Thread ${pm} is gone.`);
  return shell;
});

export interface RouteWorkerInput {
  readonly pm: string;
  readonly role?: string | undefined;
  readonly pipeline?: string | undefined;
  readonly escalate?: number | undefined;
  /** Threads whose vendor this worker should not share (the work it reviews). */
  readonly avoidProviderOf?: ReadonlyArray<string> | undefined;
  /** A model the PM chose itself; the role still shapes the brief. */
  readonly modelSelection?: ModelSelectionType | undefined;
}

export interface RoutedWorker {
  readonly modelSelection: ModelSelectionType;
  /** Role instructions that go above the PM's brief. */
  readonly preamble: string;
  /** One line for the PM: which model and why. */
  readonly summary: string;
}

/** Pick a worker's model from its role, the user's accounts and their usage limits. */
export const routeWorker = Effect.fn("PmRouting.routeWorker")(function* (input: RouteWorkerInput) {
  const pipelines = yield* PipelineService;
  const pmShell = yield* projectOf(input.pm);
  const { config, problems, root } = yield* pipelines.configFor(pmShell.projectId);
  const providers = yield* pipelines.providers;
  if (input.role === undefined) {
    if (input.pipeline !== undefined) return yield* invalid("Pass a stage role with pipeline.");
    const modelSelection = input.modelSelection ?? pmShell.modelSelection;
    return {
      modelSelection,
      preamble: workerGuidance(selectedTier(config, providers, modelSelection, "mid"), false, {
        bugRepro: true,
      }),
      summary: "",
    } satisfies RoutedWorker;
  }
  const role = config.roles.get(input.role);
  if (role === undefined) {
    return yield* invalid(
      `There is no role "${input.role}". Roles: ${[...config.roles.keys()].join(", ")}.`,
    );
  }
  const problemNote = problems.length === 0 ? "" : ` Ignored config: ${problems.join(" ")}`;

  if (input.pipeline !== undefined && !config.pipelines.has(input.pipeline)) {
    return yield* invalid(`Unknown pipeline "${input.pipeline}".`);
  }
  const preamble = Effect.fn("PmRouting.preamble")(function* (
    selection: ModelSelectionType,
    tier: typeof role.tier,
  ) {
    const modelFamily =
      detectModelFamily(selection.model) ??
      detectModelFamily(driverOf(providers, selection.instanceId) ?? selection.instanceId);
    const harness = yield* pipelines.resolveHarness(role, root, {
      skillCatalog: config.skills,
      modelFamily,
    });
    return renderRoleBrief(role, tier, harness, input.pipeline !== undefined);
  });
  if (input.modelSelection !== undefined) {
    const tier = selectedTier(config, providers, input.modelSelection, role.tier);
    return {
      modelSelection: input.modelSelection,
      preamble: yield* preamble(input.modelSelection, tier),
      summary: `Role ${role.name} on ${input.modelSelection.instanceId}/${input.modelSelection.model}, the model you chose.${problemNote}`,
    } satisfies RoutedWorker;
  }

  const available = yield* limitedAccounts(input.pm, providers);
  const avoidDrivers: Array<string> = [];
  const avoidFamilies: Array<ModelFamily> = [];
  for (const thread of input.avoidProviderOf ?? []) {
    const shell = yield* shellOf(thread).pipe(Effect.orElseSucceed(() => null));
    if (shell === null) continue;
    const driver = driverOf(providers, shell.modelSelection.instanceId);
    if (driver !== undefined) avoidDrivers.push(driver);
    const family =
      detectModelFamily(shell.modelSelection.model) ??
      detectModelFamily(driver ?? shell.modelSelection.instanceId);
    if (family !== null) avoidFamilies.push(family);
  }

  const resolution = resolveRole({
    config,
    role: role.name,
    ...available,
    escalate: input.escalate,
    avoidDrivers,
    avoidFamilies,
  });
  if (!resolution.ok) {
    return yield* invalid(
      `${resolution.reason} ${resolution.tried.join(" ")} Ask the user to sign in to another provider, wait for a limit to reset, or set modelSelection yourself.`,
    );
  }
  const selection = resolution.selection;
  const modelSelection = decodeSelection({
    instanceId: ProviderInstanceId.make(selection.instanceId),
    model: selection.model,
    ...(selection.options.length === 0 ? {} : { options: selection.options }),
  });
  const effort = selection.options
    .map((option) => `${option.id}=${String(option.value)}`)
    .join(", ");
  return {
    modelSelection,
    preamble: yield* preamble(modelSelection, resolution.tier),
    summary: `Role ${role.name} on ${selection.instanceId}/${selection.model}${effort === "" ? "" : ` (${effort})`}, ${resolution.tier} tier.${resolution.notes.length === 0 ? "" : ` ${resolution.notes.join(" ")}`}${problemNote}`,
  } satisfies RoutedWorker;
});

const driverOf = (providers: ReadonlyArray<ProviderSnapshot>, instanceId: string) =>
  providers.find((provider) => provider.instanceId === instanceId)?.driver;

/** `pm_pipelines`: the list, or one pipeline's plan. */
export const pipelinesText = Effect.fn("PmRouting.pipelinesText")(function* (
  pm: string,
  name: string | undefined,
) {
  const pipelines = yield* PipelineService;
  const shell = yield* projectOf(pm);
  const { config, problems } = yield* pipelines.configFor(shell.projectId);
  if (name === undefined) return renderPipelineList(config, problems);
  const text = renderPipeline(config, name, problems);
  if (text === undefined) {
    return yield* invalid(
      `There is no pipeline "${name}". Pipelines: ${[...config.pipelines.keys()].join(", ")}.`,
    );
  }
  return text;
});

/** `pm_roles`: every role and the model it would get right now. */
export const rolesText = Effect.fn("PmRouting.rolesText")(function* (pm: string) {
  const pipelines = yield* PipelineService;
  const shell = yield* projectOf(pm);
  const { config, problems } = yield* pipelines.configFor(shell.projectId);
  const { providers, limited } = yield* limitedAccounts(pm, yield* pipelines.providers);
  return renderRoles(config, providers, limited, problems);
});

/** `pm_run_gates`: execute deterministic check commands without spending an LLM turn. */
export const runGatesText = Effect.fn("PmRouting.runGatesText")(function* (input: {
  readonly pm: string;
  readonly commands?: ReadonlyArray<string> | undefined;
  readonly stage?: string | undefined;
  readonly pipeline?: string | undefined;
  readonly cwd?: string | undefined;
  readonly runFolder?: string | undefined;
}) {
  const pipelines = yield* PipelineService;
  const shell = yield* projectOf(input.pm);
  const { config, root } = yield* pipelines.configFor(shell.projectId);
  if (root === null) {
    return yield* invalid("This project has no workspace root on disk.");
  }
  let commands = input.commands ?? [];
  if (commands.length === 0 && input.pipeline) {
    const pipeline = config.pipelines.get(input.pipeline);
    if (pipeline === undefined) {
      return yield* invalid(`There is no pipeline "${input.pipeline}".`);
    }
    const stageId = input.stage ?? "gates";
    const stage = pipeline.stages.find((candidate) => candidate.id === stageId);
    commands = stage?.run ?? [];
  }
  if (commands.length === 0) {
    return yield* invalid(
      "Pass `commands` (non-empty array) or a `pipeline` whose `gates` stage defines `run` commands.",
    );
  }
  const outcome = yield* pipelines.runGates({
    commands,
    workspaceRoot: shell.worktreePath ?? root,
    extraRoots: [root],
    cwd: input.cwd,
    runFolder: input.runFolder,
  });
  return outcome.report;
});

export interface ScheduleWorkerInput {
  readonly pm: string;
  readonly title: string;
  /** What `pm_worker_start` gets on each run, minus the schedule. */
  readonly startArguments: Readonly<Record<string, unknown>> & {
    readonly role?: string | undefined;
    readonly pipeline?: string | undefined;
  };
  readonly schedule: ScheduledTaskUpsertSchedule;
  readonly enabled?: boolean | undefined;
}

const scheduleFailureCode = (code: string) =>
  code === "invalid_request" || code === "target_required"
    ? ("invalid_request" as const)
    : code === "capability_denied" ||
        code === "runtime_mode_escalation_denied" ||
        code === "interaction_mode_escalation_denied"
      ? ("conflict" as const)
      : ("unavailable" as const);

/**
 * `pm_worker_schedule`: a T3 scheduled task bound to the PM's own thread. Each run asks the PM to
 * start the worker, so it becomes a normal worker that reports back, and its role picks the model
 * at run time. Pausing, listing and deleting stay T3's own tools and Settings page.
 */
export const scheduleWorker = Effect.fn("PmRouting.scheduleWorker")(function* (
  input: ScheduleWorkerInput,
) {
  const { role, pipeline } = input.startArguments;
  if (role !== undefined || pipeline !== undefined) {
    const pipelines = yield* PipelineService;
    const shell = yield* projectOf(input.pm);
    const { config } = yield* pipelines.configFor(shell.projectId);
    if (role === undefined) return yield* invalid("Pass a stage role with pipeline.");
    if (pipeline !== undefined && !config.pipelines.has(pipeline))
      return yield* invalid(`Unknown pipeline "${pipeline}".`);
    if (!config.roles.has(role)) {
      return yield* invalid(
        `There is no role "${role}". Roles: ${[...config.roles.keys()].join(", ")}.`,
      );
    }
  }
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const orchestrator = yield* OrchestratorMcpService.OrchestratorMcpService;
  const task = yield* orchestrator
    .scheduleTask(scope, {
      title: `Worker: ${input.title}`,
      prompt: renderScheduledWorkerPrompt(input.title, input.startArguments),
      schedule: input.schedule,
      bindToCurrentThread: true,
      ...(input.enabled === undefined ? {} : { enabled: input.enabled }),
    })
    .pipe(
      Effect.mapError(
        (failure) =>
          new PmError({ code: scheduleFailureCode(failure.code), message: failure.message }),
      ),
    );
  const when =
    task.webhookUrl !== undefined
      ? `It runs when ${task.webhookUrl} receives a request.`
      : task.nextRunAt === null
        ? "It has no next run time."
        : `Next run: ${task.nextRunAt}.`;
  return `Scheduled worker "${input.title}" as task ${task.scheduledTaskId}${task.enabled ? "" : " (paused)"}. ${when} Each run posts a "Scheduled worker" message here; start the worker it names. Pause with schedule_task { scheduledTaskId, enabled: false }, remove with delete_scheduled_task.`;
});
