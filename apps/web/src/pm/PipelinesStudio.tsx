import type {
  EnvironmentId,
  PmModelFamily,
  PmPipelineAccess,
  PmPipelineCandidate,
  PmPipelineDefinition,
  PmPipelineEffort,
  PmPipelineRole,
  PmPipelineStage,
  PmPipelineTier,
  PmPipelineWorkspaceMode,
  PmWorkspacePipelinesSnapshot,
  ProjectId,
} from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { msg, T, useGT, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BotIcon,
  ChevronRightIcon,
  CpuIcon,
  GitBranchIcon,
  LayersIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
  UndoIcon,
  WorkflowIcon,
  WrenchIcon,
} from "lucide-react";
import { useState, type FormEvent, type ReactNode } from "react";

import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../components/ui/collapsible";
import { Input } from "../components/ui/input";
import { ScrollArea } from "../components/ui/scroll-area";
import { toastManager } from "../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { m } from "../i18n/messages";
import { cn } from "../lib/utils";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useProjects } from "../state/entities";
import { runPmCommand } from "./actions";
import { pmCommands, usePipelinesSnapshot } from "./state";

type StudioTab = "pipelines" | "roles" | "skills";

interface CandidateDraft extends PmPipelineCandidate {
  readonly _key: string;
}

interface StageDraft extends PmPipelineStage {
  readonly _key: string;
}

/** The router's effort levels; it maps each to the closest choice the chosen model offers. */
const EFFORT_LEVELS: ReadonlyArray<PmPipelineEffort> = ["low", "medium", "high", "xhigh", "max"];
const toEffort = (value: string): PmPipelineEffort | undefined =>
  EFFORT_LEVELS.find((level) => level === value);

let draftKeyCounter = 0;
function nextDraftKey(prefix: string): string {
  draftKeyCounter += 1;
  return `${prefix}-${draftKeyCounter}`;
}

interface RoleDraft {
  readonly previousName: string | undefined;
  readonly isNew: boolean;
  readonly name: string;
  readonly description: string;
  readonly tier: PmPipelineTier;
  readonly maxTier: PmPipelineTier | "";
  readonly access: PmPipelineAccess;
  readonly multimodal: boolean;
  readonly effort: PmPipelineEffort | "";
  readonly candidates: ReadonlyArray<CandidateDraft>;
  readonly skills: ReadonlyArray<string>;
  readonly contextFilesText: string;
  readonly toolkitsText: string;
  readonly outputContract: string;
  readonly instructions: string;
}

interface PipelineDraft {
  readonly previousName: string | undefined;
  readonly isNew: boolean;
  readonly name: string;
  readonly description: string;
  readonly when: string;
  readonly escalateAfter: string;
  readonly replanAfter: string;
  readonly stages: ReadonlyArray<StageDraft>;
}

const FIELD_CLASS =
  "w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground shadow-2xs transition focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40";
const TEXTAREA_CLASS =
  "w-full rounded-md border border-input bg-background px-2.5 py-2 text-sm text-foreground shadow-2xs transition focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40";

const DEFAULT_CONTEXT_FILE_PATH = "AGENTS.md";

function parseLines(text: string): ReadonlyArray<string> {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

function parseCommaList(text: string): ReadonlyArray<string> {
  return text
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function roleToDraft(role: PmPipelineRole): RoleDraft {
  return {
    previousName: role.name,
    isNew: false,
    name: role.name,
    description: role.description,
    tier: role.tier,
    maxTier: role.maxTier ?? "",
    access: role.access,
    multimodal: role.multimodal === true,
    effort: role.effort ?? "",
    candidates: (role.candidates ?? []).map((candidate, index) => ({
      ...candidate,
      _key: `${role.name}:${index}`,
    })),
    skills: role.skills ? [...role.skills] : [],
    contextFilesText: (role.contextFiles ?? []).join("\n"),
    toolkitsText: (role.toolkits ?? []).join(", "),
    outputContract: role.outputContract ?? "",
    instructions: role.instructions ?? "",
  };
}

function emptyRoleDraft(): RoleDraft {
  return {
    previousName: undefined,
    isNew: true,
    name: "custom-agent",
    description: m(msg("Describe what this agent role is responsible for.")),
    tier: "mid",
    maxTier: "",
    access: "write",
    multimodal: false,
    effort: "",
    candidates: [],
    skills: [],
    contextFilesText: DEFAULT_CONTEXT_FILE_PATH,
    toolkitsText: "",
    outputContract: "",
    instructions: "",
  };
}

function pipelineToDraft(pipeline: PmPipelineDefinition): PipelineDraft {
  return {
    previousName: pipeline.name,
    isNew: false,
    name: pipeline.name,
    description: pipeline.description,
    when: pipeline.when ?? "",
    escalateAfter: pipeline.escalateAfter !== undefined ? String(pipeline.escalateAfter) : "",
    replanAfter: pipeline.replanAfter !== undefined ? String(pipeline.replanAfter) : "",
    stages: pipeline.stages.map((stage, index) => ({
      ...stage,
      _key: `${pipeline.name}:${index}`,
    })),
  };
}

function emptyPipelineDraft(defaultRole: string): PipelineDraft {
  return {
    previousName: undefined,
    isNew: true,
    name: "custom-pipeline",
    description: m(msg("Describe what this workflow builds or verifies.")),
    when: "",
    escalateAfter: "2",
    replanAfter: "3",
    stages: [
      {
        _key: nextDraftKey("stage"),
        id: "plan",
        role: defaultRole,
        goal: m(msg("Inspect the codebase and draft a clear implementation plan.")),
        produces: ["plan.md"],
      },
      {
        _key: nextDraftKey("stage"),
        id: "build",
        role: "builder",
        goal: m(msg("Implement the changes following the plan and run targeted checks.")),
        reads: ["plan.md"],
        workspace: "worktree",
      },
      {
        _key: nextDraftKey("stage"),
        id: "review",
        role: "reviewer",
        goal: m(msg("Review the diff independently and report PASS or FAIL with concrete issues.")),
        differentProviderFrom: "build",
        onFail: "build",
      },
    ],
  };
}

function resolvedModelLabel(
  snapshot: PmWorkspacePipelinesSnapshot | null,
  roleName: string,
): string | null {
  const entry = snapshot?.roles.find((candidate) => candidate.role.name === roleName);
  if (!entry?.resolvedModel) return null;
  const { provider, model, effort } = entry.resolvedModel;
  return `${provider}/${model}${effort ? ` (${effort})` : ""}`;
}

/** Draft key for an item that is not saved yet; YAML names can't contain a NUL. */
const NEW_DRAFT_KEY = "\u0000new";

/**
 * The selected list item and every unsaved edit, keyed by item name, so switching items or tabs
 * keeps changes until they are saved or discarded.
 */
function useDraftSelection<Entry, Draft>(
  entries: ReadonlyArray<Entry> | undefined,
  nameOf: (entry: Entry) => string,
  toDraft: (entry: Entry) => Draft,
) {
  const [selected, setSelected] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({});
  const firstName = entries?.[0] ? nameOf(entries[0]) : null;
  const key =
    selected !== null &&
    (Object.hasOwn(drafts, selected) || entries?.some((entry) => nameOf(entry) === selected))
      ? selected
      : firstName;
  const entry = entries?.find((candidate) => nameOf(candidate) === key) ?? null;
  const draft = key !== null && Object.hasOwn(drafts, key) ? drafts[key] : undefined;
  const without = (name: string) => (previous: Readonly<Record<string, Draft>>) => {
    const { [name]: _dropped, ...rest } = previous;
    return rest;
  };
  return {
    key,
    entry,
    current: draft ?? (entry ? toDraft(entry) : null),
    dirty: draft !== undefined,
    hasDraft: (name: string) => Object.hasOwn(drafts, name),
    select: setSelected,
    edit: (updater: (draft: Draft) => Draft) => {
      const base = draft ?? (entry ? toDraft(entry) : null);
      if (key === null || base === null) return;
      setDrafts((previous) => ({ ...previous, [key]: updater(base) }));
    },
    startNew: (fresh: () => Draft) => {
      setDrafts((previous) =>
        Object.hasOwn(previous, NEW_DRAFT_KEY)
          ? previous
          : { ...previous, [NEW_DRAFT_KEY]: fresh() },
      );
      setSelected(NEW_DRAFT_KEY);
    },
    /** Drops the current draft; `then` names the item to show next. */
    settle: (then: string | null) => {
      if (key !== null) setDrafts(without(key));
      setSelected(then);
    },
    reset: () => {
      setSelected(null);
      setDrafts({});
    },
  };
}

function UnsavedDot() {
  const gt = useGT();
  return (
    <span
      role="img"
      aria-label={gt`Unsaved changes`}
      className="ml-1.5 inline-block size-1.5 rounded-full bg-warning align-middle"
    />
  );
}

function stageHasAdvanced(stage: PmPipelineStage): boolean {
  return Boolean(
    (stage.parallel && stage.parallel > 1) ||
    stage.differentProviderFrom ||
    stage.onFail ||
    stage.reads?.length ||
    stage.produces?.length ||
    stage.run?.length,
  );
}

function Field(props: {
  readonly id: string;
  readonly label: ReactNode;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className={cn("space-y-1", props.className)}>
      <label htmlFor={props.id} className="text-xs font-medium text-foreground">
        {props.label}
      </label>
      {props.children}
    </div>
  );
}

/** A collapsed group of optional settings; its hint says what is inside while it is closed. */
function Section(props: {
  readonly title: ReactNode;
  readonly hint?: string;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="rounded-lg border border-border/80 bg-background/60">
      <Collapsible defaultOpen={props.defaultOpen ?? false}>
        <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-2 rounded-lg px-3.5 py-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <ChevronRightIcon
            className="size-3.5 shrink-0 text-muted-foreground [[data-panel-open]_&]:rotate-90"
            aria-hidden
          />
          <span className="shrink-0 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {props.title}
          </span>
          {props.hint ? (
            <span className="ml-auto min-w-0 truncate text-2xs text-muted-foreground">
              {props.hint}
            </span>
          ) : null}
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="space-y-3 px-3.5 pb-3.5">{props.children}</div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function EditorHeader(props: {
  readonly headingId: string;
  readonly title: string;
  readonly subtitle: string;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly saveLabel: string;
  readonly onDiscard: () => void;
  readonly removeLabel?: string;
  readonly onRemove?: () => void;
}) {
  const gt = useGT();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
      <div className="min-w-0">
        <div className="flex items-center gap-2">
          <h2 id={props.headingId} className="truncate text-sm font-semibold text-foreground">
            {props.title}
          </h2>
          {props.dirty ? (
            <Badge variant="warning" size="sm">
              <T>Unsaved</T>
            </Badge>
          ) : null}
        </div>
        <p className="truncate text-xs text-muted-foreground">{props.subtitle}</p>
      </div>
      <div className="flex items-center gap-2">
        {props.dirty ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={props.saving}
            onClick={props.onDiscard}
          >
            <UndoIcon className="size-3.5" aria-hidden />
            <T>Discard</T>
          </Button>
        ) : props.onRemove ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={props.saving}
            onClick={props.onRemove}
          >
            <Trash2Icon className="size-3.5" aria-hidden />
            {props.removeLabel}
          </Button>
        ) : null}
        <Button type="submit" size="sm" disabled={props.saving || !props.dirty}>
          <SaveIcon className="size-3.5" aria-hidden />
          {props.saving ? gt`Saving...` : props.saveLabel}
        </Button>
      </div>
    </div>
  );
}

export function PipelinesStudioPage() {
  const gt = useGT();
  const handleNewThread = useNewThreadHandler();
  const projects = useProjects();

  const selectableProjects = projects.filter((project) => !project.isScratch);
  const [selectedProjectKey, setSelectedProjectKey] = useState<string>("");
  const activeProject =
    selectableProjects.find(
      (project) => `${project.environmentId}:${project.id}` === selectedProjectKey,
    ) ??
    selectableProjects[0] ??
    null;

  const activeEnvironmentId: EnvironmentId | null = activeProject?.environmentId ?? null;
  const activeProjectId: ProjectId | null = activeProject?.id ?? null;

  const snapshotQuery = usePipelinesSnapshot(activeEnvironmentId, activeProjectId);
  const snapshot = snapshotQuery.data ?? null;

  const [activeTab, setActiveTab] = useState<StudioTab>("pipelines");
  const pipelines = useDraftSelection(
    snapshot?.pipelines,
    (entry) => entry.pipeline.name,
    (entry) => pipelineToDraft(entry.pipeline),
  );
  const [selectedStageIndex, setSelectedStageIndex] = useState<number>(0);
  const roles = useDraftSelection(
    snapshot?.roles,
    (entry) => entry.role.name,
    (entry) => roleToDraft(entry.role),
  );
  const [customSkillInput, setCustomSkillInput] = useState<string>("");
  const [skillFilter, setSkillFilter] = useState<string>("");
  const [skillFamilyFilter, setSkillFamilyFilter] = useState<"all" | PmModelFamily>("all");

  const [saving, setSaving] = useState(false);
  const [launching, setLaunching] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>("");

  const currentPipelineDraft = pipelines.current;
  const currentRoleDraft = roles.current;

  const clampedStageIndex =
    currentPipelineDraft && currentPipelineDraft.stages.length > 0
      ? Math.min(selectedStageIndex, currentPipelineDraft.stages.length - 1)
      : 0;
  const activeStage = currentPipelineDraft?.stages[clampedStageIndex] ?? null;

  const selectPipeline = (name: string) => {
    pipelines.select(name);
    setSelectedStageIndex(0);
    setStatusMessage("");
  };

  const selectRole = (name: string) => {
    roles.select(name);
    setCustomSkillInput("");
    setStatusMessage("");
  };

  const updatePipelineDraft = pipelines.edit;

  const updateActiveStage = (patch: Partial<PmPipelineStage>) => {
    updatePipelineDraft((draft) => ({
      ...draft,
      stages: draft.stages.map((stage, index) =>
        index === clampedStageIndex ? { ...stage, ...patch } : stage,
      ),
    }));
  };

  const moveStage = (fromIndex: number, toIndex: number) => {
    updatePipelineDraft((draft) => {
      if (toIndex < 0 || toIndex >= draft.stages.length) return draft;
      const next = [...draft.stages];
      const [moved] = next.splice(fromIndex, 1);
      if (!moved) return draft;
      next.splice(toIndex, 0, moved);
      return { ...draft, stages: next };
    });
    setSelectedStageIndex(toIndex);
  };

  const addStage = () => {
    const defaultRole = snapshot?.roles[0]?.role.name ?? "builder";
    const nextIndex = currentPipelineDraft?.stages.length ?? 0;
    updatePipelineDraft((draft) => ({
      ...draft,
      stages: [
        ...draft.stages,
        {
          _key: nextDraftKey("stage"),
          id: `stage-${draft.stages.length + 1}`,
          role: defaultRole,
          goal: gt`Describe what this stage accomplishes.`,
        },
      ],
    }));
    setSelectedStageIndex(nextIndex);
  };

  const removeStage = (index: number) => {
    if (!currentPipelineDraft || currentPipelineDraft.stages.length <= 1) return;
    updatePipelineDraft((draft) => ({
      ...draft,
      stages: draft.stages.filter((_, idx) => idx !== index),
    }));
    setSelectedStageIndex(Math.max(0, index - 1));
  };

  const handleSavePipeline = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeEnvironmentId || !activeProjectId || !currentPipelineDraft || saving) return;
    const trimmedName = currentPipelineDraft.name.trim();
    const trimmedDescription = currentPipelineDraft.description.trim();
    if (!trimmedName || !trimmedDescription) {
      toastManager.add({
        type: "error",
        title: gt`Pipeline name and description are required`,
      });
      return;
    }
    const escalateNum = Number(currentPipelineDraft.escalateAfter);
    const replanNum = Number(currentPipelineDraft.replanAfter);
    const pipeline: PmPipelineDefinition = {
      name: trimmedName,
      description: trimmedDescription,
      ...(currentPipelineDraft.when.trim() ? { when: currentPipelineDraft.when.trim() } : {}),
      ...(currentPipelineDraft.escalateAfter.trim() &&
      Number.isFinite(escalateNum) &&
      escalateNum >= 1
        ? { escalateAfter: Math.floor(escalateNum) }
        : {}),
      ...(currentPipelineDraft.replanAfter.trim() && Number.isFinite(replanNum) && replanNum >= 1
        ? { replanAfter: Math.floor(replanNum) }
        : {}),
      stages: currentPipelineDraft.stages.map((stage) => ({
        id: stage.id.trim() || "stage",
        ...(stage.role?.trim() ? { role: stage.role.trim() } : {}),
        goal: stage.goal.trim() || gt`Complete this stage.`,
        ...(stage.reads && stage.reads.length > 0 ? { reads: stage.reads } : {}),
        ...(stage.produces && stage.produces.length > 0 ? { produces: stage.produces } : {}),
        ...(stage.workspace ? { workspace: stage.workspace } : {}),
        ...(stage.parallel && stage.parallel > 1 ? { parallel: stage.parallel } : {}),
        ...(stage.foreach ? { foreach: stage.foreach } : {}),
        ...(stage.differentProviderFrom?.trim()
          ? { differentProviderFrom: stage.differentProviderFrom.trim() }
          : {}),
        ...(stage.approval ? { approval: true } : {}),
        ...(stage.skipWhen?.trim() ? { skipWhen: stage.skipWhen.trim() } : {}),
        ...(stage.onFail?.trim() ? { onFail: stage.onFail.trim() } : {}),
        ...(stage.run && stage.run.length > 0 ? { run: stage.run } : {}),
      })),
    };
    setSaving(true);
    const updated = await runPmCommand(
      pmCommands.pipelineSave,
      {
        environmentId: activeEnvironmentId,
        input: {
          projectId: activeProjectId,
          pipeline,
          ...(currentPipelineDraft.previousName
            ? { previousName: currentPipelineDraft.previousName }
            : {}),
        },
      },
      gt`Could not save pipeline`,
    ).catch(() => null);
    setSaving(false);
    if (updated !== null) {
      pipelines.settle(trimmedName);
      snapshotQuery.refresh();
      setStatusMessage(
        gt`Saved ${{ name: trimmedName }} to .pipelines/pipelines/${{ name: trimmedName }}.yaml`,
      );
      toastManager.add({
        type: "success",
        title: gt`Pipeline saved`,
        description: gt`Written to .pipelines/pipelines/${{ name: trimmedName }}.yaml`,
      });
    }
  };

  const handleDeletePipeline = async () => {
    if (!activeEnvironmentId || !activeProjectId || !currentPipelineDraft || saving) return;
    const name = currentPipelineDraft.previousName ?? currentPipelineDraft.name.trim();
    if (!name) return;
    setSaving(true);
    const updated = await runPmCommand(
      pmCommands.pipelineDelete,
      {
        environmentId: activeEnvironmentId,
        input: { projectId: activeProjectId, name },
      },
      gt`Could not remove pipeline override`,
    ).catch(() => null);
    setSaving(false);
    if (updated !== null) {
      pipelines.settle(null);
      snapshotQuery.refresh();
      setStatusMessage(gt`Removed project override for ${{ name }}`);
    }
  };

  const updateRoleDraft = roles.edit;

  const toggleRoleSkill = (skillName: string) => {
    updateRoleDraft((draft) => {
      const exists = draft.skills.includes(skillName);
      return {
        ...draft,
        skills: exists
          ? draft.skills.filter((skill) => skill !== skillName)
          : [...draft.skills, skillName],
      };
    });
  };

  const addCustomSkill = () => {
    const trimmed = customSkillInput.trim();
    if (!trimmed) return;
    updateRoleDraft((draft) =>
      draft.skills.includes(trimmed) ? draft : { ...draft, skills: [...draft.skills, trimmed] },
    );
    setCustomSkillInput("");
  };

  const addModelCandidate = () => {
    const firstEnabled =
      snapshot?.providers.find((provider) => provider.enabled && provider.models.length > 0) ??
      snapshot?.providers.find((provider) => provider.models.length > 0);
    const providerId = firstEnabled?.driver ?? "claude";
    const modelSlug = firstEnabled?.models[0]?.slug ?? "claude-sonnet-4-6";
    updateRoleDraft((draft) => ({
      ...draft,
      candidates: [
        ...draft.candidates,
        { _key: nextDraftKey("cand"), provider: providerId, model: modelSlug },
      ],
    }));
  };

  const handleSaveRole = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!activeEnvironmentId || !activeProjectId || !currentRoleDraft || saving) return;
    const trimmedName = currentRoleDraft.name.trim();
    const trimmedDescription = currentRoleDraft.description.trim();
    if (!trimmedName || !trimmedDescription) {
      toastManager.add({
        type: "error",
        title: gt`Role name and description are required`,
      });
      return;
    }
    const contextFiles = parseLines(currentRoleDraft.contextFilesText);
    const toolkits = parseCommaList(currentRoleDraft.toolkitsText);
    const candidates = currentRoleDraft.candidates
      .filter(
        (candidate) => candidate.provider.trim().length > 0 && candidate.model.trim().length > 0,
      )
      .map(({ _key: _unused, ...candidate }) => candidate);
    const role: PmPipelineRole = {
      name: trimmedName,
      description: trimmedDescription,
      tier: currentRoleDraft.tier,
      ...(currentRoleDraft.maxTier !== "" ? { maxTier: currentRoleDraft.maxTier } : {}),
      access: currentRoleDraft.access,
      ...(currentRoleDraft.multimodal ? { multimodal: true } : {}),
      ...(currentRoleDraft.effort !== "" ? { effort: currentRoleDraft.effort } : {}),
      ...(candidates.length > 0 ? { candidates } : {}),
      ...(currentRoleDraft.skills.length > 0 ? { skills: currentRoleDraft.skills } : {}),
      ...(contextFiles.length > 0 ? { contextFiles } : {}),
      ...(toolkits.length > 0 ? { toolkits } : {}),
      ...(currentRoleDraft.outputContract.trim()
        ? { outputContract: currentRoleDraft.outputContract.trim() }
        : {}),
      ...(currentRoleDraft.instructions.trim()
        ? { instructions: currentRoleDraft.instructions.trim() }
        : {}),
    };
    setSaving(true);
    const updated = await runPmCommand(
      pmCommands.roleSave,
      {
        environmentId: activeEnvironmentId,
        input: {
          projectId: activeProjectId,
          role,
          ...(currentRoleDraft.previousName ? { previousName: currentRoleDraft.previousName } : {}),
        },
      },
      gt`Could not save role`,
    ).catch(() => null);
    setSaving(false);
    if (updated !== null) {
      roles.settle(trimmedName);
      snapshotQuery.refresh();
      setStatusMessage(
        gt`Saved role ${{ name: trimmedName }} to .pipelines/roles/${{ name: trimmedName }}.yaml`,
      );
      toastManager.add({
        type: "success",
        title: gt`Role harness saved`,
        description: gt`Written to .pipelines/roles/${{ name: trimmedName }}.yaml`,
      });
    }
  };

  const handleDeleteRole = async () => {
    if (!activeEnvironmentId || !activeProjectId || !currentRoleDraft || saving) return;
    const name = currentRoleDraft.previousName ?? currentRoleDraft.name.trim();
    if (!name) return;
    setSaving(true);
    const updated = await runPmCommand(
      pmCommands.roleDelete,
      {
        environmentId: activeEnvironmentId,
        input: { projectId: activeProjectId, name },
      },
      gt`Could not remove role override`,
    ).catch(() => null);
    setSaving(false);
    if (updated !== null) {
      roles.settle(null);
      snapshotQuery.refresh();
      setStatusMessage(gt`Removed project override for role ${{ name }}`);
    }
  };

  /** A new thread in this project with the prompt filled in, ready for the user to send. */
  const openAgentThread = async (mode: "improve" | "swarm") => {
    if (!activeEnvironmentId || !activeProjectId || launching) return;
    setLaunching(true);
    const pipelineName = currentPipelineDraft?.name ?? "feature";
    const roleName = currentRoleDraft?.name ?? "builder";
    const prompt =
      mode === "swarm"
        ? `/swarm --pipeline ${pipelineName} `
        : `/solo Review this project's pipelines and roles (the YAML under .pipelines/, and \`swarm\` actions "pipelines" and "roles"). Suggest improvements to ${activeTab === "roles" ? `the "${roleName}" role` : `the "${pipelineName}" pipeline`}: stages, roles, model tiers, skills and instructions. Once I agree, edit the files under .pipelines/.`;
    await handleNewThread(scopeProjectRef(activeEnvironmentId, activeProjectId), { prompt }).catch(
      () => null,
    );
    setLaunching(false);
  };

  const catalogSkills = snapshot?.skillCatalog ?? [];
  const hasSkillCatalog = catalogSkills.length > 0;

  const filteredCatalogSkills = catalogSkills.filter((skill) => {
    if (skillFamilyFilter !== "all" && !skill.families.includes(skillFamilyFilter)) {
      return false;
    }
    const query = skillFilter.trim().toLowerCase();
    if (!query) return true;
    return (
      skill.name.toLowerCase().includes(query) ||
      skill.title.toLowerCase().includes(query) ||
      skill.description.toLowerCase().includes(query) ||
      skill.category.toLowerCase().includes(query) ||
      skill.roles.some((role) => role.toLowerCase().includes(query))
    );
  });

  const filteredSkills = (snapshot?.discoveredSkills ?? []).filter((skill) => {
    const query = skillFilter.trim().toLowerCase();
    if (!query) return true;
    return (
      skill.name.toLowerCase().includes(query) ||
      skill.path.toLowerCase().includes(query) ||
      skill.scope.toLowerCase().includes(query)
    );
  });

  const skillQuery = customSkillInput.trim().toLowerCase();
  const attachableSkills = (snapshot?.discoveredSkills ?? []).filter(
    (skill) =>
      !currentRoleDraft?.skills.includes(skill.name) &&
      (!skillQuery ||
        skill.name.toLowerCase().includes(skillQuery) ||
        skill.path.toLowerCase().includes(skillQuery)),
  );

  const currentPipelineMeta = snapshot?.pipelines.find(
    (entry) =>
      entry.pipeline.name === (currentPipelineDraft?.previousName ?? currentPipelineDraft?.name),
  );
  const currentRoleMeta = snapshot?.roles.find(
    (entry) => entry.role.name === (currentRoleDraft?.previousName ?? currentRoleDraft?.name),
  );

  return (
    <ScrollArea className="h-full min-h-0 flex-1">
      <WorkspacePageContainer width="expanded" className="gap-5">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-4">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <WorkflowIcon className="size-5 text-primary" aria-hidden />
              <h1 className="text-lg font-semibold tracking-tight text-foreground">
                <T>Pipelines & Agent Harnesses</T>
              </h1>
            </div>
            <p className="text-sm text-muted-foreground">
              <T>
                Design custom multi-agent pipelines, assign models and harnesses per role, and share
                skills and repository context across Claude, Codex, and Antigravity.
              </T>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {selectableProjects.length > 0 ? (
              <div className="flex items-center gap-2">
                <label
                  htmlFor="pipelines-project-select"
                  className="text-xs font-medium text-muted-foreground"
                >
                  <T>Project</T>
                </label>
                <select
                  id="pipelines-project-select"
                  value={activeProject ? `${activeProject.environmentId}:${activeProject.id}` : ""}
                  onChange={(event) => {
                    setSelectedProjectKey(event.target.value);
                    pipelines.reset();
                    roles.reset();
                    setSelectedStageIndex(0);
                    setStatusMessage("");
                  }}
                  className={cn(FIELD_CLASS, "w-56 py-1 text-xs")}
                >
                  {selectableProjects.map((project) => {
                    const key = `${project.environmentId}:${project.id}`;
                    return (
                      <option key={key} value={key}>
                        {project.title}
                      </option>
                    );
                  })}
                </select>
              </div>
            ) : null}

            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => snapshotQuery.refresh()}
                    disabled={!activeProject}
                    aria-label={gt`Refresh pipelines and skills`}
                  >
                    <RefreshCwIcon className="size-3.5" aria-hidden />
                  </Button>
                }
              />
              <TooltipPopup>
                <T>Reload .pipelines/ config and skills</T>
              </TooltipPopup>
            </Tooltip>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!activeProject || launching}
              onClick={() => void openAgentThread("improve")}
            >
              <BotIcon className="size-3.5" aria-hidden />
              <T>Ask agent to improve</T>
            </Button>

            <Button
              type="button"
              size="sm"
              disabled={!activeProject || launching}
              onClick={() => void openAgentThread("swarm")}
            >
              <PlayIcon className="size-3.5" aria-hidden />
              <T>Run in Swarm</T>
            </Button>
          </div>
        </header>

        <div aria-live="polite" className="sr-only">
          {statusMessage}
        </div>

        {!activeProject ? (
          <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            <T>Open or add a project first to design custom roles and pipelines.</T>
          </div>
        ) : (
          <>
            {snapshot && snapshot.problems.length > 0 ? (
              <div
                role="alert"
                className="rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-warning-foreground"
              >
                <p className="font-medium">
                  <T>Ignored configuration issues in .pipelines/</T>
                </p>
                <ul className="mt-1 list-disc space-y-0.5 pl-4">
                  {snapshot.problems.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div
              role="tablist"
              aria-label={gt`Pipelines studio sections`}
              className="flex flex-wrap items-center gap-1 border-b border-border pb-2"
            >
              <Button
                type="button"
                role="tab"
                aria-selected={activeTab === "pipelines"}
                variant={activeTab === "pipelines" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setActiveTab("pipelines")}
              >
                <WorkflowIcon className="size-3.5" aria-hidden />
                <T>Pipelines</T>
                {snapshot ? (
                  <Badge variant="outline" size="sm" className="ml-1">
                    {snapshot.pipelines.length}
                  </Badge>
                ) : null}
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeTab === "roles"}
                variant={activeTab === "roles" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setActiveTab("roles")}
              >
                <BotIcon className="size-3.5" aria-hidden />
                <T>Roles & Harnesses</T>
                {snapshot ? (
                  <Badge variant="outline" size="sm" className="ml-1">
                    {snapshot.roles.length}
                  </Badge>
                ) : null}
              </Button>
              <Button
                type="button"
                role="tab"
                aria-selected={activeTab === "skills"}
                variant={activeTab === "skills" ? "secondary" : "ghost"}
                size="sm"
                onClick={() => setActiveTab("skills")}
              >
                <WrenchIcon className="size-3.5" aria-hidden />
                <T>Skill Database</T>
                {snapshot ? (
                  <Badge variant="outline" size="sm" className="ml-1">
                    {hasSkillCatalog ? catalogSkills.length : snapshot.discoveredSkills.length}
                  </Badge>
                ) : null}
              </Button>
            </div>

            {activeTab === "pipelines" ? (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
                <aside className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <T>Workflows</T>
                    </h2>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        const defaultRole = snapshot?.roles[0]?.role.name ?? "architect";
                        pipelines.startNew(() => emptyPipelineDraft(defaultRole));
                        setSelectedStageIndex(0);
                      }}
                    >
                      <PlusIcon className="size-3" aria-hidden />
                      <T>New pipeline</T>
                    </Button>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    {(snapshot?.pipelines ?? []).map((entry) => {
                      const active = pipelines.key === entry.pipeline.name;
                      return (
                        <button
                          key={entry.pipeline.name}
                          type="button"
                          aria-pressed={active}
                          onClick={() => selectPipeline(entry.pipeline.name)}
                          className={cn(
                            "flex w-full flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            active
                              ? "border-primary/60 bg-accent/60"
                              : "border-border bg-card hover:bg-accent/30",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {entry.pipeline.name}
                              {pipelines.hasDraft(entry.pipeline.name) ? <UnsavedDot /> : null}
                            </span>
                            <Badge variant={entry.isOverridden ? "info" : "outline"} size="sm">
                              {entry.isOverridden ? gt`Project` : gt`Built-in`}
                            </Badge>
                          </div>
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {entry.pipeline.description}
                          </p>
                          <div className="text-2xs text-muted-foreground">
                            <T>
                              <Var>{entry.pipeline.stages.length}</Var> stages
                            </T>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </aside>

                <section className="min-w-0">
                  {currentPipelineDraft ? (
                    <form
                      aria-labelledby="pipeline-editor-heading"
                      onSubmit={(event) => void handleSavePipeline(event)}
                      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
                    >
                      <EditorHeader
                        headingId="pipeline-editor-heading"
                        title={
                          currentPipelineDraft.isNew
                            ? gt`New custom pipeline`
                            : currentPipelineDraft.name
                        }
                        subtitle={
                          currentPipelineMeta?.source && !currentPipelineDraft.isNew
                            ? currentPipelineMeta.source
                            : gt`Saves to .pipelines/pipelines/${{ name: currentPipelineDraft.name || "custom" }}.yaml`
                        }
                        dirty={pipelines.dirty}
                        saving={saving}
                        saveLabel={gt`Save pipeline`}
                        onDiscard={() =>
                          pipelines.settle(currentPipelineDraft.isNew ? null : pipelines.key)
                        }
                        {...(currentPipelineMeta?.isOverridden && !currentPipelineDraft.isNew
                          ? {
                              removeLabel: currentPipelineMeta.isBuiltIn
                                ? gt`Reset to built-in`
                                : gt`Delete pipeline`,
                              onRemove: () => void handleDeletePipeline(),
                            }
                          : {})}
                      />

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-muted-foreground">
                          <T>Pick a stage to edit it.</T>
                        </p>
                        <Button type="button" variant="outline" size="xs" onClick={addStage}>
                          <PlusIcon className="size-3" aria-hidden />
                          <T>Add stage</T>
                        </Button>
                      </div>

                      <ol
                        aria-label={gt`Pipeline stage workflow`}
                        className="flex flex-wrap items-stretch gap-2.5"
                      >
                        {currentPipelineDraft.stages.map((stage, index) => {
                          const selected = index === clampedStageIndex;
                          const resolved = stage.role
                            ? resolvedModelLabel(snapshot, stage.role)
                            : null;
                          return (
                            <li key={stage._key} className="flex items-center gap-2">
                              <button
                                type="button"
                                aria-current={selected ? "step" : undefined}
                                onClick={() => setSelectedStageIndex(index)}
                                className={cn(
                                  "flex w-52 flex-col gap-1.5 rounded-lg border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                                  selected
                                    ? "border-primary bg-primary/5 ring-1 ring-inset ring-primary/40"
                                    : "border-border bg-background hover:border-primary/40",
                                )}
                              >
                                <div className="flex items-center justify-between gap-1.5">
                                  <span className="truncate text-xs font-semibold text-foreground">
                                    {index + 1}. {stage.id}
                                  </span>
                                  <Badge variant="secondary" size="sm">
                                    {stage.role ?? gt`gatekeeper`}
                                  </Badge>
                                </div>
                                <p className="line-clamp-2 text-2xs text-muted-foreground">
                                  {stage.goal}
                                </p>
                                {resolved ? (
                                  <div className="flex items-center gap-1 text-2xs text-muted-foreground">
                                    <CpuIcon className="size-3 shrink-0" aria-hidden />
                                    <span className="truncate">{resolved}</span>
                                  </div>
                                ) : null}
                                <div className="flex flex-wrap gap-1 pt-0.5">
                                  {stage.workspace === "worktree" ? (
                                    <Badge variant="outline" size="sm">
                                      <GitBranchIcon className="mr-0.5 size-2.5" aria-hidden />
                                      <T>worktree</T>
                                    </Badge>
                                  ) : null}
                                  {stage.parallel && stage.parallel > 1 ? (
                                    <Badge variant="outline" size="sm">
                                      <LayersIcon className="mr-0.5 size-2.5" aria-hidden />×
                                      {stage.parallel}
                                    </Badge>
                                  ) : null}
                                  {stage.approval ? (
                                    <Badge variant="warning" size="sm">
                                      <ShieldCheckIcon className="mr-0.5 size-2.5" aria-hidden />
                                      <T>Approval</T>
                                    </Badge>
                                  ) : null}
                                  {stage.differentProviderFrom ? (
                                    <Badge variant="info" size="sm">
                                      ≠ {stage.differentProviderFrom}
                                    </Badge>
                                  ) : null}
                                  {stage.onFail ? (
                                    <Badge variant="outline" size="sm">
                                      <RotateCcwIcon className="mr-0.5 size-2.5" aria-hidden />
                                      {stage.onFail}
                                    </Badge>
                                  ) : null}
                                  {stage.run && stage.run.length > 0 ? (
                                    <Badge variant="outline" size="sm">
                                      <TerminalIcon className="mr-0.5 size-2.5" aria-hidden />
                                      {stage.run.length}
                                    </Badge>
                                  ) : null}
                                </div>
                              </button>
                              {index < currentPipelineDraft.stages.length - 1 ? (
                                <ArrowRightIcon
                                  className="size-4 shrink-0 text-muted-foreground"
                                  aria-hidden
                                />
                              ) : null}
                            </li>
                          );
                        })}
                      </ol>

                      {activeStage ? (
                        <fieldset className="space-y-3 rounded-lg border border-primary/30 bg-background/60 p-3.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <legend className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                              <T>
                                Stage <Var>{clampedStageIndex + 1}</Var>:{" "}
                                <Var>{activeStage.id}</Var>
                              </T>
                            </legend>
                            <div className="flex items-center gap-1">
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={clampedStageIndex === 0}
                                aria-label={gt`Move stage left`}
                                onClick={() => moveStage(clampedStageIndex, clampedStageIndex - 1)}
                              >
                                <ArrowLeftIcon className="size-3.5" aria-hidden />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={
                                  clampedStageIndex >= currentPipelineDraft.stages.length - 1
                                }
                                aria-label={gt`Move stage right`}
                                onClick={() => moveStage(clampedStageIndex, clampedStageIndex + 1)}
                              >
                                <ArrowRightIcon className="size-3.5" aria-hidden />
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={currentPipelineDraft.stages.length <= 1}
                                onClick={() => removeStage(clampedStageIndex)}
                              >
                                <Trash2Icon className="size-3.5" aria-hidden />
                                <T>Remove</T>
                              </Button>
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                            <Field id="stage-id" label={<T>Stage ID</T>}>
                              <Input
                                id="stage-id"
                                value={activeStage.id}
                                onChange={(event) => updateActiveStage({ id: event.target.value })}
                                autoCorrect="off"
                                autoCapitalize="none"
                                spellCheck={false}
                              />
                            </Field>
                            <Field id="stage-role" label={<T>Assigned role</T>}>
                              <select
                                id="stage-role"
                                value={activeStage.role ?? ""}
                                onChange={(event) =>
                                  updateActiveStage({ role: event.target.value || undefined })
                                }
                                className={FIELD_CLASS}
                              >
                                <option value="">{gt`Gatekeeper (run commands only)`}</option>
                                {(snapshot?.roles ?? []).map((entry) => (
                                  <option key={entry.role.name} value={entry.role.name}>
                                    {entry.role.name} ({entry.role.tier})
                                  </option>
                                ))}
                              </select>
                            </Field>
                            <Field id="stage-workspace" label={<T>Workspace</T>}>
                              <select
                                id="stage-workspace"
                                value={activeStage.workspace ?? "shared"}
                                onChange={(event) =>
                                  updateActiveStage({
                                    workspace: event.target.value as PmPipelineWorkspaceMode,
                                  })
                                }
                                className={FIELD_CLASS}
                              >
                                <option value="shared">{gt`Shared workspace`}</option>
                                <option value="worktree">{gt`Isolated git worktree`}</option>
                              </select>
                            </Field>
                          </div>

                          <Field id="stage-goal" label={<T>Stage goal / prompt focus</T>}>
                            <textarea
                              id="stage-goal"
                              rows={2}
                              value={activeStage.goal}
                              onChange={(event) => updateActiveStage({ goal: event.target.value })}
                              className={TEXTAREA_CLASS}
                            />
                          </Field>

                          <div className="flex items-center gap-2">
                            <input
                              id="stage-approval"
                              type="checkbox"
                              checked={activeStage.approval === true}
                              onChange={(event) =>
                                updateActiveStage({
                                  approval: event.target.checked ? true : undefined,
                                })
                              }
                              className="size-4 rounded border-input accent-primary"
                            />
                            <label
                              htmlFor="stage-approval"
                              className="text-xs font-medium text-foreground"
                            >
                              <T>Pause for user approval before moving to the next stage</T>
                            </label>
                          </div>

                          <Section
                            key={activeStage._key}
                            title={<T>Loops, artifacts and shell gates</T>}
                            defaultOpen={stageHasAdvanced(activeStage)}
                          >
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                              <Field id="stage-parallel" label={<T>Parallel workers</T>}>
                                <Input
                                  id="stage-parallel"
                                  type="number"
                                  min={1}
                                  max={16}
                                  value={activeStage.parallel ?? 1}
                                  onChange={(event) => {
                                    const num = Number(event.target.value);
                                    updateActiveStage({
                                      parallel: Number.isFinite(num) && num > 1 ? num : undefined,
                                    });
                                  }}
                                />
                              </Field>
                              <Field id="stage-diff-vendor" label={<T>Different provider from</T>}>
                                <select
                                  id="stage-diff-vendor"
                                  value={activeStage.differentProviderFrom ?? ""}
                                  onChange={(event) =>
                                    updateActiveStage({
                                      differentProviderFrom: event.target.value || undefined,
                                    })
                                  }
                                  className={FIELD_CLASS}
                                >
                                  <option value="">{gt`Any provider`}</option>
                                  {currentPipelineDraft.stages
                                    .filter((_, idx) => idx !== clampedStageIndex)
                                    .map((other) => (
                                      <option key={other._key} value={other.id}>
                                        {other.id}
                                      </option>
                                    ))}
                                </select>
                              </Field>
                              <Field id="stage-on-fail" label={<T>On fail loop back to</T>}>
                                <select
                                  id="stage-on-fail"
                                  value={activeStage.onFail ?? ""}
                                  onChange={(event) =>
                                    updateActiveStage({ onFail: event.target.value || undefined })
                                  }
                                  className={FIELD_CLASS}
                                >
                                  <option value="">{gt`None`}</option>
                                  {currentPipelineDraft.stages.map((other) => (
                                    <option key={other._key} value={other.id}>
                                      {other.id}
                                    </option>
                                  ))}
                                </select>
                              </Field>
                            </div>
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                              <Field
                                id="stage-reads"
                                label={<T>Reads artifacts (comma-separated)</T>}
                              >
                                <Input
                                  id="stage-reads"
                                  value={(activeStage.reads ?? []).join(", ")}
                                  onChange={(event) => {
                                    const list = parseCommaList(event.target.value);
                                    updateActiveStage({
                                      reads: list.length > 0 ? list : undefined,
                                    });
                                  }}
                                  placeholder={gt`spec.md, plan.md`}
                                />
                              </Field>
                              <Field
                                id="stage-produces"
                                label={<T>Produces artifacts (comma-separated)</T>}
                              >
                                <Input
                                  id="stage-produces"
                                  value={(activeStage.produces ?? []).join(", ")}
                                  onChange={(event) => {
                                    const list = parseCommaList(event.target.value);
                                    updateActiveStage({
                                      produces: list.length > 0 ? list : undefined,
                                    });
                                  }}
                                  placeholder={gt`review.md`}
                                />
                              </Field>
                            </div>
                            <Field
                              id="stage-run"
                              label={<T>Deterministic shell gate commands (one per line)</T>}
                            >
                              <textarea
                                id="stage-run"
                                rows={2}
                                value={(activeStage.run ?? []).join("\n")}
                                onChange={(event) => {
                                  const commands = parseLines(event.target.value);
                                  updateActiveStage({
                                    run: commands.length > 0 ? commands : undefined,
                                  });
                                }}
                                placeholder={gt`pnpm lint
pnpm test`}
                                className={cn(TEXTAREA_CLASS, "font-mono text-xs")}
                              />
                            </Field>
                          </Section>
                        </fieldset>
                      ) : null}

                      <Section
                        key={currentPipelineDraft.previousName ?? "new"}
                        title={<T>Pipeline settings</T>}
                        hint={currentPipelineDraft.description}
                        defaultOpen={currentPipelineDraft.isNew}
                      >
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Field id="pipeline-name" label={<T>Pipeline slug</T>}>
                            <Input
                              id="pipeline-name"
                              value={currentPipelineDraft.name}
                              onChange={(event) =>
                                updatePipelineDraft((draft) => ({
                                  ...draft,
                                  name: event.target.value,
                                }))
                              }
                              autoCorrect="off"
                              autoCapitalize="none"
                              spellCheck={false}
                              required
                            />
                          </Field>
                          <Field id="pipeline-when" label={<T>When to suggest this pipeline</T>}>
                            <Input
                              id="pipeline-when"
                              value={currentPipelineDraft.when}
                              onChange={(event) =>
                                updatePipelineDraft((draft) => ({
                                  ...draft,
                                  when: event.target.value,
                                }))
                              }
                              placeholder={gt`e.g. Multi-file feature or architecture refactor`}
                            />
                          </Field>
                          <Field
                            id="pipeline-description"
                            label={<T>Description</T>}
                            className="sm:col-span-2"
                          >
                            <Input
                              id="pipeline-description"
                              value={currentPipelineDraft.description}
                              onChange={(event) =>
                                updatePipelineDraft((draft) => ({
                                  ...draft,
                                  description: event.target.value,
                                }))
                              }
                              required
                            />
                          </Field>
                          <Field
                            id="pipeline-escalate"
                            label={<T>Escalate tier after failed attempts</T>}
                          >
                            <Input
                              id="pipeline-escalate"
                              type="number"
                              min={1}
                              max={10}
                              value={currentPipelineDraft.escalateAfter}
                              onChange={(event) =>
                                updatePipelineDraft((draft) => ({
                                  ...draft,
                                  escalateAfter: event.target.value,
                                }))
                              }
                            />
                          </Field>
                          <Field id="pipeline-replan" label={<T>Replan after failed attempts</T>}>
                            <Input
                              id="pipeline-replan"
                              type="number"
                              min={1}
                              max={10}
                              value={currentPipelineDraft.replanAfter}
                              onChange={(event) =>
                                updatePipelineDraft((draft) => ({
                                  ...draft,
                                  replanAfter: event.target.value,
                                }))
                              }
                            />
                          </Field>
                        </div>
                      </Section>
                    </form>
                  ) : null}
                </section>
              </div>
            ) : null}

            {activeTab === "roles" ? (
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
                <aside className="flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      <T>Agent Roles</T>
                    </h2>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        roles.startNew(emptyRoleDraft);
                      }}
                    >
                      <PlusIcon className="size-3" aria-hidden />
                      <T>New role</T>
                    </Button>
                  </div>

                  <div className="flex flex-col gap-1.5">
                    {(snapshot?.roles ?? []).map((entry) => {
                      const active = roles.key === entry.role.name;
                      return (
                        <button
                          key={entry.role.name}
                          type="button"
                          aria-pressed={active}
                          onClick={() => selectRole(entry.role.name)}
                          className={cn(
                            "flex w-full flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            active
                              ? "border-primary/60 bg-accent/60"
                              : "border-border bg-card hover:bg-accent/30",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {entry.role.name}
                              {roles.hasDraft(entry.role.name) ? <UnsavedDot /> : null}
                            </span>
                            <Badge variant={entry.isOverridden ? "info" : "outline"} size="sm">
                              {entry.role.tier}
                            </Badge>
                          </div>
                          <p className="line-clamp-2 text-xs text-muted-foreground">
                            {entry.role.description}
                          </p>
                          <div className="flex flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                            <span>
                              {entry.resolvedModel
                                ? `${entry.resolvedModel.provider}/${entry.resolvedModel.model}`
                                : gt`Auto`}
                            </span>
                            {(entry.role.skills?.length ?? 0) > 0 ? (
                              <Badge variant="secondary" size="sm">
                                <T>
                                  <Var>{entry.role.skills?.length ?? 0}</Var> skills
                                </T>
                              </Badge>
                            ) : null}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </aside>

                <section className="min-w-0">
                  {currentRoleDraft ? (
                    <form
                      aria-labelledby="role-editor-heading"
                      onSubmit={(event) => void handleSaveRole(event)}
                      className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4"
                    >
                      <EditorHeader
                        headingId="role-editor-heading"
                        title={currentRoleDraft.isNew ? gt`New custom role` : currentRoleDraft.name}
                        subtitle={
                          currentRoleMeta?.resolvedModel && !currentRoleDraft.isNew
                            ? gt`Currently resolves to ${{ provider: currentRoleMeta.resolvedModel.provider }}/${{ model: currentRoleMeta.resolvedModel.model }}`
                            : ((currentRoleDraft.isNew
                                ? undefined
                                : currentRoleMeta?.resolvedNote) ??
                              gt`Saved roles work across Claude, Codex, and Antigravity.`)
                        }
                        dirty={roles.dirty}
                        saving={saving}
                        saveLabel={gt`Save role`}
                        onDiscard={() => roles.settle(currentRoleDraft.isNew ? null : roles.key)}
                        {...(currentRoleMeta?.isOverridden && !currentRoleDraft.isNew
                          ? {
                              removeLabel: currentRoleMeta.isBuiltIn
                                ? gt`Reset to built-in`
                                : gt`Delete role`,
                              onRemove: () => void handleDeleteRole(),
                            }
                          : {})}
                      />

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <Field id="role-name" label={<T>Role slug</T>}>
                          <Input
                            id="role-name"
                            value={currentRoleDraft.name}
                            onChange={(event) =>
                              updateRoleDraft((draft) => ({ ...draft, name: event.target.value }))
                            }
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            required
                          />
                        </Field>
                        <Field id="role-tier" label={<T>Default tier</T>}>
                          <select
                            id="role-tier"
                            value={currentRoleDraft.tier}
                            onChange={(event) =>
                              updateRoleDraft((draft) => ({
                                ...draft,
                                tier: event.target.value as PmPipelineTier,
                              }))
                            }
                            className={FIELD_CLASS}
                          >
                            <option value="small">{gt`Small (fast, low cost)`}</option>
                            <option value="mid">{gt`Mid (balanced coding)`}</option>
                            <option value="frontier">{gt`Frontier (deep reasoning)`}</option>
                          </select>
                        </Field>
                        <Field id="role-access" label={<T>Workspace access</T>}>
                          <select
                            id="role-access"
                            value={currentRoleDraft.access}
                            onChange={(event) =>
                              updateRoleDraft((draft) => ({
                                ...draft,
                                access: event.target.value as PmPipelineAccess,
                              }))
                            }
                            className={FIELD_CLASS}
                          >
                            <option value="write">
                              {gt`Write (can edit files and run tools)`}
                            </option>
                            <option value="read-only">{gt`Read-only (review & analysis)`}</option>
                          </select>
                        </Field>
                        <Field
                          id="role-description"
                          label={<T>Description</T>}
                          className="sm:col-span-3"
                        >
                          <Input
                            id="role-description"
                            value={currentRoleDraft.description}
                            onChange={(event) =>
                              updateRoleDraft((draft) => ({
                                ...draft,
                                description: event.target.value,
                              }))
                            }
                            required
                          />
                        </Field>
                      </div>

                      <Field
                        id="role-instructions"
                        label={<T>Role system prompt & instructions</T>}
                      >
                        <textarea
                          id="role-instructions"
                          rows={6}
                          value={currentRoleDraft.instructions}
                          onChange={(event) =>
                            updateRoleDraft((draft) => ({
                              ...draft,
                              instructions: event.target.value,
                            }))
                          }
                          placeholder={gt`Standing rules and playbook injected whenever this role runs...`}
                          className={TEXTAREA_CLASS}
                        />
                      </Field>

                      <Section
                        key={`models:${currentRoleDraft.previousName ?? "new"}`}
                        title={<T>Model routing</T>}
                        hint={
                          currentRoleDraft.candidates.length > 0
                            ? gt`${{ count: currentRoleDraft.candidates.length }} pinned`
                            : gt`Automatic`
                        }
                        defaultOpen={currentRoleDraft.candidates.length > 0}
                      >
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Field id="role-max-tier" label={<T>Max escalation tier</T>}>
                            <select
                              id="role-max-tier"
                              value={currentRoleDraft.maxTier}
                              onChange={(event) =>
                                updateRoleDraft((draft) => ({
                                  ...draft,
                                  maxTier: event.target.value as PmPipelineTier | "",
                                }))
                              }
                              className={FIELD_CLASS}
                            >
                              <option value="">{gt`Default (up to frontier)`}</option>
                              <option value="small">{gt`Small`}</option>
                              <option value="mid">{gt`Mid`}</option>
                              <option value="frontier">{gt`Frontier`}</option>
                            </select>
                          </Field>
                          <Field id="role-effort" label={<T>Reasoning effort</T>}>
                            <select
                              id="role-effort"
                              value={currentRoleDraft.effort}
                              onChange={(event) =>
                                updateRoleDraft((draft) => ({
                                  ...draft,
                                  effort: toEffort(event.target.value) ?? "",
                                }))
                              }
                              className={FIELD_CLASS}
                            >
                              <option value="">{gt`Model default`}</option>
                              {EFFORT_LEVELS.map((choice) => (
                                <option key={choice} value={choice}>
                                  {choice}
                                </option>
                              ))}
                            </select>
                          </Field>
                        </div>

                        <div className="flex items-center gap-2">
                          <input
                            id="role-multimodal"
                            type="checkbox"
                            checked={currentRoleDraft.multimodal}
                            onChange={(event) =>
                              updateRoleDraft((draft) => ({
                                ...draft,
                                multimodal: event.target.checked,
                              }))
                            }
                            className="size-4 rounded border-input accent-primary"
                          />
                          <label
                            htmlFor="role-multimodal"
                            className="text-xs font-medium text-foreground"
                          >
                            <T>Prefer multimodal models (screenshots, diagrams, UI inspection)</T>
                          </label>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-1">
                          <p className="text-xs text-muted-foreground">
                            {currentRoleDraft.candidates.length === 0 ? (
                              <T>
                                Automatic tier routing is active. Pin one or more provider models if
                                this role should always prefer specific models.
                              </T>
                            ) : (
                              <T>Pinned models, tried in order.</T>
                            )}
                          </p>
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={addModelCandidate}
                          >
                            <PlusIcon className="size-3" aria-hidden />
                            <T>Pin model</T>
                          </Button>
                        </div>

                        {currentRoleDraft.candidates.map((candidate, index) => {
                          const matchingProvider = snapshot?.providers.find(
                            (provider) =>
                              provider.driver === candidate.provider ||
                              provider.instanceId === candidate.provider,
                          );
                          const providerModels = matchingProvider?.models ?? [];
                          const updateCandidate = (patch: Partial<PmPipelineCandidate>) =>
                            updateRoleDraft((draft) => ({
                              ...draft,
                              candidates: draft.candidates.map((item) =>
                                item._key === candidate._key ? { ...item, ...patch } : item,
                              ),
                            }));
                          return (
                            <div
                              key={candidate._key}
                              className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1.4fr_120px_auto]"
                            >
                              <select
                                aria-label={gt`Provider for model candidate ${{ index: index + 1 }}`}
                                value={candidate.provider}
                                onChange={(event) => {
                                  const nextProvider = event.target.value;
                                  const nextModel =
                                    snapshot?.providers.find(
                                      (p) =>
                                        p.driver === nextProvider || p.instanceId === nextProvider,
                                    )?.models[0]?.slug ?? candidate.model;
                                  updateRoleDraft((draft) => ({
                                    ...draft,
                                    candidates: draft.candidates.map((item) =>
                                      item._key === candidate._key
                                        ? {
                                            _key: item._key,
                                            provider: nextProvider,
                                            model: nextModel,
                                          }
                                        : item,
                                    ),
                                  }));
                                }}
                                className={FIELD_CLASS}
                              >
                                {(snapshot?.providers ?? []).map((provider) => (
                                  <option key={provider.instanceId} value={provider.driver}>
                                    {provider.displayName ?? provider.driver}
                                    {provider.enabled ? "" : ` (${gt`signed out`})`}
                                  </option>
                                ))}
                                {matchingProvider ? null : (
                                  <option value={candidate.provider}>{candidate.provider}</option>
                                )}
                              </select>

                              {providerModels.length > 0 ? (
                                <select
                                  aria-label={gt`Model for candidate ${{ index: index + 1 }}`}
                                  value={candidate.model}
                                  onChange={(event) =>
                                    updateCandidate({ model: event.target.value })
                                  }
                                  className={FIELD_CLASS}
                                >
                                  {providerModels.map((model) => (
                                    <option key={model.slug} value={model.slug}>
                                      {model.name} ({model.slug})
                                    </option>
                                  ))}
                                  {!providerModels.some(
                                    (model) => model.slug === candidate.model,
                                  ) ? (
                                    <option value={candidate.model}>{candidate.model}</option>
                                  ) : null}
                                </select>
                              ) : (
                                <Input
                                  aria-label={gt`Model slug for candidate ${{ index: index + 1 }}`}
                                  value={candidate.model}
                                  onChange={(event) =>
                                    updateCandidate({ model: event.target.value })
                                  }
                                />
                              )}

                              <select
                                aria-label={gt`Effort for candidate ${{ index: index + 1 }}`}
                                value={candidate.effort ?? ""}
                                onChange={(event) =>
                                  updateCandidate({ effort: toEffort(event.target.value) })
                                }
                                className={FIELD_CLASS}
                              >
                                <option value="">{gt`Default effort`}</option>
                                {EFFORT_LEVELS.map((choice) => (
                                  <option key={choice} value={choice}>
                                    {choice}
                                  </option>
                                ))}
                              </select>

                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                aria-label={gt`Remove model candidate`}
                                onClick={() =>
                                  updateRoleDraft((draft) => ({
                                    ...draft,
                                    candidates: draft.candidates.filter(
                                      (item) => item._key !== candidate._key,
                                    ),
                                  }))
                                }
                              >
                                <Trash2Icon className="size-3.5" aria-hidden />
                              </Button>
                            </div>
                          );
                        })}
                      </Section>

                      <Section
                        key={`skills:${currentRoleDraft.previousName ?? "new"}`}
                        title={<T>Skills</T>}
                        hint={
                          currentRoleDraft.skills.length > 0
                            ? currentRoleDraft.skills.join(", ")
                            : gt`None attached`
                        }
                      >
                        {currentRoleDraft.skills.length > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {currentRoleDraft.skills.map((skill) => (
                              <button
                                key={skill}
                                type="button"
                                aria-label={gt`Detach ${{ skill }}`}
                                onClick={() => toggleRoleSkill(skill)}
                                className="inline-flex items-center gap-1 rounded-full border border-primary/50 bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary transition hover:bg-primary/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                {skill}
                                <span aria-hidden>×</span>
                              </button>
                            ))}
                          </div>
                        ) : null}

                        <div className="flex gap-2">
                          <Input
                            aria-label={gt`Find a skill, or type a name or path to attach`}
                            value={customSkillInput}
                            onChange={(event) => setCustomSkillInput(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                                event.preventDefault();
                                addCustomSkill();
                              }
                            }}
                            placeholder={gt`Find a skill, or type a name or path to attach`}
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={!customSkillInput.trim()}
                            onClick={addCustomSkill}
                          >
                            <PlusIcon className="size-3.5" aria-hidden />
                            <T>Attach</T>
                          </Button>
                        </div>

                        {attachableSkills.length > 0 ? (
                          <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto">
                            {attachableSkills.map((skill) => (
                              <button
                                key={`${skill.scope}:${skill.name}`}
                                type="button"
                                onClick={() => {
                                  toggleRoleSkill(skill.name);
                                  setCustomSkillInput("");
                                }}
                                className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 text-xs text-muted-foreground transition hover:border-primary/40 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              >
                                <PlusIcon className="size-2.5" aria-hidden />
                                <span>{skill.name}</span>
                                <span className="text-3xs opacity-70">{skill.scope}</span>
                              </button>
                            ))}
                          </div>
                        ) : null}
                      </Section>

                      <Section
                        key={`context:${currentRoleDraft.previousName ?? "new"}`}
                        title={<T>Context and output</T>}
                        hint={parseLines(currentRoleDraft.contextFilesText).join(", ")}
                      >
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <Field
                            id="role-context-files"
                            label={<T>Repository context files (one path per line)</T>}
                          >
                            <textarea
                              id="role-context-files"
                              rows={3}
                              value={currentRoleDraft.contextFilesText}
                              onChange={(event) =>
                                updateRoleDraft((draft) => ({
                                  ...draft,
                                  contextFilesText: event.target.value,
                                }))
                              }
                              placeholder={gt`AGENTS.md
docs/architecture.md`}
                              className={cn(TEXTAREA_CLASS, "font-mono text-xs")}
                            />
                          </Field>
                          <Field id="role-output-contract" label={<T>Output contract</T>}>
                            <textarea
                              id="role-output-contract"
                              rows={3}
                              value={currentRoleDraft.outputContract}
                              onChange={(event) =>
                                updateRoleDraft((draft) => ({
                                  ...draft,
                                  outputContract: event.target.value,
                                }))
                              }
                              placeholder={gt`e.g. End with PASS or FAIL and list verification commands.`}
                              className={TEXTAREA_CLASS}
                            />
                          </Field>
                        </div>
                        <Field
                          id="role-toolkits"
                          label={<T>Toolkits (comma-separated, optional)</T>}
                        >
                          <Input
                            id="role-toolkits"
                            value={currentRoleDraft.toolkitsText}
                            onChange={(event) =>
                              updateRoleDraft((draft) => ({
                                ...draft,
                                toolkitsText: event.target.value,
                              }))
                            }
                            placeholder={gt`git, browser, tests`}
                          />
                        </Field>
                      </Section>
                    </form>
                  ) : null}
                </section>
              </div>
            ) : null}

            {activeTab === "skills" ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="w-full max-w-sm sm:w-72">
                      <label htmlFor="skills-search" className="sr-only">
                        <T>Filter skills</T>
                      </label>
                      <input
                        id="skills-search"
                        type="search"
                        value={skillFilter}
                        onChange={(event) => setSkillFilter(event.target.value)}
                        placeholder={gt`Filter skills by name, role, category, or path...`}
                        className={FIELD_CLASS}
                      />
                    </div>
                    {hasSkillCatalog ? (
                      <div
                        role="group"
                        aria-label={gt`Filter by model family`}
                        className="flex flex-wrap items-center gap-1"
                      >
                        {(
                          [
                            { id: "all", label: gt`All` },
                            { id: "claude", label: gt`Claude` },
                            { id: "codex", label: gt`Codex` },
                            { id: "gemini", label: gt`Gemini` },
                          ] as const
                        ).map((family) => (
                          <Button
                            key={family.id}
                            type="button"
                            size="xs"
                            variant={skillFamilyFilter === family.id ? "secondary" : "outline"}
                            aria-pressed={skillFamilyFilter === family.id}
                            onClick={() => setSkillFamilyFilter(family.id)}
                          >
                            {family.label}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Skill Database matched by role &amp; Big-3 model family (Claude, Codex,
                      Gemini), enriched with SKILL.md files from .pipelines/skills, .agents/skills,
                      and .claude/skills.
                    </T>
                  </p>
                </div>

                {hasSkillCatalog ? (
                  filteredCatalogSkills.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                      <T>No matching skills in the Skill Database.</T>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      {filteredCatalogSkills.map((skill) => {
                        const matchedRoles = [
                          ...new Set([
                            ...skill.roles,
                            ...(snapshot?.roles ?? [])
                              .filter((entry) => entry.role.skills?.includes(skill.name))
                              .map((entry) => entry.role.name),
                          ]),
                        ];
                        const guidanceFamilies: ReadonlyArray<{
                          readonly id: PmModelFamily;
                          readonly label: string;
                        }> = [
                          { id: "claude", label: gt`Claude` },
                          { id: "codex", label: gt`Codex` },
                          { id: "gemini", label: gt`Gemini` },
                        ];
                        const visibleGuidance = guidanceFamilies.filter(
                          (f) =>
                            (skillFamilyFilter === "all" || skillFamilyFilter === f.id) &&
                            Boolean(skill.familyGuidance?.[f.id]),
                        );
                        return (
                          <div
                            key={skill.name}
                            className="flex flex-col gap-2 rounded-lg border border-border bg-card p-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <h3 className="truncate text-sm font-medium text-foreground">
                                  {skill.title}
                                </h3>
                                <p className="truncate font-mono text-2xs text-muted-foreground">
                                  {skill.name}
                                </p>
                              </div>
                              <div className="flex shrink-0 items-center gap-1">
                                <Badge variant="outline" size="sm">
                                  {skill.category}
                                </Badge>
                                <Badge
                                  variant={skill.hasDiskSkill ? "secondary" : "outline"}
                                  size="sm"
                                >
                                  {skill.hasDiskSkill ? <T>SKILL.md</T> : <T>Built-in</T>}
                                </Badge>
                              </div>
                            </div>

                            <p className="text-xs text-muted-foreground">{skill.description}</p>

                            <div className="flex flex-wrap items-center gap-1">
                              {guidanceFamilies
                                .filter((f) => skill.families.includes(f.id))
                                .map((f) => (
                                  <Badge key={f.id} variant="secondary" size="sm">
                                    {f.label}
                                  </Badge>
                                ))}
                            </div>

                            <div className="flex flex-wrap items-center gap-1">
                              {matchedRoles.length > 0 ? (
                                matchedRoles.map((roleName) => (
                                  <Badge key={roleName} variant="outline" size="sm">
                                    {roleName}
                                  </Badge>
                                ))
                              ) : (
                                <span className="text-2xs text-muted-foreground">
                                  <T>Available to attach to any role or thread</T>
                                </span>
                              )}
                            </div>

                            {visibleGuidance.length > 0 ? (
                              <div className="mt-auto space-y-1 border-t border-border/60 pt-2">
                                {visibleGuidance.map((f) => (
                                  <p key={f.id} className="text-2xs text-muted-foreground">
                                    <span className="font-medium text-foreground">{f.label}:</span>{" "}
                                    {skill.familyGuidance?.[f.id]}
                                  </p>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )
                ) : filteredSkills.length === 0 ? (
                  <div className="rounded-lg border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
                    <T>No matching SKILL.md files found.</T>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredSkills.map((skill) => {
                      const usedByRoles = (snapshot?.roles ?? [])
                        .filter((entry) => entry.role.skills?.includes(skill.name))
                        .map((entry) => entry.role.name);
                      return (
                        <div
                          key={`${skill.scope}:${skill.name}`}
                          className="flex flex-col gap-1.5 rounded-lg border border-border bg-card p-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {skill.name}
                            </span>
                            <Badge variant="outline" size="sm">
                              {skill.scope}
                            </Badge>
                          </div>
                          <p className="truncate font-mono text-2xs text-muted-foreground">
                            {skill.path}
                          </p>
                          <div className="flex flex-wrap items-center gap-1 pt-1">
                            {usedByRoles.length > 0 ? (
                              usedByRoles.map((roleName) => (
                                <Badge key={roleName} variant="secondary" size="sm">
                                  {roleName}
                                </Badge>
                              ))
                            ) : (
                              <span className="text-2xs text-muted-foreground">
                                <T>Available to attach to any role or thread</T>
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </WorkspacePageContainer>
    </ScrollArea>
  );
}
