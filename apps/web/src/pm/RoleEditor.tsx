import type { PmPipelineTier, PmWorkspacePipelinesSnapshot } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSearchInput, MenuTrigger } from "../components/ui/menu";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { Toggle, ToggleGroup } from "../components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import {
  autoMatchedCatalogSkills,
  resolvedModelLabel,
  type RoleDraft,
} from "./pipelinesStudio.logic";
import { EditorTitle, FieldLabel } from "./studioParts";

const TIERS: ReadonlyArray<PmPipelineTier> = ["small", "mid", "frontier"];

export function RoleEditor(props: {
  readonly draft: RoleDraft;
  readonly snapshot: PmWorkspacePipelinesSnapshot | null;
  readonly source: string;
  readonly onChange: (updater: (draft: RoleDraft) => RoleDraft) => void;
  readonly menu: ReactNode;
}) {
  const gt = useGT();
  const { draft, onChange } = props;
  const model = resolvedModelLabel(props.snapshot, draft.previousName);
  const tierLabel: Record<PmPipelineTier, string> = {
    small: gt`Small`,
    mid: gt`Mid`,
    frontier: gt`Frontier`,
  };
  const skills = draft.skills ?? [];
  const autoMatched = autoMatchedCatalogSkills(props.snapshot, draft.name, skills);
  const allSkillNames = [...skills, ...autoMatched.map((skill) => skill.name)];
  const fileOnly = [
    draft.candidates?.length ? gt`pinned models` : null,
    draft.maxTier ? gt`max tier` : null,
    draft.effort ? gt`effort` : null,
    draft.multimodal ? gt`multimodal` : null,
    draft.contextFiles?.length ? gt`context files` : null,
    draft.toolkits?.length ? gt`toolkits` : null,
    draft.outputContract ? gt`output contract` : null,
  ].filter((part) => part !== null);

  return (
    <div className="flex flex-col gap-6">
      <EditorTitle
        name={draft.name}
        description={draft.description}
        source={props.source}
        onName={(name) => onChange((current) => ({ ...current, name }))}
        onDescription={(description) => onChange((current) => ({ ...current, description }))}
        actions={props.menu}
      />

      <div className="divide-y divide-border/70 rounded-xl border border-border bg-card">
        <Row
          label={gt`Model size`}
          hint={model ? gt`Right now: ${{ model }}` : gt`Bigger models for harder work`}
        >
          <ToggleGroup
            aria-label={gt`Model size`}
            value={[draft.tier]}
            onValueChange={(next) => {
              const tier = TIERS.find((candidate) => candidate === next[0]);
              if (tier) onChange((current) => ({ ...current, tier }));
            }}
          >
            {TIERS.map((tier) => (
              <Toggle key={tier} value={tier}>
                {tierLabel[tier]}
              </Toggle>
            ))}
          </ToggleGroup>
        </Row>
        <Row
          label={gt`Can edit files`}
          hint={gt`Off for reviewers and planners that only read`}
          htmlFor="role-access"
        >
          <Switch
            id="role-access"
            checked={draft.access === "write"}
            onCheckedChange={(checked) =>
              onChange((current) => ({ ...current, access: checked ? "write" : "read-only" }))
            }
          />
        </Row>
      </div>

      <div className="space-y-1.5">
        <FieldLabel htmlFor="role-instructions">
          <T>Instructions</T>
        </FieldLabel>
        <Textarea
          id="role-instructions"
          rows={5}
          value={draft.instructions ?? ""}
          placeholder={gt`Standing rules added above every brief this role gets`}
          onChange={(event) =>
            onChange((current) => ({ ...current, instructions: event.target.value }))
          }
        />
      </div>

      <div className="space-y-1.5">
        <FieldLabel>
          <T>Skills</T>
        </FieldLabel>
        <div className="flex flex-wrap items-center gap-1.5">
          {autoMatched.map((skill) => (
            <Tooltip key={skill.name}>
              <TooltipTrigger
                render={
                  <span className="inline-flex cursor-default items-center gap-1 rounded-md border border-border/80 bg-secondary/40 px-2 py-0.5 text-xs text-foreground">
                    {skill.name}
                    <span className="text-3xs text-muted-foreground">
                      <T>auto</T>
                    </span>
                  </span>
                }
              />
              <TooltipPopup className="max-w-xs">
                <p className="font-medium">{skill.title}</p>
                <p className="text-muted-foreground">{skill.description}</p>
              </TooltipPopup>
            </Tooltip>
          ))}
          {skills.map((skill) => (
            <span
              key={skill}
              className="inline-flex items-center gap-1 rounded-md border border-border bg-muted/40 py-0.5 pr-1 pl-2 text-xs text-foreground"
            >
              {skill}
              <button
                type="button"
                aria-label={gt`Remove ${{ skill }}`}
                className="rounded-sm p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground"
                onClick={() =>
                  onChange((current) => ({
                    ...current,
                    skills: (current.skills ?? []).filter((name) => name !== skill),
                  }))
                }
              >
                <XIcon className="size-3" aria-hidden />
              </button>
            </span>
          ))}
          <SkillPicker
            snapshot={props.snapshot}
            attached={allSkillNames}
            onAdd={(skill) =>
              onChange((current) => ({ ...current, skills: [...(current.skills ?? []), skill] }))
            }
          />
        </div>
      </div>

      {fileOnly.length > 0 ? (
        <p className="text-2xs text-muted-foreground/70">
          <T>
            Also set in this role's YAML file: <Var>{fileOnly.join(", ")}</Var>. Saving keeps them.
          </T>
        </p>
      ) : null}
    </div>
  );
}

function Row(props: {
  readonly label: string;
  readonly hint: string;
  readonly htmlFor?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <label htmlFor={props.htmlFor} className="block text-sm font-medium text-foreground">
          {props.label}
        </label>
        <p className="truncate text-xs text-muted-foreground">{props.hint}</p>
      </div>
      {props.children}
    </div>
  );
}

/** One searchable list of the skill database and the SKILL.md files found on disk. */
function SkillPicker(props: {
  readonly snapshot: PmWorkspacePipelinesSnapshot | null;
  readonly attached: ReadonlyArray<string>;
  readonly onAdd: (skill: string) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const options = new Map<string, string>();
  for (const skill of props.snapshot?.skillCatalog ?? []) options.set(skill.name, skill.title);
  for (const skill of props.snapshot?.discoveredSkills ?? []) {
    if (!options.has(skill.name)) options.set(skill.name, skill.path);
  }
  const needle = query.trim().toLowerCase();
  const matches = [...options]
    .filter(([name]) => !props.attached.includes(name))
    .filter(
      ([name, detail]) =>
        !needle || name.toLowerCase().includes(needle) || detail.toLowerCase().includes(needle),
    );
  const typed = query.trim();
  const canAddTyped = typed.length > 0 && !options.has(typed) && !props.attached.includes(typed);

  return (
    <Menu onOpenChange={(open) => (open ? null : setQuery(""))}>
      <MenuTrigger render={<Button type="button" variant="ghost" size="xs" />}>
        <PlusIcon aria-hidden />
        <T>Add skill</T>
      </MenuTrigger>
      <MenuPopup align="start" className="max-h-80 w-72">
        <MenuSearchInput
          value={query}
          placeholder={gt`Search skills`}
          aria-label={gt`Search skills`}
          onChange={(event) => setQuery(event.target.value)}
        />
        {matches.map(([name, detail]) => (
          <MenuItem key={name} onClick={() => props.onAdd(name)}>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{name}</span>
              <span className="block truncate text-2xs text-muted-foreground">{detail}</span>
            </span>
          </MenuItem>
        ))}
        {canAddTyped ? (
          <MenuItem onClick={() => props.onAdd(typed)}>
            <PlusIcon aria-hidden />
            <T>
              Add “<Var>{typed}</Var>”
            </T>
          </MenuItem>
        ) : null}
        {matches.length === 0 && !canAddTyped ? (
          <p className="px-2 py-1.5 text-xs text-muted-foreground">
            <T>No skills match.</T>
          </p>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
