import { T, useGT } from "gt-react";
import { BotIcon, EllipsisIcon, Trash2Icon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../components/ui/menu";

/** The item's name and description, edited in place instead of in labelled boxes. */
export function EditorTitle(props: {
  readonly name: string;
  readonly description: string;
  readonly source: string;
  readonly onName: (name: string) => void;
  readonly onDescription: (description: string) => void;
  readonly actions: ReactNode;
}) {
  const gt = useGT();
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <input
          aria-label={gt`Name`}
          value={props.name}
          onChange={(event) => props.onName(event.target.value)}
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className="w-full rounded-sm bg-transparent text-lg font-semibold tracking-tight text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
        />
        <textarea
          aria-label={gt`Description`}
          rows={1}
          value={props.description}
          onChange={(event) => props.onDescription(event.target.value)}
          className="field-sizing-content w-full resize-none rounded-sm bg-transparent text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
        />
        <p className="mt-1 truncate text-2xs text-muted-foreground/70">{props.source}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{props.actions}</div>
    </div>
  );
}

/** Rare actions for the open item, out of the way of editing. */
export function ItemMenu(props: {
  readonly onAskAgent: () => void;
  readonly removeLabel: string | null;
  readonly onRemove: () => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button type="button" variant="ghost" size="icon-sm" aria-label={gt`More actions`} />
        }
      >
        <EllipsisIcon className="size-4" aria-hidden />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem disabled={props.disabled} onClick={props.onAskAgent}>
          <BotIcon aria-hidden />
          <T>Ask an agent to improve it</T>
        </MenuItem>
        {props.removeLabel ? (
          <>
            <MenuSeparator />
            <MenuItem variant="destructive" disabled={props.disabled} onClick={props.onRemove}>
              <Trash2Icon aria-hidden />
              {props.removeLabel}
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** Shown only while there is something to save. */
export function SaveBar(props: {
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly onDiscard: () => void;
}) {
  const gt = useGT();
  if (!props.dirty) return null;
  return (
    <div className="sticky bottom-3 z-10 flex items-center justify-between gap-3 rounded-xl border border-border bg-popover/95 px-4 py-2.5 shadow-lg backdrop-blur-sm">
      <span className="text-sm text-muted-foreground">
        <T>Unsaved changes</T>
      </span>
      <div className="flex items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={props.saving}
          onClick={props.onDiscard}
        >
          <T>Discard</T>
        </Button>
        <Button type="submit" size="sm" disabled={props.saving}>
          {props.saving ? gt`Saving...` : gt`Save`}
        </Button>
      </div>
    </div>
  );
}

export function FieldLabel(props: { readonly htmlFor?: string; readonly children: ReactNode }) {
  return (
    <label htmlFor={props.htmlFor} className="text-xs font-medium text-muted-foreground">
      {props.children}
    </label>
  );
}
