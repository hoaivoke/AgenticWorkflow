import type {
  PmPipelineDefinition,
  PmPipelineRole,
  PmPipelineStage,
  PmWorkspacePipelinesSnapshot,
} from "@t3tools/contracts";

export interface StageDraft extends PmPipelineStage {
  readonly key: string;
}

export interface PipelineDraft extends Omit<PmPipelineDefinition, "stages"> {
  readonly previousName: string | undefined;
  readonly stages: ReadonlyArray<StageDraft>;
}

export interface RoleDraft extends PmPipelineRole {
  readonly previousName: string | undefined;
}

let keyCounter = 0;
/** Keys for stages added in the editor; loaded stages are keyed by position so they stay stable. */
export function stageKey(): string {
  keyCounter += 1;
  return `new-${keyCounter}`;
}

export function pipelineToDraft(pipeline: PmPipelineDefinition): PipelineDraft {
  return {
    ...pipeline,
    previousName: pipeline.name,
    stages: pipeline.stages.map((stage, index) => ({ ...stage, key: `saved-${index}` })),
  };
}

export function roleToDraft(role: PmPipelineRole): RoleDraft {
  return { ...role, previousName: role.name };
}

const trimmed = (value: string | undefined) => {
  const text = value?.trim();
  return text ? text : undefined;
};

/** Drops empty optional fields so a saved YAML file only says what the user set. */
function compact<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, field]) =>
      Array.isArray(field) ? field.length > 0 : field !== undefined && field !== false,
    ),
  ) as T;
}

/** The pipeline to save, or null when its name or description is empty. */
export function draftToPipeline(draft: PipelineDraft): PmPipelineDefinition | null {
  const name = trimmed(draft.name);
  const description = trimmed(draft.description);
  if (!name || !description) return null;
  const { previousName: _previous, stages, ...rest } = draft;
  return compact({
    ...rest,
    name,
    description,
    when: trimmed(draft.when),
    stages: stages.map(({ key: _key, ...stage }, index) =>
      compact({
        ...stage,
        id: trimmed(stage.id) ?? `stage-${index + 1}`,
        role: trimmed(stage.role),
        goal: trimmed(stage.goal) ?? stage.id,
      }),
    ),
  });
}

/** The role to save, or null when its name or description is empty. */
export function draftToRole(draft: RoleDraft): PmPipelineRole | null {
  const name = trimmed(draft.name);
  const description = trimmed(draft.description);
  if (!name || !description) return null;
  // runInstructions is YAML-only: Studio never shows it, so sending the loaded copy would
  // overwrite newer YAML edits. Omitting it lets the server keep the latest value.
  const { previousName: _previous, runInstructions: _runInstructions, ...rest } = draft;
  return compact({ ...rest, name, description, instructions: trimmed(draft.instructions) });
}

/** Stage ids must be unique for `onFail` and `differentProviderFrom` to point at one stage. */
export function uniqueStageId(stages: ReadonlyArray<PmPipelineStage>, base: string): string {
  const taken = new Set(stages.map((stage) => stage.id));
  if (!taken.has(base)) return base;
  let index = 2;
  while (taken.has(`${base}-${index}`)) index += 1;
  return `${base}-${index}`;
}

export function moveItem<T>(items: ReadonlyArray<T>, from: number, to: number): ReadonlyArray<T> {
  if (to < 0 || to >= items.length || from === to) return items;
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved === undefined) return items;
  next.splice(to, 0, moved);
  return next;
}

/** Renaming a stage keeps the other stages' references to it pointing at the same stage. */
export function renameStage(
  stages: ReadonlyArray<StageDraft>,
  index: number,
  id: string,
): ReadonlyArray<StageDraft> {
  const previous = stages[index]?.id;
  return stages.map((stage, position) => {
    if (position === index) return { ...stage, id };
    if (!previous) return stage;
    return {
      ...stage,
      ...(stage.onFail === previous ? { onFail: id } : {}),
      ...(stage.differentProviderFrom === previous ? { differentProviderFrom: id } : {}),
    };
  });
}

/** Removing a stage also clears the references other stages held to it. */
export function removeStage(
  stages: ReadonlyArray<StageDraft>,
  index: number,
): ReadonlyArray<StageDraft> {
  const removed = stages[index]?.id;
  return stages
    .filter((_, position) => position !== index)
    .map((stage) => ({
      ...stage,
      onFail: stage.onFail === removed ? undefined : stage.onFail,
      differentProviderFrom:
        stage.differentProviderFrom === removed ? undefined : stage.differentProviderFrom,
    }));
}

export function resolvedModelLabel(
  snapshot: PmWorkspacePipelinesSnapshot | null,
  roleName: string | undefined,
): string | null {
  if (!roleName) return null;
  const entry = snapshot?.roles.find((candidate) => candidate.role.name === roleName);
  if (!entry?.resolvedModel) return null;
  const { model, effort } = entry.resolvedModel;
  return effort ? `${model} · ${effort}` : model;
}

export type SkillCatalogEntry = NonNullable<PmWorkspacePipelinesSnapshot["skillCatalog"]>[number];

export function autoMatchedCatalogSkills(
  snapshot: PmWorkspacePipelinesSnapshot | null,
  roleName: string | undefined,
  explicitSkills: ReadonlyArray<string>,
): ReadonlyArray<SkillCatalogEntry> {
  const trimmedRole = roleName?.trim();
  if (!trimmedRole) return [];
  const explicit = new Set(explicitSkills.map((skill) => skill.trim().toLowerCase()));
  return (snapshot?.skillCatalog ?? []).filter(
    (skill) => skill.roles.includes(trimmedRole) && !explicit.has(skill.name.trim().toLowerCase()),
  );
}
