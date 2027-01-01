import { useAtomValue } from "@effect/atom-react";
import { environmentIdsKey, refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerProviderUsageWindow } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type LimitPresentations,
  limitAccountKeys,
  providersWithLimits,
  usageLimitDisplayPercent,
} from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { barColor } from "../usage/UsageLimits";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";

const RESET_REFRESH_BUFFER_MS = 2_000;
const MAX_TIMEOUT_MS = 2_147_483_647;

interface ProviderLimitRow {
  readonly key: string;
  readonly label: string;
  readonly windowLabel: string;
  readonly remainingPercent: number;
  readonly displayPercent: number;
  readonly color: string;
}

type PresentationLike = {
  readonly connection?: { readonly phase: string };
  readonly serverConfig: { readonly providers: ReadonlyArray<ServerProvider> } | null;
};

function providerShortLabel(provider: ServerProvider): string {
  const display = provider.displayName?.trim();
  if (display) return display;
  const entry = Object.values(PROVIDER_PRESENTATION).find(
    (candidate) => candidate.driverKind === provider.driver,
  );
  return entry?.label ?? provider.driver;
}

function effectiveWindowUsedPercent(
  window: Pick<ServerProviderUsageWindow, "usedPercent" | "resetsAt">,
  now: number,
): number {
  if (window.resetsAt) {
    const resetAt = Date.parse(window.resetsAt);
    if (Number.isFinite(resetAt) && resetAt <= now) return 0;
  }
  return Math.max(0, Math.min(100, Math.round(window.usedPercent)));
}

function isAntigravityGeminiWindow(
  window: Pick<ServerProviderUsageWindow, "id" | "label">,
): boolean {
  const separator = window.label.indexOf(" · ");
  const labelGroup = separator > 0 ? window.label.slice(0, separator).trim().toLowerCase() : null;
  const idPrefix = window.id.match(/^(.+)-[^-]+$/)?.[1]?.toLowerCase() ?? null;
  return (
    idPrefix === "gemini" ||
    idPrefix?.startsWith("gemini-") === true ||
    labelGroup?.startsWith("gemini") === true
  );
}

function extractSidebarLimitRows(
  presentations: LimitPresentations,
  now: number,
  showUsed: boolean,
): ReadonlyArray<ProviderLimitRow> {
  const byKey = new Map<string, ProviderLimitRow>();
  const accountKeyOf = limitAccountKeys(presentations);
  for (const presentation of presentations.values()) {
    const providers = providersWithLimits(presentation.serverConfig?.providers ?? []);
    for (const provider of providers) {
      const allWindows = provider.usageLimits?.windows ?? [];
      if (allWindows.length === 0) continue;
      // For Antigravity, prioritize Gemini quota buckets over third-party (Claude/GPT) buckets.
      const geminiWindows =
        provider.driver === "antigravity" ? allWindows.filter(isAntigravityGeminiWindow) : [];
      const windows = geminiWindows.length > 0 ? geminiWindows : allWindows;
      // Pick the tightest (lowest remaining / highest effective used) window so the sidebar stays compact.
      let tightest = windows[0]!;
      let tightestUsed = effectiveWindowUsedPercent(tightest, now);
      for (const candidate of windows) {
        const candidateUsed = effectiveWindowUsedPercent(candidate, now);
        if (
          candidateUsed > tightestUsed ||
          (candidateUsed === tightestUsed &&
            tightest.kind !== "session" &&
            candidate.kind === "session")
        ) {
          tightest = candidate;
          tightestUsed = candidateUsed;
        }
      }
      const remaining = 100 - tightestUsed;
      // Two instances or machines signed in to one account share its limits: show it once.
      const key = accountKeyOf(provider) ?? `${provider.driver}:${provider.instanceId}`;
      const existing = byKey.get(key);
      if (existing === undefined || remaining < existing.remainingPercent) {
        byKey.set(key, {
          key,
          label: providerShortLabel(provider),
          windowLabel: tightest.label,
          remainingPercent: remaining,
          displayPercent: usageLimitDisplayPercent(remaining, showUsed),
          color: barColor(provider.driver),
        });
      }
    }
  }
  return [...byKey.values()].sort((a, b) => a.remainingPercent - b.remainingPercent).slice(0, 3);
}

function collectLimitResetSchedule(
  presentations: ReadonlyMap<EnvironmentId, PresentationLike>,
  now: number,
): {
  readonly expiredByEnv: ReadonlyMap<EnvironmentId, number>;
  readonly nextResetAt: number | null;
} {
  const expiredByEnv = new Map<EnvironmentId, number>();
  let nextResetAt: number | null = null;
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection && presentation.connection.phase !== "connected") continue;
    const providers = providersWithLimits(presentation.serverConfig?.providers ?? []);
    for (const provider of providers) {
      for (const window of provider.usageLimits?.windows ?? []) {
        if (!window.resetsAt) continue;
        const resetAt = Date.parse(window.resetsAt);
        if (!Number.isFinite(resetAt)) continue;
        if (resetAt <= now) {
          if (window.usedPercent > 0) {
            const prev = expiredByEnv.get(environmentId) ?? 0;
            if (resetAt > prev) expiredByEnv.set(environmentId, resetAt);
          }
        } else if (nextResetAt === null || resetAt < nextResetAt) {
          nextResetAt = resetAt;
        }
      }
    }
  }
  return { expiredByEnv, nextResetAt };
}

export function SidebarUsageLimits() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const showUsed = useClientSettings((settings) => settings.usageLimitsShowUsed);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const navigate = useNavigate();
  const gt = useGT();
  const [now, setNow] = useState(() => Date.now());
  const [isRefreshing, setIsRefreshing] = useState(false);
  const refreshedResetsRef = useRef(new Map<EnvironmentId, number>());

  const rows = extractSidebarLimitRows(presentations, now, showUsed);
  const { expiredByEnv, nextResetAt } = collectLimitResetSchedule(presentations, now);

  const connectedEnvironmentIds: EnvironmentId[] = [];
  for (const [environmentId, presentation] of presentations) {
    if (presentation.connection.phase === "connected" && presentation.serverConfig !== null) {
      connectedEnvironmentIds.push(environmentId);
    }
  }
  const connectedKey = environmentIdsKey(connectedEnvironmentIds);
  const expiredEntries = [...expiredByEnv].sort(([a], [b]) => a.localeCompare(b));
  const expiredKey = expiredEntries.length === 0 ? "" : JSON.stringify(expiredEntries);

  const runRefresh = useEffectEvent(
    (environmentIds: readonly EnvironmentId[], automatic: boolean) => {
      if (environmentIds.length === 0) return Promise.resolve();
      return Promise.all(
        environmentIds.map((environmentId) =>
          refreshUsageLimits(
            environmentId,
            () =>
              refreshProviders({
                environmentId,
                input: { limitsOnly: true, fresh: !automatic },
              }),
            automatic,
          ),
        ),
      ).finally(() => {
        setNow(Date.now());
      });
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- advances local clock when the earliest provider limit window resets
  useEffect(() => {
    if (nextResetAt === null) return;
    const delayMs = Math.min(
      Math.max(nextResetAt - Date.now(), 0) + RESET_REFRESH_BUFFER_MS,
      MAX_TIMEOUT_MS,
    );
    const timer = globalThis.setTimeout(() => {
      setNow(Date.now());
    }, delayMs);
    return () => globalThis.clearTimeout(timer);
  }, [nextResetAt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers a fresh server limits read once per elapsed reset boundary
  useEffect(() => {
    if (!expiredKey) return;
    const entries = JSON.parse(expiredKey) as ReadonlyArray<readonly [EnvironmentId, number]>;
    const toRefresh: EnvironmentId[] = [];
    for (const [environmentId, resetAt] of entries) {
      const seen = refreshedResetsRef.current.get(environmentId) ?? 0;
      if (resetAt > seen) {
        refreshedResetsRef.current.set(environmentId, resetAt);
        toRefresh.push(environmentId);
      }
    }
    if (toRefresh.length > 0) {
      void runRefresh(toRefresh, false);
    }
  }, [expiredKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes limits on initial connect and when the window returns to foreground
  useEffect(() => {
    if (!connectedKey) return;
    const ids = JSON.parse(connectedKey) as EnvironmentId[];
    void runRefresh(ids, true);
    const onVisibilityChange = () => {
      if (document.visibilityState !== "visible") return;
      setNow(Date.now());
      void runRefresh(ids, true);
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [connectedKey]);

  if (rows.length === 0) return null;

  const handleManualRefresh = () => {
    if (isRefreshing || connectedEnvironmentIds.length === 0) return;
    setIsRefreshing(true);
    void runRefresh(connectedEnvironmentIds, false).finally(() => {
      setIsRefreshing(false);
    });
  };

  return (
    <div
      data-sidebar-usage-card=""
      className="group flex w-full flex-col gap-1.5 rounded-xl border border-border/60 bg-card/60 px-2.5 py-2 text-left transition-colors hover:bg-accent/60"
    >
      <div className="flex items-center justify-between text-3xs font-medium uppercase tracking-wider text-muted-foreground">
        <button
          type="button"
          onClick={() => void navigate({ to: "/usage" })}
          className="cursor-pointer rounded-xs uppercase tracking-wider text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          {gt`Limits`}
        </button>
        <div className="flex items-center gap-1.5">
          <SharedTooltipTrigger
            label={gt`Refresh usage limits`}
            render={
              <button
                type="button"
                onClick={handleManualRefresh}
                disabled={isRefreshing}
                aria-label={gt`Refresh usage limits`}
                className="inline-flex size-4 cursor-pointer items-center justify-center rounded-xs text-muted-foreground opacity-70 transition-opacity hover:text-foreground hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-50"
              />
            }
          >
            <RefreshCwIcon className={isRefreshing ? "size-2.5 animate-spin" : "size-2.5"} />
          </SharedTooltipTrigger>
          <button
            type="button"
            onClick={() => void navigate({ to: "/usage" })}
            className="cursor-pointer rounded-xs uppercase tracking-wider opacity-70 transition-opacity group-hover:opacity-100 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {gt`Usage`}
          </button>
        </div>
      </div>
      <button
        type="button"
        onClick={() => void navigate({ to: "/usage" })}
        aria-label={gt`Open usage and limits`}
        className="flex w-full cursor-pointer flex-col gap-1.5 rounded-xs text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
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
                {row.displayPercent}%
              </span>
            </div>
            <div className="h-1 w-full overflow-hidden rounded-full bg-border/60">
              <div
                className="h-full rounded-full transition-[width] duration-200"
                style={{
                  width: `${row.displayPercent}%`,
                  backgroundColor: row.remainingPercent <= 10 ? "var(--destructive)" : row.color,
                }}
              />
            </div>
          </div>
        ))}
      </button>
    </div>
  );
}
