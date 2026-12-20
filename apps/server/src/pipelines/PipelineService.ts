// pipelines: tier routing, provider snapshots and verification for Swarm workers.
import {
  isProviderAvailable,
  type PmAppVerifyReport,
  type PmAppVerifyTargetKind,
  ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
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
import { runAppVerifyGate } from "./AppVerifyGate.ts";
import { runDeterministicGates, type RunGatesResult } from "./PipelineGateRunner.ts";

/** Effort controls go by different ids per provider. */
const REASONING_IDS = new Set(["effort", "reasoningEffort", "thinkingLevel", "thought_level"]);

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

export const toUsageWindows = (provider: ServerProvider, nowMs: number) => {
  const active = activeUsageWindows(provider, nowMs);
  if (active.length === 0) return undefined;
  return active.map((window) => ({
    id: window.id,
    label: window.label,
    remainingPercent: Math.max(0, Math.min(100, 100 - window.usedPercent)),
    ...(window.resetsAt !== undefined ? { resetsAt: window.resetsAt } : {}),
    ...(window.modelIds !== undefined ? { modelIds: window.modelIds } : {}),
    ...(window.providerIds !== undefined ? { providerIds: window.providerIds } : {}),
  }));
};

export const toProviderSnapshot = (provider: ServerProvider, nowMs: number): ProviderSnapshot => {
  const usageWindows = toUsageWindows(provider, nowMs);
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

  const providers =
    registry === undefined
      ? Effect.succeed([] as ReadonlyArray<ProviderSnapshot>)
      : Effect.gen(function* () {
          const [list, now] = yield* Effect.all([registry.getProviders, DateTime.now]);
          const nowMs = DateTime.toEpochMillis(now);
          return list.map((provider) => toProviderSnapshot(provider, nowMs));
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
