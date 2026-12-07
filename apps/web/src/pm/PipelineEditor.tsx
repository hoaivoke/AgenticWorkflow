import type { PmPipelineStage, PmWorkspacePipelinesSnapshot } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  EllipsisIcon,
  GitBranchIcon,
  HandIcon,
  LayersIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  ShuffleIcon,
  TerminalIcon,
  Trash2Icon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../components/ui/collapsible";
import { Input } from "../components/ui/input";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../components/ui/menu";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Textarea } from "../components/ui/textarea";
import { cn } from "../lib/utils";
import {
  moveItem,
  removeStage,
  renameStage,
  resolvedModelLabel,
  stageKey,
  uniqueStageId,
  type PipelineDraft,
  type StageDraft,
} from "./pipelinesStudio.logic";
import { EditorTitle, FieldLabel } from "./studioParts";

const NO_ROLE = "\u0000none";
const NONE = "\u0000none";

export function PipelineEditor(props: {
  readonly draft: PipelineDraft;
  readonly snapshot: PmWorkspacePipelinesSnapshot | null;
  readonly source: string;
  readonly onChange: (updater: (draft: PipelineDraft) => PipelineDraft) => void;
  readonly onRun: () => void;
  readonly running: boolean;
  readonly menu: ReactNode;
}) {
  const gt = useGT();
  const { draft, onChange } = props;
  const [openKey, setOpenKey] = useState<string | null>(null);

  const setStages = (stages: (current: ReadonlyArray<StageDraft>) => ReadonlyArray<StageDraft>) =>
    onChange((current) => ({ ...current, stages: stages(current.stages) }));
  const patchStage = (index: number, patch: Partial<PmPipelineStage>) =>
    setStages((stages) =>
      stages.map((stage, position) => (position === index ? { ...stage, ...patch } : stage)),
    );

  const addStage = () => {
    const key = stageKey();
    setStages((stages) => [
      ...stages,
      {
        key,
        id: uniqueStageId(stages, `stage-${stages.length + 1}`),
        role: props.snapshot?.roles[0]?.role.name,
        goal: "",
      },
    ]);
    setOpenKey(key);
  };

  return (
    <div className="flex flex-col gap-6">
      <EditorTitle
        name={draft.name}
        description={draft.description}
        source={props.source}
        onName={(name) => onChange((current) => ({ ...current, name }))}
        onDescription={(description) => onChange((current) => ({ ...current, description }))}
        actions={
          <>
            <Button type="button" size="sm" disabled={props.running} onClick={props.onRun}>
              <PlayIcon className="size-3.5" aria-hidden />
              <T>Run</T>
            </Button>
            {props.menu}
          </>
        }
      />

      <ol aria-label={gt`Stages`} className="relative flex flex-col gap-2">
        {draft.stages.map((stage, index) => (
          <StageRow
            key={stage.key}
            stage={stage}
            index={index}
            stages={draft.stages}
            snapshot={props.snapshot}
            open={openKey === stage.key}
            onToggle={() => setOpenKey(openKey === stage.key ? null : stage.key)}
            onPatch={(patch) => patchStage(index, patch)}
            onRename={(id) => setStages((stages) => renameStage(stages, index, id))}
            onMove={(to) => setStages((stages) => moveItem(stages, index, to))}
            onRemove={() => setStages((stages) => removeStage(stages, index))}
          />
        ))}
      </ol>
      <div className="-mt-4">
        <Button type="button" variant="ghost" size="sm" onClick={addStage}>
          <PlusIcon className="size-3.5" aria-hidden />
          <T>Add stage</T>
        </Button>
      </div>

      <Collapsible>
        <CollapsibleTrigger className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <ChevronRightIcon className="size-3.5 [[data-panel-open]_&]:rotate-90" aria-hidden />
          <T>When to use it and retries</T>
        </CollapsibleTrigger>
        <CollapsiblePanel>
          <div className="grid grid-cols-1 gap-3 pt-3 sm:grid-cols-[minmax(0,1fr)_9rem_9rem]">
            <div className="space-y-1">
              <FieldLabel htmlFor="pipeline-when">
                <T>Suggest it for</T>
              </FieldLabel>
              <Input
                id="pipeline-when"
                size="sm"
                value={draft.when ?? ""}
                placeholder={gt`e.g. Multi-file features`}
                onChange={(event) =>
                  onChange((current) => ({ ...current, when: event.target.value }))
                }
              />
            </div>
            <RetryField
              id="pipeline-escalate"
              label={gt`Stronger model after`}
              value={draft.escalateAfter}
              onChange={(escalateAfter) => onChange((current) => ({ ...current, escalateAfter }))}
            />
            <RetryField
              id="pipeline-replan"
              label={gt`Replan after`}
              value={draft.replanAfter}
              onChange={(replanAfter) => onChange((current) => ({ ...current, replanAfter }))}
            />
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </div>
  );
}

function RetryField(props: {
  readonly id: string;
  readonly label: string;
  readonly value: number | undefined;
  readonly onChange: (value: number | undefined) => void;
}) {
  const gt = useGT();
  return (
    <div className="space-y-1">
      <FieldLabel htmlFor={props.id}>{props.label}</FieldLabel>
      <div className="flex items-center gap-1.5">
        <Input
          id={props.id}
          size="sm"
          type="number"
          min={1}
          max={10}
          className="w-16"
          value={props.value ?? ""}
          onChange={(event) => {
            const value = Math.floor(Number(event.target.value));
            props.onChange(event.target.value && value >= 1 ? value : undefined);
          }}
        />
        <span className="text-xs text-muted-foreground">{gt`failures`}</span>
      </div>
    </div>
  );
}

function StageRow(props: {
  readonly stage: StageDraft;
  readonly index: number;
  readonly stages: ReadonlyArray<StageDraft>;
  readonly snapshot: PmWorkspacePipelinesSnapshot | null;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly onPatch: (patch: Partial<PmPipelineStage>) => void;
  readonly onRename: (id: string) => void;
  readonly onMove: (to: number) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { stage, index } = props;
  const model = resolvedModelLabel(props.snapshot, stage.role);
  const roleItems = [
    { value: NO_ROLE, label: gt`No agent (checks only)` },
    ...(props.snapshot?.roles ?? []).map((entry) => ({
      value: entry.role.name,
      label: entry.role.name,
    })),
  ];
  const others = props.stages.filter((other) => other.key !== stage.key);
  const idField = `stage-${stage.key}-id`;
  const goalField = `stage-${stage.key}-goal`;

  return (
    <li
      className={cn(
        "group rounded-xl border bg-card transition-colors",
        props.open ? "border-primary/50 shadow-sm" : "border-border hover:border-primary/30",
      )}
    >
      <div className="flex items-start gap-3 px-3.5 py-3">
        <button
          type="button"
          aria-expanded={props.open}
          onClick={props.onToggle}
          className="flex min-w-0 flex-1 items-start gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-2xs font-semibold text-muted-foreground">
            {index + 1}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <span className="text-sm font-medium text-foreground">
                {stage.id || gt`Untitled`}
              </span>
              <span className="text-xs text-muted-foreground">
                {stage.role ?? gt`checks only`}
                {model ? <span className="text-muted-foreground/60"> · {model}</span> : null}
              </span>
            </span>
            {!props.open ? (
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {stage.goal}
              </span>
            ) : null}
          </span>
          <StageFlags stage={stage} />
        </button>
        <StageMenu
          stage={stage}
          index={index}
          count={props.stages.length}
          others={others}
          onPatch={props.onPatch}
          onMove={props.onMove}
          onRemove={props.onRemove}
        />
      </div>

      {props.open ? (
        <div className="space-y-3 border-t border-border/70 px-3.5 pt-3 pb-3.5 pl-11.5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <FieldLabel htmlFor={idField}>
                <T>Name</T>
              </FieldLabel>
              <Input
                id={idField}
                size="sm"
                value={stage.id}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                onChange={(event) => props.onRename(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <FieldLabel>
                <T>Agent role</T>
              </FieldLabel>
              <Select
                items={roleItems}
                value={stage.role ?? NO_ROLE}
                onValueChange={(value) => {
                  if (value === null) return;
                  props.onPatch({ role: value === NO_ROLE ? undefined : value });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Agent role`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  {roleItems.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          </div>
          <div className="space-y-1">
            <FieldLabel htmlFor={goalField}>
              <T>What this stage does</T>
            </FieldLabel>
            <Textarea
              id={goalField}
              size="sm"
              rows={2}
              value={stage.goal}
              onChange={(event) => props.onPatch({ goal: event.target.value })}
            />
          </div>
          <FileOnlyNote stage={stage} />
        </div>
      ) : null}
    </li>
  );
}

/** Small marks for the options a stage has set, so the list reads at a glance. */
function StageFlags(props: { readonly stage: PmPipelineStage }) {
  const gt = useGT();
  const { stage } = props;
  const flags: Array<{ icon: ReactNode; label: string }> = [];
  if (stage.workspace === "worktree")
    flags.push({ icon: <GitBranchIcon />, label: gt`Own git worktree` });
  if (stage.parallel && stage.parallel > 1)
    flags.push({
      icon: <LayersIcon />,
      label: gt`${{ count: stage.parallel }} agents in parallel`,
    });
  if (stage.approval) flags.push({ icon: <HandIcon />, label: gt`Waits for your approval` });
  if (stage.differentProviderFrom)
    flags.push({
      icon: <ShuffleIcon />,
      label: gt`Different provider than ${{ stage: stage.differentProviderFrom }}`,
    });
  if (stage.onFail)
    flags.push({
      icon: <RotateCcwIcon />,
      label: gt`On failure, back to ${{ stage: stage.onFail }}`,
    });
  if (stage.run?.length) flags.push({ icon: <TerminalIcon />, label: gt`Runs check commands` });
  if (flags.length === 0) return null;
  return (
    <span className="mt-0.5 flex shrink-0 items-center gap-1.5 text-muted-foreground/70 [&_svg]:size-3.5">
      {flags.map((flag) => (
        <span key={flag.label} role="img" aria-label={flag.label}>
          {flag.icon}
        </span>
      ))}
    </span>
  );
}

/** Options the editor does not offer stay in the YAML file; say so instead of hiding them. */
function FileOnlyNote(props: { readonly stage: PmPipelineStage }) {
  const gt = useGT();
  const { stage } = props;
  const parts = [
    stage.reads?.length ? gt`reads ${{ files: stage.reads.join(", ") }}` : null,
    stage.produces?.length ? gt`writes ${{ files: stage.produces.join(", ") }}` : null,
    stage.run?.length ? gt`runs ${{ commands: stage.run.join(" && ") }}` : null,
    stage.parallel && stage.parallel > 1 ? gt`${{ count: stage.parallel }} in parallel` : null,
    stage.foreach ? gt`one agent per task` : null,
    stage.skipWhen ? gt`skipped when ${{ condition: stage.skipWhen }}` : null,
  ].filter((part) => part !== null);
  if (parts.length === 0) return null;
  return (
    <p className="text-2xs leading-relaxed text-muted-foreground/70">
      <T>
        Set in the YAML file: <Var>{parts.join(" · ")}</Var>
      </T>
    </p>
  );
}

function StageMenu(props: {
  readonly stage: StageDraft;
  readonly index: number;
  readonly count: number;
  readonly others: ReadonlyArray<StageDraft>;
  readonly onPatch: (patch: Partial<PmPipelineStage>) => void;
  readonly onMove: (to: number) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const { stage, index } = props;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Stage options`}
          />
        }
      >
        <EllipsisIcon aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem disabled={index === 0} onClick={() => props.onMove(index - 1)}>
          <ArrowUpIcon aria-hidden />
          <T>Move up</T>
        </MenuItem>
        <MenuItem disabled={index >= props.count - 1} onClick={() => props.onMove(index + 1)}>
          <ArrowDownIcon aria-hidden />
          <T>Move down</T>
        </MenuItem>
        <MenuSeparator />
        <MenuCheckboxItem
          checked={stage.workspace === "worktree"}
          onCheckedChange={(checked) =>
            props.onPatch({ workspace: checked ? "worktree" : undefined })
          }
        >
          <T>Work in its own git worktree</T>
        </MenuCheckboxItem>
        <MenuCheckboxItem
          checked={stage.approval === true}
          onCheckedChange={(checked) => props.onPatch({ approval: checked || undefined })}
        >
          <T>Wait for my approval after it</T>
        </MenuCheckboxItem>
        <StageChoice
          label={gt`If it fails, go back to`}
          value={stage.onFail}
          stages={props.others}
          onChange={(onFail) => props.onPatch({ onFail })}
        />
        <StageChoice
          label={gt`Use a different provider than`}
          value={stage.differentProviderFrom}
          stages={props.others}
          onChange={(differentProviderFrom) => props.onPatch({ differentProviderFrom })}
        />
        <MenuSeparator />
        <MenuItem variant="destructive" disabled={props.count <= 1} onClick={props.onRemove}>
          <Trash2Icon aria-hidden />
          <T>Remove stage</T>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function StageChoice(props: {
  readonly label: string;
  readonly value: string | undefined;
  readonly stages: ReadonlyArray<StageDraft>;
  readonly onChange: (value: string | undefined) => void;
}) {
  return (
    <MenuSub>
      <MenuSubTrigger>
        <span className="flex-1">{props.label}</span>
        {props.value ? <span className="text-xs text-muted-foreground">{props.value}</span> : null}
      </MenuSubTrigger>
      <MenuSubPopup>
        <MenuRadioGroup
          value={props.value ?? NONE}
          onValueChange={(value: string) => props.onChange(value === NONE ? undefined : value)}
        >
          <MenuRadioItem value={NONE}>
            <T>Nothing</T>
          </MenuRadioItem>
          {props.stages.map((stage) => (
            <MenuRadioItem key={stage.key} value={stage.id}>
              <Var>{stage.id}</Var>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuSubPopup>
    </MenuSub>
  );
}
