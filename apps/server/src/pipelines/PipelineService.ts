// pipelines: tier routing, provider snapshots and verification for Swarm workers.
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { type PmAppVerifyReport, type PmAppVerifyTargetKind } from "@t3tools/contracts/pm";
import { isProviderAvailable, type ServerProvider } from "@t3tools/contracts/server";
import { type UsageBucket, UsageDay } from "@t3tools/contracts/usage";
import {
  BUILTIN_TIERS,
  usageWindowScope,
  type ProviderSnapshot,
  type TierMap,
} from "@t3tools/pipelines";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ProcessRunner from "../processRunner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as UsageService from "../usage/UsageService.ts";
import { runAppVerifyGate } from "./AppVerifyGate.ts";
import { runDeterministicGates, type RunGatesResult } from "./PipelineGateRunner.ts";
import {
  driverToUsageProvider,
  estimateRemainingUsd,
  sumWindowSpentUsd,
  windowStartMs,
} from "./UsageDollars.ts";

/** Effort controls go by different ids per provider. */
const REASONING_IDS = new Set(["effort", "reasoningEffort", "thinkingLevel", "thought_level"]);
const HOURLY_SLICE_MS = 24 * 60 * 60 * 1000;
const MAX_DOLLAR_LOOKBACK_MS = 31 * HOURLY_SLICE_MS;
const USAGE_CACHE_STALE_MS = 60_000;

/** A provider the router may send work to: on, installed, healthy and signed in. */
const isUsableProvider = (provider: ServerProvider) =>
  provider.enabled &&
  provider.installed &&
  isProviderAvailable(provider) &&
  provider.status !== "error" &&
  provider.status !== "disabled" &&
  provider.auth.status !== "unauthenticated";

const activeUsageWindows = (provider: ServerProvider, nowMs: number) => {
  const windows = provider.usageLimits?.windows ?? [];
  // Seat-based Codex workspaces spend individual credits only past their plan windows.
  const hasCodexPlanWindows =
    provider.driver === "codex" &&
    windows.some((window) => window.id === "primary" || window.id === "secondary");
  return windows.filter((window) => {
    if (hasCodexPlanWindows && window.id === "individual") return false;
    if (window.resetsAt === undefined) return true;
    const resetMs = Date.parse(window.resetsAt);
    return !Number.isFinite(resetMs) || resetMs > nowMs;
  });
};

export const toUsageWindows = (
  provider: ServerProvider,
  nowMs: number,
  remainingUsdByWindowId?: ReadonlyMap<string, number>,
) => {
  const active = activeUsageWindows(provider, nowMs);
  if (active.length === 0) return undefined;
  return active.map((window) => {
    const remainingUsd = remainingUsdByWindowId?.get(window.id);
    return {
      id: window.id,
      label: window.label,
      remainingPercent: Math.max(0, Math.min(100, 100 - window.usedPercent)),
      ...(remainingUsd !== undefined ? { remainingUsd } : {}),
      ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
      ...(window.modelIds !== undefined ? { modelIds: window.modelIds } : {}),
      ...(window.providerIds !== undefined ? { providerIds: window.providerIds } : {}),
    };
  });
};

export const toProviderSnapshot = (
  provider: ServerProvider,
  nowMs: number,
  remainingUsdByWindowId?: ReadonlyMap<string, number>,
): ProviderSnapshot => {
  const usageWindows = toUsageWindows(provider, nowMs, remainingUsdByWindowId);
  return {
    instanceId: provider.instanceId,
    driver: provider.driver,
    enabled: isUsableProvider(provider),
    displayName: provider.displayName ?? null,
    ...(usageWindows !== undefined ? { usageWindows } : {}),
    models: provider.models
      .filter((model) => model.isLegacy !== true)
      .map((model) => {
        const descriptor = model.capabilities?.optionDescriptors?.find(
          (option) =>
            option.type === "select" &&
            (option.role === "reasoning" || REASONING_IDS.has(option.id)),
        );
        return {
          slug: model.slug,
          name: model.name,
          reasoning:
            descriptor?.type === "select"
              ? { id: descriptor.id, choices: descriptor.options.map((choice) => choice.id) }
              : undefined,
        };
      }),
  };
};

const toLimitedProviders = (
  providers: ReadonlyArray<ServerProvider>,
  nowMs: number,
): ReadonlyMap<string, string> => {
  const limited = new Map<string, string>();
  for (const provider of providers) {
    const windows = activeUsageWindows(provider, nowMs).filter(
      (window) => usageWindowScope(window) === undefined,
    );
    let latestReset: string | undefined;
    let spent = false;
    for (const window of windows) {
      if (window.usedPercent < 100) continue;
      if (window.resetsAt !== undefined) {
        if (latestReset === undefined || window.resetsAt > latestReset) {
          latestReset = window.resetsAt;
        }
      }
      spent = true;
    }
    if (spent) {
      limited.set(provider.instanceId, latestReset ?? "usage limit resets");
    }
  }
  return limited;
};

export interface PipelineServiceShape {
  /** The model tiers Swarm routes workers across. */
  readonly tiers: TierMap;
  /** The project's workspace root on disk, or null when it has none. */
  readonly workspaceRootFor: (projectId: string) => Effect.Effect<string | null>;
  /** Every provider account the server knows, as the router sees it. */
  readonly providers: Effect.Effect<ReadonlyArray<ProviderSnapshot>>;
  /** Provider accounts currently at 100% usage in their live usage-limit windows. */
  readonly limitedProviders: Effect.Effect<ReadonlyMap<string, string>>;
  /** Run deterministic shell checks without spawning an LLM worker. */
  readonly runGates: (input: {
    readonly commands: ReadonlyArray<string>;
    readonly workspaceRoot: string;
    readonly extraRoots?: ReadonlyArray<string> | undefined;
    readonly cwd?: string | undefined;
  }) => Effect.Effect<RunGatesResult>;
  /** Shell checks, optional live routes and browser audit for an app, without an LLM worker. */
  readonly verifyApp: (input: {
    readonly workspaceRoot: string;
    readonly extraRoots?: ReadonlyArray<string> | undefined;
    readonly targetKind: PmAppVerifyTargetKind;
    readonly cwd?: string | undefined;
    readonly commands?: ReadonlyArray<string> | undefined;
    readonly startCommand?: string | undefined;
    readonly url?: string | undefined;
    readonly routes?: ReadonlyArray<string> | undefined;
    readonly runFolder?: string | undefined;
  }) => Effect.Effect<PmAppVerifyReport>;
}

export class PipelineService extends Context.Service<PipelineService, PipelineServiceShape>()(
  "t3/pipelines/PipelineService",
) {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectService.ProjectService;
  const registry = Option.getOrUndefined(
    yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
  );
  const usage = Option.getOrUndefined(yield* Effect.serviceOption(UsageService.UsageService));
  const runner = Option.getOrUndefined(yield* Effect.serviceOption(ProcessRunner.ProcessRunner));
  const platform = Option.getOrElse(yield* Effect.serviceOption(HostProcess.Platform), () =>
    HostProcess.Platform.defaultValue(),
  );
  const withProcess = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    (runner === undefined
      ? effect
      : effect.pipe(Effect.provideService(ProcessRunner.ProcessRunner, runner))
    ).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
    );

  const workspaceRootFor: PipelineServiceShape["workspaceRootFor"] = Effect.fn(
    "PipelineService.workspaceRootFor",
  )(function* (projectId: string) {
    const project = yield* projects
      .getById(ProjectId.make(projectId))
      .pipe(Effect.orElseSucceed(() => Option.none()));
    return Option.match(project, { onNone: () => null, onSome: (value) => value.workspaceRoot });
  });

  const estimateProviderDollars = Effect.fn("PipelineService.estimateProviderDollars")(function* (
    list: ReadonlyArray<ServerProvider>,
    nowMs: number,
  ) {
    const result = new Map<string, Map<string, number>>();
    if (usage === undefined) return result;
    // Usage buckets carry no account id, so only estimate when one enabled instance of a driver exists.
    const enabledCountByDriver = new Map<string, number>();
    for (const provider of list) {
      if (!isUsableProvider(provider)) continue;
      enabledCountByDriver.set(
        provider.driver,
        (enabledCountByDriver.get(provider.driver) ?? 0) + 1,
      );
    }

    const eligible: Array<{
      readonly provider: ServerProvider;
      readonly window: ReturnType<typeof activeUsageWindows>[number];
      readonly usageKind: NonNullable<ReturnType<typeof driverToUsageProvider>>;
      readonly startMs: number;
    }> = [];
    for (const provider of list) {
      if (!isUsableProvider(provider)) continue;
      if (enabledCountByDriver.get(provider.driver) !== 1) continue;
      const usageKind = driverToUsageProvider(provider.driver);
      if (usageKind === undefined) continue;
      for (const window of activeUsageWindows(provider, nowMs)) {
        if (window.usedPercent < 5 || window.usedPercent >= 100) continue;
        const startMs = windowStartMs(window);
        if (startMs === undefined || startMs >= nowMs || nowMs - startMs > MAX_DOLLAR_LOOKBACK_MS) {
          continue;
        }
        eligible.push({ provider, window, usageKind, startMs });
      }
    }
    if (eligible.length === 0) return result;

    const earliestStartMs = eligible.reduce((min, item) => Math.min(min, item.startMs), nowMs);
    const slices: Array<{ readonly startMs: number; readonly endMs: number }> = [];
    for (let cursor = earliestStartMs; cursor < nowMs; cursor += HOURLY_SLICE_MS) {
      slices.push({ startMs: cursor, endMs: Math.min(cursor + HOURLY_SLICE_MS, nowMs) });
    }
    const summaries = yield* Effect.forEach(
      slices,
      ({ startMs, endMs }) => {
        const sinceDate = DateTime.makeUnsafe(startMs);
        const untilDate = DateTime.makeUnsafe(endMs);
        return usage
          .readSummary({
            sinceDay: UsageDay.make(DateTime.formatIsoDateUtc(sinceDate)),
            untilDay: UsageDay.make(DateTime.formatIsoDateUtc(untilDate)),
            timeZone: "UTC",
            resolution: "hour",
            sinceTime: DateTime.formatIso(sinceDate),
            untilTime: DateTime.formatIso(untilDate),
            maxStaleMs: USAGE_CACHE_STALE_MS,
          })
          .pipe(Effect.orElseSucceed(() => null));
      },
      { concurrency: 4 },
    );
    const buckets: Array<UsageBucket> = [];
    for (const summary of summaries) {
      if (summary !== null) buckets.push(...summary.buckets);
    }
    if (buckets.length === 0) return result;

    for (const item of eligible) {
      const spentUsd = sumWindowSpentUsd(buckets, {
        provider: item.usageKind,
        sinceMs: item.startMs,
        scope: usageWindowScope(item.window),
      });
      const remainingUsd = estimateRemainingUsd({
        usedPercent: item.window.usedPercent,
        spentUsd,
      });
      if (remainingUsd === undefined) continue;
      let perWindow = result.get(item.provider.instanceId);
      if (perWindow === undefined) {
        perWindow = new Map<string, number>();
        result.set(item.provider.instanceId, perWindow);
      }
      perWindow.set(item.window.id, remainingUsd);
    }
    return result;
  });

  const providers =
    registry === undefined
      ? Effect.succeed([] as ReadonlyArray<ProviderSnapshot>)
      : Effect.gen(function* () {
          const [list, now] = yield* Effect.all([registry.getProviders, DateTime.now]);
          const nowMs = DateTime.toEpochMillis(now);
          const dollarsByInstance = yield* estimateProviderDollars(list, nowMs);
          return list.map((provider) =>
            toProviderSnapshot(provider, nowMs, dollarsByInstance.get(provider.instanceId)),
          );
        });

  const limitedProviders: PipelineServiceShape["limitedProviders"] =
    registry === undefined
      ? Effect.succeed(new Map<string, string>() as ReadonlyMap<string, string>)
      : Effect.gen(function* () {
          const [list, now] = yield* Effect.all([registry.getProviders, DateTime.now]);
          return toLimitedProviders(list, DateTime.toEpochMillis(now));
        });

  const runGates: PipelineServiceShape["runGates"] = (input) =>
    withProcess(runDeterministicGates(input));

  const verifyApp: PipelineServiceShape["verifyApp"] = (input) =>
    withProcess(runAppVerifyGate(input));

  return {
    tiers: BUILTIN_TIERS,
    workspaceRootFor,
    providers,
    limitedProviders,
    runGates,
    verifyApp,
  } satisfies PipelineServiceShape;
});

export const layer = Layer.effect(PipelineService, make);

/** For tests: fixed providers, no disk or registry. */
export const layerTest = (input: {
  readonly providers?: ReadonlyArray<ProviderSnapshot>;
  readonly limitedProviders?: ReadonlyMap<string, string>;
  readonly root?: string;
}) => {
  const testProviders = input.providers ?? [];
  const testLimited = input.limitedProviders ?? new Map<string, string>();
  return Layer.succeed(PipelineService, {
    tiers: BUILTIN_TIERS,
    workspaceRootFor: Effect.fn("PipelineService.test.workspaceRootFor")(() =>
      Effect.succeed(input.root ?? null),
    ),
    providers: Effect.succeed(testProviders),
    limitedProviders: Effect.succeed(testLimited),
    runGates: Effect.fn("PipelineService.test.runGates")(
      ({ commands }: Parameters<PipelineServiceShape["runGates"]>[0]) =>
        Effect.succeed({
          passed: true,
          results: commands.map((command) => ({ command, exitCode: 0, summary: "" })),
          gatesFile: null,
          report: `PASS (${commands.length}/${commands.length} commands passed)`,
        }),
    ),
    verifyApp: Effect.fn("PipelineService.test.verifyApp")(
      ({ targetKind }: Parameters<PipelineServiceShape["verifyApp"]>[0]) =>
        Effect.succeed({
          passed: true,
          targetKind,
          checkedAt: "1970-01-01T00:00:00.000Z",
          durationMs: 0,
          checks: [],
          routesChecked: [],
          screenshots: [],
          consoleErrors: [],
          a11yIssues: [],
          browserUsed: false,
          browserNote: null,
          reportPath: null,
          summary: "PASS",
        }),
    ),
  });
};
