import type { AgentSpaceDefaultMode, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { CheckIcon, UserIcon, UsersIcon, WorkflowIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useEnvironmentQuery } from "../state/query";
import { pmSettingsQuery, usePipelinesSnapshot } from "./state";

/** `/swarm`, `/swarm --pipeline <name>` or `/solo` at the start of the prompt, and the rest. */
const MODE_PREFIX =
  /^\s*\/(swarm|solo)(?:\s+--pipeline(?:=|\s+)([a-z0-9][a-z0-9_-]*))?(?:\s+|$)([\s\S]*)$/iu;

type Choice =
  | { readonly kind: "swarm"; readonly pipeline: string | null }
  | { readonly kind: "single" };

function parsePrefix(prompt: string): { readonly choice: Choice | null; readonly rest: string } {
  const match = MODE_PREFIX.exec(prompt);
  if (!match) return { choice: null, rest: prompt.trimStart() };
  const kind = match[1]!.toLowerCase();
  return {
    choice: kind === "solo" ? { kind: "single" } : { kind: "swarm", pipeline: match[2] ?? null },
    rest: match[3] ?? "",
  };
}

/** The prompt with `choice` written as a prefix, or with no prefix when the default already gives it. */
function applyChoice(
  prompt: string,
  choice: Choice,
  isNewThread: boolean,
  defaultMode: AgentSpaceDefaultMode,
): string {
  const { rest } = parsePrefix(prompt);
  if (choice.kind === "swarm" && choice.pipeline !== null) {
    return `/swarm --pipeline ${choice.pipeline} ${rest}`;
  }
  if (choice.kind === "swarm") {
    return isNewThread && defaultMode === "swarm" ? rest : `/swarm ${rest}`;
  }
  // Single agent: only a new thread under a Swarm default needs saying so.
  return isNewThread && defaultMode === "swarm" ? `/solo ${rest}` : rest;
}

/**
 * The mode picker beside the attach button: Swarm (a coordinator that starts workers when the
 * work splits), Single agent, or Swarm with a pipeline. It writes `/swarm`, `/solo` or
 * `/swarm --pipeline <name>` at the start of the prompt, so the choice is visible and editable,
 * and works the same when typed. The server applies the default to a thread's first message.
 */
export function ComposerModeMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly isNewThread: boolean;
  readonly prompt: string;
  readonly disabled?: boolean;
  readonly onPromptEdit: (edit: (prompt: string) => string) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const settings = useEnvironmentQuery(
    pmSettingsQuery({ environmentId: props.environmentId, input: {} }),
  ).data;
  const snapshot = usePipelinesSnapshot(props.environmentId, props.projectId, open).data;

  // A server without Agent Space would send these commands to the agent as plain text.
  if (settings === undefined || settings === null) return null;
  const defaultMode: AgentSpaceDefaultMode = settings.defaultMode ?? "swarm";

  const { choice } = parsePrefix(props.prompt);
  const effective: Choice | null =
    choice ??
    (props.isNewThread
      ? defaultMode === "swarm"
        ? { kind: "swarm", pipeline: null }
        : { kind: "single" }
      : null);
  const isSelected = (candidate: Choice) =>
    effective !== null &&
    effective.kind === candidate.kind &&
    (candidate.kind === "single" ||
      (effective.kind === "swarm" && effective.pipeline === candidate.pipeline));

  const label =
    effective === null
      ? gt("Mode")
      : effective.kind === "single"
        ? gt("Single")
        : effective.pipeline === null
          ? gt("Swarm")
          : effective.pipeline;
  const TriggerIcon =
    effective?.kind === "single"
      ? UserIcon
      : effective?.kind === "swarm" && effective.pipeline !== null
        ? WorkflowIcon
        : UsersIcon;

  const choose = (next: Choice) => {
    props.onPromptEdit((current) => applyChoice(current, next, props.isNewThread, defaultMode));
    setOpen(false);
  };

  const pipelines = (snapshot?.pipelines ?? []).map((entry) => entry.pipeline);
  const row = (input: {
    readonly key: string;
    readonly choice: Choice;
    readonly icon: typeof UsersIcon;
    readonly title: string;
    readonly description: string;
  }) => {
    const Icon = input.icon;
    return (
      <button
        key={input.key}
        type="button"
        onClick={() => choose(input.choice)}
        className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent"
      >
        <Icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="font-medium text-foreground">{input.title}</div>
          <p className="line-clamp-2 text-2xs text-muted-foreground">{input.description}</p>
        </div>
        {isSelected(input.choice) ? (
          <CheckIcon className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden />
        ) : null}
      </button>
    );
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant={choice === null ? "ghost" : "secondary"}
            size="xs"
            disabled={props.disabled}
            onPointerDown={(event) => event.preventDefault()}
            aria-label={gt("Mode: {mode}", { mode: label })}
            className="max-w-36"
          >
            <TriggerIcon className="size-3.5 shrink-0" aria-hidden />
            <span className="ms-1 truncate">{label}</span>
          </Button>
        }
      />
      <PopoverPopup side="top" align="start" width="md" padding="compact">
        <div className="space-y-2">
          <div className="space-y-0.5">
            {row({
              key: "swarm",
              choice: { kind: "swarm", pipeline: null },
              icon: UsersIcon,
              title: gt("Swarm"),
              description: gt(
                "A coordinator does small work itself and starts worker agents when the task splits.",
              ),
            })}
            {row({
              key: "single",
              choice: { kind: "single" },
              icon: UserIcon,
              title: gt("Single agent"),
              description: gt("One agent does the work, with no workers."),
            })}
          </div>
          {pipelines.length > 0 ? (
            <div className="border-t border-border pt-2">
              <p className="px-2 pb-1 text-3xs font-semibold tracking-wider text-muted-foreground uppercase">
                <T>Swarm with a pipeline</T>
              </p>
              <div className="max-h-56 space-y-0.5 overflow-y-auto">
                {pipelines.map((pipeline) =>
                  row({
                    key: `pipeline:${pipeline.name}`,
                    choice: { kind: "swarm", pipeline: pipeline.name },
                    icon: WorkflowIcon,
                    title: pipeline.name,
                    description: pipeline.description,
                  }),
                )}
              </div>
            </div>
          ) : null}
          <p className="border-t border-border px-2 pt-2 text-2xs text-muted-foreground">
            {props.isNewThread ? (
              defaultMode === "swarm" ? (
                <T>
                  New threads start as a Swarm. Change the default in Settings, Project managers.
                </T>
              ) : (
                <T>
                  New threads start with a single agent. Change the default in Settings, Project
                  managers.
                </T>
              )
            ) : (
              <T>
                Applies to this message. Choosing Swarm makes this thread a coordinator; edit{" "}
                <Var>{"/swarm"}</Var> at the start of the message to undo.
              </T>
            )}
          </p>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
