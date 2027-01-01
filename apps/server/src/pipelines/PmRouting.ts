// pipelines: usage-limit-aware account snapshot helper shared by Swarm routing.
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { PmError } from "@t3tools/contracts/pm";
import { usageWindowScope, type ProviderSnapshot } from "@t3tools/pipelines";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import { PipelineService } from "./PipelineService.ts";

const unavailable = (message: string) => () => new PmError({ code: "unavailable", message });

const shellOf = Effect.fn("PmRouting.shellOf")(function* (threadId: string) {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return yield* threads
    .getThreadShell(ThreadId.make(threadId))
    .pipe(Effect.mapError(unavailable(`Could not read thread ${threadId}.`)));
});

/** A worker can hit a bucket limit before the next registry refresh. Keep that limit local to
 * this routing decision, including the just-stopped worker even if it has no reset time yet. */
export const limitedAccountsFor = Effect.fn("PmRouting.limitedAccountsFor")(function* (
  threadIds: Iterable<string>,
  providers: ReadonlyArray<ProviderSnapshot>,
  stopped?: OrchestrationV2ThreadShell,
) {
  const pipelines = yield* PipelineService;
  const now = yield* DateTime.now;
  const limited = new Map(yield* pipelines.limitedProviders);
  const accounts = new Map(providers.map((p) => [p.instanceId, p]));
  for (const threadId of threadIds) {
    const shell =
      threadId === stopped?.id
        ? stopped
        : yield* shellOf(threadId).pipe(Effect.orElseSucceed(() => null));
    if (shell === null || shell.lastErrorClass !== "usage_limit") continue;
    const reset = shell.usageLimitResetAt;
    const resetAt = reset == null ? undefined : DateTime.makeUnsafe(reset);
    if (
      shell !== stopped &&
      (resetAt === undefined || DateTime.isLessThanOrEqualTo(resetAt, now))
    ) {
      continue;
    }
    const { instanceId, model } = shell.modelSelection;
    const provider = accounts.get(instanceId);
    const windows = provider?.usageWindows ?? [];
    const scoped = windows.filter((window) => usageWindowScope(window)?.(model));
    const accountWide = windows.filter((window) => usageWindowScope(window) === undefined);
    // The error does not say which limit it hit. Blame the model's bucket only when the account has
    // no account-wide limit, or that bucket is visibly spent while every account-wide one is not.
    const bucketOnly =
      scoped.length > 0 &&
      (accountWide.length === 0 ||
        (scoped.some((window) => window.remainingPercent <= 0) &&
          accountWide.every((window) => window.remainingPercent > 0)));
    if (provider && bucketOnly) {
      accounts.set(instanceId, {
        ...provider,
        usageWindows: windows.map((window) =>
          usageWindowScope(window)?.(model)
            ? { ...window, remainingPercent: 0, resetsAt: reset ?? window.resetsAt }
            : window,
        ),
      });
      continue;
    }
    const iso = resetAt === undefined ? "usage limit resets" : DateTime.formatIso(resetAt);
    const known = limited.get(instanceId);
    if (known === undefined || known === "usage limit resets" || iso > known) {
      limited.set(instanceId, iso);
    }
  }
  return { limited, providers: [...accounts.values()] };
});
