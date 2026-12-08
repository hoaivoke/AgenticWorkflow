import type { PmPipelineEntry, PmPipelineRoleEntry } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { msg, T, useGT } from "gt-react";
import { PlusIcon, SearchIcon, TriangleAlertIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import { WorkspacePageContainer } from "../components/WorkspacePageContainer";
import { Button } from "../components/ui/button";
import { ScrollArea } from "../components/ui/scroll-area";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { toastManager } from "../components/ui/toast";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { m } from "../i18n/messages";
import { cn } from "../lib/utils";
import { useProjects } from "../state/entities";
import { runPmCommand } from "./actions";
import { PipelineEditor } from "./PipelineEditor";
import {
  autoMatchedCatalogSkills,
  draftToPipeline,
  draftToRole,
  pipelineToDraft,
  roleToDraft,
  stageKey,
  type PipelineDraft,
  type RoleDraft,
} from "./pipelinesStudio.logic";
import { RoleEditor } from "./RoleEditor";
import { pmCommands, usePipelinesSnapshot } from "./state";
import { ItemMenu, SaveBar } from "./studioParts";

type Tab = "pipelines" | "roles";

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
  const without = (name: string) => (previous: Readonly<Record<string, Draft>>) =>
    Object.fromEntries(Object.entries(previous).filter(([key]) => key !== name));
  return {
    key,
    entry,
    current: draft ?? (entry ? toDraft(entry) : null),
    dirty: draft !== undefined,
    isNew: key === NEW_DRAFT_KEY,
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

function newPipeline(defaultRole: string | undefined): PipelineDraft {
  return {
    previousName: undefined,
    name: "my-pipeline",
    description: m(msg("Describe what this workflow builds or verifies.")),
    stages: [
      {
        key: stageKey(),
        id: "plan",
        role: defaultRole,
        goal: m(msg("Inspect the codebase and draft a clear implementation plan.")),
      },
      {
        key: stageKey(),
        id: "build",
        role: "builder",
        goal: m(msg("Implement the plan and run targeted checks.")),
      },
      {
        key: stageKey(),
        id: "review",
        role: "reviewer",
        goal: m(msg("Review the diff and report PASS or FAIL with concrete issues.")),
        differentProviderFrom: "build",
        onFail: "build",
      },
    ],
  };
}

function newRole(): RoleDraft {
  return {
    previousName: undefined,
    name: "my-role",
    description: m(msg("Describe what this role is responsible for.")),
    tier: "mid",
    access: "write",
  };
}

export function PipelinesStudioPage() {
  const gt = useGT();
  const handleNewThread = useNewThreadHandler();
  const projects = useProjects().filter((project) => !project.isScratch);
  const [projectKey, setProjectKey] = useState("");
  const keyOf = (project: (typeof projects)[number]) => `${project.environmentId}:${project.id}`;
  const project =
    projects.find((candidate) => keyOf(candidate) === projectKey) ?? projects[0] ?? null;
  const environmentId = project?.environmentId ?? null;
  const projectId = project?.id ?? null;

  const snapshotQuery = usePipelinesSnapshot(environmentId, projectId);
  const snapshot = snapshotQuery.data ?? null;

  const [tab, setTab] = useState<Tab>("pipelines");
  const [roleFilter, setRoleFilter] = useState("");
  const [saving, setSaving] = useState(false);
  const [launching, setLaunching] = useState(false);

  const pipelines = useDraftSelection<PmPipelineEntry, PipelineDraft>(
    snapshot?.pipelines,
    (entry) => entry.pipeline.name,
    (entry) => pipelineToDraft(entry.pipeline),
  );
  const roles = useDraftSelection<PmPipelineRoleEntry, RoleDraft>(
    snapshot?.roles,
    (entry) => entry.role.name,
    (entry) => roleToDraft(entry.role),
  );
  const active = tab === "pipelines" ? pipelines : roles;

  const switchProject = (key: string) => {
    setProjectKey(key);
    pipelines.reset();
    roles.reset();
  };

  const sourceLabel = (
    entry: { readonly source: string; readonly isOverridden: boolean } | null,
    folder: "pipelines" | "roles",
    name: string,
  ) => {
    if (!entry) return gt`New · saves to .pipelines/${{ folder }}/${{ name }}.yaml`;
    return entry.isOverridden
      ? entry.source
      : gt`Built-in · saving makes a copy in .pipelines/${{ folder }}/`;
  };

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!environmentId || !projectId || saving) return;
    if (tab === "pipelines") {
      const draft = pipelines.current;
      const pipeline = draft ? draftToPipeline(draft) : null;
      if (!draft || !pipeline) {
        toastManager.add({ type: "error", title: gt`Add a name and a description first` });
        return;
      }
      setSaving(true);
      const saved = await runPmCommand(
        pmCommands.pipelineSave,
        {
          environmentId,
          input: {
            projectId,
            pipeline,
            ...(draft.previousName ? { previousName: draft.previousName } : {}),
          },
        },
        gt`Could not save pipeline`,
      );
      setSaving(false);
      if (saved === null) return;
      pipelines.settle(pipeline.name);
    } else {
      const draft = roles.current;
      const role = draft ? draftToRole(draft) : null;
      if (!draft || !role) {
        toastManager.add({ type: "error", title: gt`Add a name and a description first` });
        return;
      }
      setSaving(true);
      const saved = await runPmCommand(
        pmCommands.roleSave,
        {
          environmentId,
          input: {
            projectId,
            role,
            ...(draft.previousName ? { previousName: draft.previousName } : {}),
          },
        },
        gt`Could not save role`,
      );
      setSaving(false);
      if (saved === null) return;
      roles.settle(role.name);
    }
    snapshotQuery.refresh();
    toastManager.add({ type: "success", title: gt`Saved` });
  };

  const remove = async () => {
    if (!environmentId || !projectId || saving) return;
    const name = active.current?.previousName;
    if (!name) return;
    setSaving(true);
    const removed = await runPmCommand(
      tab === "pipelines" ? pmCommands.pipelineDelete : pmCommands.roleDelete,
      { environmentId, input: { projectId, name } },
      gt`Could not remove the project copy`,
    );
    setSaving(false);
    if (removed === null) return;
    active.settle(null);
    snapshotQuery.refresh();
  };

  /** A new thread in this project with the prompt filled in, ready for the user to send. */
  const openThread = async (prompt: string) => {
    if (!environmentId || !projectId || launching) return;
    setLaunching(true);
    await handleNewThread(scopeProjectRef(environmentId, projectId), { prompt }).catch(() => null);
    setLaunching(false);
  };
  const askAgent = () => {
    const name = active.current?.name ?? "";
    const target = tab === "roles" ? `the "${name}" role` : `the "${name}" pipeline`;
    void openThread(
      `/solo Review this project's pipelines and roles (the YAML under .pipelines/, and \`swarm\` actions "pipelines" and "roles"). Suggest improvements to ${target}: stages, roles, model tiers, skills and instructions. Once I agree, edit the files under .pipelines/.`,
    );
  };

  const pipelineEntry = pipelines.isNew ? null : pipelines.entry;
  const roleEntry = roles.isNew ? null : roles.entry;
  const activeEntry = tab === "pipelines" ? pipelineEntry : roleEntry;
  const removeLabel = activeEntry?.isOverridden
    ? activeEntry.isBuiltIn
      ? gt`Reset to built-in`
      : tab === "pipelines"
        ? gt`Delete pipeline`
        : gt`Delete role`
    : null;
  const menu = (
    <ItemMenu
      onAskAgent={askAgent}
      removeLabel={removeLabel}
      onRemove={() => void remove()}
      disabled={saving || launching}
    />
  );

  const roleNeedle = roleFilter.trim().toLowerCase();
  const listItems =
    tab === "pipelines"
      ? (snapshot?.pipelines ?? []).map((entry) => ({
          name: entry.pipeline.name,
          detail: entry.pipeline.description,
          isProject: entry.isOverridden,
          skillCount: 0,
        }))
      : (snapshot?.roles ?? [])
          .filter(
            (entry) =>
              !roleNeedle ||
              entry.role.name.toLowerCase().includes(roleNeedle) ||
              entry.role.description.toLowerCase().includes(roleNeedle),
          )
          .map((entry) => ({
            name: entry.role.name,
            detail: entry.role.description,
            isProject: entry.isOverridden,
            skillCount:
              (entry.role.skills?.length ?? 0) +
              autoMatchedCatalogSkills(snapshot, entry.role.name, entry.role.skills ?? []).length,
          }));
  const projectItems = projects.map((candidate) => ({
    value: keyOf(candidate),
    label: candidate.title,
  }));

  return (
    <ScrollArea className="h-full min-h-0 flex-1">
      <WorkspacePageContainer width="expanded" className="gap-6">
        <header className="flex flex-wrap items-center gap-3">
          <h1 className="text-lg font-semibold tracking-tight text-foreground">
            <T>Pipelines</T>
          </h1>
          <ToggleGroup
            aria-label={gt`Show`}
            value={[tab]}
            onValueChange={(next) => {
              if (next[0] === "pipelines" || next[0] === "roles") setTab(next[0]);
            }}
          >
            <Toggle value="pipelines">
              <T>Pipelines</T>
            </Toggle>
            <Toggle value="roles">
              <T>Roles</T>
            </Toggle>
          </ToggleGroup>
          {projects.length > 1 && project ? (
            <Select
              items={projectItems}
              value={keyOf(project)}
              onValueChange={(value) => {
                if (value !== null) switchProject(value);
              }}
            >
              <SelectTrigger size="sm" className="ml-auto w-52" aria-label={gt`Project`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {projectItems.map((item) => (
                  <SelectItem key={item.value} value={item.value}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
        </header>

        {!project ? (
          <p className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            <T>Add a project first to set up its pipelines and roles.</T>
          </p>
        ) : (
          <>
            {snapshot && snapshot.problems.length > 0 ? (
              <div
                role="alert"
                className="flex gap-2.5 rounded-xl border border-warning/40 bg-warning/8 px-3.5 py-2.5 text-xs text-warning-foreground"
              >
                <TriangleAlertIcon className="mt-px size-3.5 shrink-0" aria-hidden />
                <div>
                  <p className="font-medium">
                    <T>Some files in .pipelines/ were ignored</T>
                  </p>
                  <ul className="mt-1 space-y-0.5">
                    {snapshot.problems.map((problem) => (
                      <li key={problem}>{problem}</li>
                    ))}
                  </ul>
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 gap-8 md:grid-cols-[13rem_minmax(0,1fr)]">
              <nav
                aria-label={tab === "pipelines" ? gt`Pipelines` : gt`Roles`}
                className="flex flex-col gap-0.5"
              >
                {tab === "roles" ? (
                  <div className="relative mb-1.5">
                    <SearchIcon
                      className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                      aria-hidden
                    />
                    <input
                      type="search"
                      aria-label={gt`Filter roles`}
                      value={roleFilter}
                      onChange={(event) => setRoleFilter(event.target.value)}
                      placeholder={gt`Filter roles…`}
                      className="w-full rounded-md border border-input bg-background py-1 pr-2.5 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  </div>
                ) : null}
                {active.isNew ? (
                  <ListItem
                    name={active.current?.name ?? ""}
                    selected
                    dirty
                    isProject
                    skillCount={0}
                    onSelect={() => undefined}
                  />
                ) : null}
                {listItems.map((item) => (
                  <ListItem
                    key={item.name}
                    name={item.name}
                    selected={active.key === item.name}
                    dirty={active.hasDraft(item.name)}
                    isProject={item.isProject}
                    skillCount={item.skillCount}
                    onSelect={() => active.select(item.name)}
                  />
                ))}
                <Button
                  type="button"
                  variant="ghost-muted"
                  size="sm"
                  className="mt-1 justify-start"
                  onClick={() =>
                    tab === "pipelines"
                      ? pipelines.startNew(() => newPipeline(snapshot?.roles[0]?.role.name))
                      : roles.startNew(newRole)
                  }
                >
                  <PlusIcon className="size-3.5" aria-hidden />
                  {tab === "pipelines" ? gt`New pipeline` : gt`New role`}
                </Button>
              </nav>

              <form onSubmit={(event) => void save(event)} className="flex min-w-0 flex-col gap-6">
                {tab === "pipelines" && pipelines.current ? (
                  <PipelineEditor
                    key={pipelines.key}
                    draft={pipelines.current}
                    snapshot={snapshot}
                    source={sourceLabel(pipelineEntry, "pipelines", pipelines.current.name)}
                    onChange={pipelines.edit}
                    running={launching || pipelines.isNew}
                    onRun={() =>
                      void openThread(`/swarm --pipeline ${pipelines.current?.name ?? ""} `)
                    }
                    menu={menu}
                  />
                ) : null}
                {tab === "roles" && roles.current ? (
                  <RoleEditor
                    key={roles.key}
                    draft={roles.current}
                    snapshot={snapshot}
                    source={sourceLabel(roleEntry, "roles", roles.current.name)}
                    onChange={roles.edit}
                    menu={menu}
                  />
                ) : null}
                <SaveBar
                  dirty={active.dirty}
                  saving={saving}
                  onDiscard={() => active.settle(active.isNew ? null : active.key)}
                />
              </form>
            </div>
          </>
        )}
      </WorkspacePageContainer>
    </ScrollArea>
  );
}

function ListItem(props: {
  readonly name: string;
  readonly selected: boolean;
  readonly dirty: boolean;
  readonly isProject: boolean;
  readonly skillCount: number;
  readonly onSelect: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-current={props.selected ? "page" : undefined}
      onClick={props.onSelect}
      className={cn(
        "flex items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.selected
          ? "bg-accent font-medium text-foreground"
          : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
      )}
    >
      <span className="min-w-0 flex-1 truncate">{props.name || gt`Untitled`}</span>
      {props.dirty ? (
        <span
          role="img"
          aria-label={gt`Unsaved changes`}
          className="size-1.5 shrink-0 rounded-full bg-warning"
        />
      ) : props.isProject ? (
        <span className="shrink-0 text-2xs text-muted-foreground/70">
          <T>project</T>
        </span>
      ) : props.skillCount > 0 ? (
        <span className="shrink-0 text-2xs tabular-nums text-muted-foreground/70">
          {props.skillCount}
        </span>
      ) : null}
    </button>
  );
}
