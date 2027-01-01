import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { ChevronDownIcon } from "lucide-react";
import { msg, useMessages } from "gt-react";
import { memo } from "react";

import { cn } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { resolveSidebarFolderDot, resolveThreadLastVisitedAt } from "../Sidebar.logic";

const FOLDER_DOT_CLASS_NAME = {
  attention: "bg-warning",
  failed: "bg-error",
  unread: "bg-success",
  working: "bg-info",
} as const;

const FOLDER_DOT_LABEL = {
  attention: msg({ context: "provider folder status, read after its name" })`, needs you`,
  failed: msg({ context: "provider folder status, read after its name" })`, failed`,
  unread: msg({ context: "provider folder status, read after its name" })`, done`,
  working: msg({ context: "provider folder status, read after its name" })`, working`,
} as const;

export interface SidebarProviderFolderInfo {
  readonly providerKey: string;
  readonly driverKind: ProviderDriverKind;
  readonly displayName: string;
  readonly acpRegistryAgentId?: string | undefined;
  readonly acpRegistryIconUrl?: string | undefined;
}

export function sidebarProviderFolderRowId(providerKey: string) {
  return `provider-folder:${providerKey}`;
}

export const SidebarProviderFolderHeader = memo(function SidebarProviderFolderHeader(props: {
  provider: SidebarProviderFolderInfo;
  collapsed: boolean;
  totalCount: number;
  hiddenThreads: readonly EnvironmentThreadShell[];
  onToggle: (providerKey: string) => void;
}) {
  const m = useMessages();
  const { provider, collapsed, totalCount, hiddenThreads } = props;
  const rowId = sidebarProviderFolderRowId(provider.providerKey);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot =
    hiddenThreads.length > 0
      ? resolveSidebarFolderDot(
          hiddenThreads.map((thread) => ({
            ...thread,
            lastVisitedAt: resolveThreadLastVisitedAt(
              thread.lastVisitedAt,
              localLastVisitedAtById[
                scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))
              ],
            ),
          })),
        )
      : null;

  return (
    <li
      data-testid="sidebar-provider-folder"
      className="group/provider-folder relative mt-2 list-none first:mt-0"
    >
      <button
        type="button"
        data-sidebar-row={rowId}
        aria-expanded={!collapsed}
        onClick={() => props.onToggle(provider.providerKey)}
        className="flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-(--control-radius) px-(--sidebar-row-content-inset) text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ProviderInstanceIcon
          driverKind={provider.driverKind}
          displayName={provider.displayName}
          acpRegistryAgentId={provider.acpRegistryAgentId}
          acpRegistryIconUrl={provider.acpRegistryIconUrl}
          iconClassName="size-4 shrink-0"
        />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground/90">
          {provider.displayName}
        </span>
        {dot ? (
          <span className={cn("size-1.5 shrink-0 rounded-full", FOLDER_DOT_CLASS_NAME[dot])}>
            <span className="sr-only">{m(FOLDER_DOT_LABEL[dot])}</span>
          </span>
        ) : null}
        <span className="shrink-0 text-xs tabular-nums text-sidebar-muted-foreground">
          {totalCount}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-3 shrink-0 text-sidebar-muted-foreground transition-transform",
            collapsed && "-rotate-90",
          )}
        />
      </button>
    </li>
  );
});
