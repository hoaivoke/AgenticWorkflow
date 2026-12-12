import { useAtomValue } from "@effect/atom-react";
import type { ServerProvider } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";

import { environmentPresentations } from "../../state/presentation";
import { barColor } from "../usage/UsageLimits";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";

interface ProviderLimitRow {
  readonly key: string;
  readonly label: string;
  readonly windowLabel: string;
  readonly usedPercent: number;
  readonly color: string;
}

function providerShortLabel(provider: ServerProvider): string {
  const display = provider.displayName?.trim();
  if (display) return display;
  const entry = Object.values(PROVIDER_PRESENTATION).find(
    (candidate) => candidate.driverKind === provider.driver,
  );
  return entry?.label ?? provider.driver;
}

function extractSidebarLimitRows(
  presentations: ReadonlyMap<
    unknown,
    { readonly serverConfig: { readonly providers: ReadonlyArray<ServerProvider> } | null }
  >,
): ReadonlyArray<ProviderLimitRow> {
  const byKey = new Map<string, ProviderLimitRow>();
  for (const presentation of presentations.values()) {
    const providers = presentation.serverConfig?.providers ?? [];
    for (const provider of providers) {
      if (!provider.enabled) continue;
      const windows = provider.usageLimits?.windows ?? [];
      if (windows.length === 0) continue;
      // Pick the tightest (highest usedPercent) window so the sidebar stays compact.
      let tightest = windows[0]!;
      for (const candidate of windows) {
        if (candidate.usedPercent > tightest.usedPercent) tightest = candidate;
      }
      const key = `${provider.driver}:${provider.instanceId}`;
      const existing = byKey.get(key);
      if (existing === undefined || tightest.usedPercent > existing.usedPercent) {
        byKey.set(key, {
          key,
          label: providerShortLabel(provider),
          windowLabel: tightest.label,
          usedPercent: Math.max(0, Math.min(100, Math.round(tightest.usedPercent))),
          color: barColor(provider.driver),
        });
      }
    }
  }
  return [...byKey.values()].sort((a, b) => b.usedPercent - a.usedPercent).slice(0, 3);
}

export function SidebarUsageLimits() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const navigate = useNavigate();
  const gt = useGT();
  const rows = extractSidebarLimitRows(presentations);
  if (rows.length === 0) return null;

  return (
    <button
      type="button"
      data-sidebar-usage-card=""
      onClick={() => void navigate({ to: "/usage" })}
      aria-label={gt`Open usage and limits`}
      className="group flex w-full flex-col gap-1.5 rounded-xl border border-border/60 bg-card/60 px-2.5 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="flex items-center justify-between text-3xs font-medium uppercase tracking-wider text-muted-foreground">
        <span>{gt`Limits`}</span>
        <span className="opacity-70 transition-opacity group-hover:opacity-100">{gt`Usage`}</span>
      </div>
      <div className="flex flex-col gap-1.5">
        {rows.map((row) => (
          <div key={row.key} className="flex flex-col gap-0.5">
            <div className="flex items-center justify-between gap-2 text-2xs leading-tight">
              <span className="truncate font-medium text-sidebar-foreground">
                {row.label}
                {row.windowLabel ? (
                  <span className="ml-1 font-normal text-muted-foreground">{row.windowLabel}</span>
                ) : null}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {row.usedPercent}%
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-border/60">
              <div
                className="h-full rounded-full transition-[width] duration-200"
                style={{
                  width: `${row.usedPercent}%`,
                  backgroundColor: row.usedPercent >= 90 ? "var(--destructive)" : row.color,
                }}
              />
            </div>
          </div>
        ))}
      </div>
    </button>
  );
}
