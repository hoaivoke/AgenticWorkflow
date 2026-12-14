import { CONFIG_DIR, RUNS_DIR } from "./load.ts";
import { resolveRole, type ProviderSnapshot } from "./router.ts";
import { BUILTIN_ROLES } from "./builtin/roles.ts";
import type { PipelineConfig, Role, Stage, Tier } from "./schema.ts";

const stageRole = (stage: Stage) => stage.role ?? "gatekeeper";

/** Who follows a rendered pipeline: a PM (`pm_*` tools) or a Swarm coordinator (`swarm` tool). */
export type PipelineAudience = "pm" | "swarm";

/** One line per pipeline, for choosing one. */
export function renderPipelineList(
  config: PipelineConfig,
  problems: ReadonlyArray<string> = [],
  audience: PipelineAudience = "pm",
): string {
  const lines = [...config.pipelines.values()].map((pipeline) => {
    const source = config.sources.get(`pipeline:${pipeline.name}`);
    const from = source === undefined || source === "built-in" ? "" : ` [${source}]`;
    return `- ${pipeline.name}${from}: ${pipeline.description} Use when: ${pipeline.when} Stages: ${pipeline.stages.map((stage) => stage.id).join(" → ")}.`;
  });
  return [
    audience === "pm"
      ? "Pipelines (call pm_pipelines with a name for its full plan):"
      : 'Pipelines (call swarm with action "pipelines" and a pipeline name for its full plan):',
    ...lines,
    ...renderProblems(problems),
  ].join("\n");
}

const renderProblems = (problems: ReadonlyArray<string>) =>
  problems.length === 0
    ? []
    : [
        "",
        `Ignored config (tell the user if they wrote it):`,
        ...problems.map((problem) => `- ${problem}`),
      ];

/** A pipeline as a numbered checklist the PM can follow and copy into work item steps. */
export function renderPipeline(
  config: PipelineConfig,
  name: string,
  problems: ReadonlyArray<string> = [],
  audience: PipelineAudience = "pm",
): string | undefined {
  const pipeline = config.pipelines.get(name);
  if (pipeline === undefined) return undefined;
  const stageLines = pipeline.stages.map((stage, index) => {
    const role = config.roles.get(stageRole(stage));
    const details: Array<string> = [];
    if (stage.reads !== undefined) details.push(`reads ${stage.reads.join(", ")}`);
    if (stage.produces !== undefined) details.push(`produces ${stage.produces.join(", ")}`);
    if (stage.run !== undefined)
      details.push(`runs: ${stage.run.map((command) => `\`${command}\``).join(", ")}`);
    if (stage.foreach === "each-task") details.push("one worker per task card");
    if (stage.parallel !== undefined) details.push(`up to ${stage.parallel} workers at once`);
    if (stage.workspace === "worktree") details.push("each worker in its own worktree");
    if (stage.differentProviderFrom !== undefined)
      details.push(
        audience === "pm"
          ? `pass avoid_provider_of with the thread of stage ${stage.differentProviderFrom}`
          : `use a different vendor from stage ${stage.differentProviderFrom}`,
      );
    if (stage.skipWhen !== undefined) details.push(`skip when ${stage.skipWhen}`);
    if (stage.onFail !== undefined) details.push(`on failure, back to ${stage.onFail}`);
    if (stage.approval === true) details.push("ask the user to approve before moving on");
    return [
      `${index + 1}. ${stage.id}: role ${stageRole(stage)} (${role?.tier ?? "?"} tier). ${stage.goal}`,
      ...(details.length === 0 ? [] : [`   ${details.join("; ")}.`]),
    ].join("\n");
  });
  const loopRule = `A failed card or onFail loop goes back to its stage with the failure attached. After ${pipeline.escalateAfter ?? 2} failed attempts, start the next attempt with escalate: 1 (one tier up)${pipeline.replanAfter === undefined ? "" : `; after ${pipeline.replanAfter} failed cycles, stop looping and ask the user whether to replan, cut scope, or stop. Never start another cycle on your own`}.`;
  const trimRule =
    "Explain any skipped or merged optional stages. Keep required artifacts, independent reviews, checks and approvals.";
  const rules =
    audience === "pm"
      ? [
          `Run folder: ${RUNS_DIR}/<short-run-name>/ under the project root. Create it, give every worker its absolute path, and keep ${RUNS_DIR}/ out of git.`,
          trimRule,
          `Start each stage's workers with pm_worker_start, pipeline: "${pipeline.name}" and role set to the stage's role (never pin a single vendor unless the user asked). Tier routing picks from available accounts across vendors and skips accounts at their usage limit. Put the stage goal, why it matters, artifact paths and the task card in the brief.`,
          "If a worker pauses at a usage limit, do not halt the pipeline while another provider has usage: start a fresh worker with the same `role`, `pipeline` and brief (plus any partial progress), then resolve the paused worker.",
          "For gatekeeper stages, call `pm_run_gates` or `pm_verify_app` yourself instead of starting a worker.",
          loopRule,
          "Never let a worker review or QA its own work. Read gates.json, verify-report.md, review.md and validated.json yourself; do not take a worker's word that checks passed.",
        ]
      : [
          `Use ${RUNS_DIR}/<short-run-name>/ under the project root. Have a writer create it, share the absolute path with workers that need it and keep ${RUNS_DIR}/ out of git.`,
          `${trimRule} Delegate all coding and reviews.`,
          'Use `swarm` action "add" with the stage role. Give each worker only its task, relevant artifacts and acceptance criteria. Start fresh reviewers and verifiers without `fork`. Parallel writers get `workspace: "worktree"`.',
          'For gatekeeper stages, run `swarm` action "gates" or `pm_verify_app` when permitted. Report blocked checks.',
          "Usage limits are handled for you: a worker that hits one is moved to another account and resumed, and you are told only if none is left.",
          loopRule,
          "Never let a worker review or QA its own work. Read gates.json, verify-report.md, review.md and validated.json yourself; do not take a worker's word that checks passed.",
        ];
  return [
    `Pipeline ${pipeline.name}: ${pipeline.description}`,
    "",
    ...stageLines,
    "",
    "Rules:",
    ...rules.map((rule) => `- ${rule}`),
    ...renderProblems(problems),
  ].join("\n");
}

/** Each role with the model it would run on right now. */
export function renderRoles(
  config: PipelineConfig,
  providers: ReadonlyArray<ProviderSnapshot>,
  limited: ReadonlyMap<string, string>,
  problems: ReadonlyArray<string> = [],
): string {
  const lines = [...config.roles.values()].map((role) => {
    const resolution = resolveRole({ config, role: role.name, providers, limited });
    const now = resolution.ok
      ? `${resolution.selection.instanceId}/${resolution.selection.model}${resolution.selection.options.length === 0 ? "" : ` (${resolution.selection.options.map((option) => `${option.id}=${String(option.value)}`).join(", ")})`}`
      : `none available (${resolution.reason})`;
    const source = config.sources.get(`role:${role.name}`);
    const from = source === undefined || source === "built-in" ? "" : ` [${source}]`;
    const description = BUILTIN_ROLES.find((entry) => entry === role)?.ordinary ?? role.description;
    return `- ${role.name}${from}: ${role.tier} tier${role.maxTier === undefined ? "" : `, up to ${role.maxTier}`}${role.access === "read-only" ? ", read-only" : ""}. ${description} Now: ${now}.`;
  });
  const limits =
    limited.size === 0
      ? []
      : [
          "",
          "At usage limits:",
          ...[...limited].map(([instance, until]) => `- ${instance} until ${until}`),
        ];
  const tierSummary = (["small", "mid", "frontier"] as const).map(
    (tier) =>
      `- ${tier}: ${config.tiers[tier].map((candidate) => `${candidate.provider}/${candidate.model}`).join(" → ")}`,
  );
  return [
    `Roles (override any in ${CONFIG_DIR}/roles/<name>.yaml; tiers in ${CONFIG_DIR}/tiers.yaml; tier routing automatically fails over across vendors when an account hits a usage limit):`,
    ...lines,
    "",
    "Tiers (fallback order):",
    ...tierSummary,
    ...limits,
    ...renderProblems(problems),
  ].join("\n");
}

export const WORKER_RESOURCES =
  'For current quota, context or elapsed time, use `swarm` action "resources". If running low, report verified progress and remaining work.';

export const SCHEDULED_WORKER_HEADING = "Scheduled worker:";

/**
 * What a worker schedule posts into its PM's thread on each run. The PM starts the worker
 * itself, so the role picks a model from the accounts and limits of that moment.
 */
export function renderScheduledWorkerPrompt(
  title: string,
  startArguments: Readonly<Record<string, unknown>>,
): string {
  return [
    `${SCHEDULED_WORKER_HEADING} ${title}`,
    "",
    "A schedule you created with pm_worker_schedule just ran. Call pm_worker_start with exactly these arguments, then end your turn:",
    "",
    "```json",
    JSON.stringify(startArguments, null, 2),
    "```",
    "",
    "If webhook data follows below, add what the worker needs from it to the brief.",
    "If the work item is done or the user no longer wants this, do not start the worker: delete this schedule with delete_scheduled_task (list_scheduled_tasks shows its id) and tell the user in one line.",
  ].join("\n");
}

export interface ResolvedRoleHarness {
  readonly skills?: ReadonlyArray<{ readonly name: string; readonly path?: string }>;
  readonly contextFiles?: ReadonlyArray<string>;
}

const ORDINARY_CODING_ROLES = new Set(["builder", "ui-builder"]);

export const BUG_REPRO_GUIDANCE =
  "For bug fixes only: run the smallest safe check that reproduces the bug before editing, rerun that same check after, and report observed evidence (or why reproduction was blocked) without inventing results. Keep temporary repros out unless a permanent test is warranted; skip this for non-bug work.";

export function workerGuidance(
  tier: Tier,
  pipeline: boolean,
  options?: { readonly bugRepro?: boolean },
): string {
  const base =
    pipeline || tier === "small"
      ? [
          "1. Identify the acceptance criteria, constraints and required outputs.",
          "2. Inspect relevant sources and complete the assignment within scope.",
          "3. Check each criterion. Report evidence, gaps and blockers. Never claim an unrun check passed.",
        ].join("\n")
      : tier === "frontier"
        ? "Choose your approach. Verify the outcome against the acceptance criteria."
        : "Inspect the relevant sources and constraints, complete the task, then verify the acceptance criteria and report evidence or blockers.";
  return options?.bugRepro ? `${base}\n${BUG_REPRO_GUIDANCE}` : base;
}

/** Only built-in pipeline procedures can be elided. Project overrides own their entire contract. */
export function renderRoleBrief(
  role: Role,
  tier: Tier,
  harness?: ResolvedRoleHarness,
  pipeline = false,
): string {
  const builtin = BUILTIN_ROLES.find((entry) => entry === role);
  const ordinary = !pipeline && builtin !== undefined;
  const lines = [`## Your role: ${role.name} (${tier} tier)`];
  if (role.access === "read-only" || (ordinary && role.name === "qa")) {
    lines.push(
      pipeline
        ? "You are read-only except for your assigned outputs in the run folder."
        : "You are read-only. Do not edit project files.",
    );
  }
  if (ordinary) {
    lines.push(builtin.ordinary);
  } else {
    lines.push(role.description, role.instructions);
    if (role.outputContract) lines.push(`Output contract: ${role.outputContract}`);
  }
  if (role.toolkits?.length)
    lines.push(`Suggested tools within your permissions: ${role.toolkits.join(", ")}.`);
  lines.push(
    workerGuidance(tier, pipeline, {
      bugRepro: ordinary && ORDINARY_CODING_ROLES.has(role.name),
    }),
  );
  if (harness?.contextFiles?.length)
    lines.push(`Project references: ${harness.contextFiles.join(", ")}.`);
  const skills = harness?.skills ?? [];
  const required = new Set(builtin ? [] : role.skills?.map((name) => name.trim()));
  const optionalRefs: string[] = [];
  const requiredRefs: string[] = [];
  for (const { name, path } of skills) {
    const refs = required.delete(name) ? requiredRefs : optionalRefs;
    refs.push(path ?? name);
  }
  if (requiredRefs.length) lines.push(`Apply project-required skills: ${requiredRefs.join(", ")}.`);
  if (required.size)
    lines.push("A required project skill was unavailable. Flag it in your report.");
  if (optionalRefs.length) lines.push(`Skills on demand: ${optionalRefs.join(", ")}.`);
  if (skills.some((skill) => !skill.path))
    lines.push('Look up catalog entries with `swarm` action "skill" and `name`.');
  return lines.join("\n");
}
