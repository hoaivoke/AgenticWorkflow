import { normalizeProjectPathForComparison } from "@t3tools/shared/path";

const comparisonKey = (value: string) =>
  normalizeProjectPathForComparison(value).replaceAll("\\", "/");

// Directories our evals create under the temp root (`mkdtemp` prefixes). Their agent runs write
// real transcripts, so without this the importer offers every benchmark run as a project.
const BENCHMARK_TEMP_DIRECTORY_PREFIXES = [
  "live-harness-",
  "swarm-sizing-sandbox-",
  "swarm-sizing-cli-cwd-",
  "t3-test-signal-",
  "t3-pr-eval-",
  "t3-title-evaluation-",
  "t3-voice-eval-",
  "t3-workflow-eval-",
];

// Claude Code's per-session scratchpad: `claude-<uid>/<project slug>/<session id>/scratchpad/**`.
const CLAUDE_SCRATCHPAD_PATH = /^claude-\d+\/[^/]+\/[^/]+\/scratchpad(?:\/|$)/;

// External CLI benchmarks nest runs as `agent-repro.<id>/<model>-<epoch ms>/trial-<id>`. Nothing
// there is ever a project, so the whole shape stays excluded even with no recorded owner.
const AGENT_REPRO_TRIAL_PATH = /^agent-repro\.[^/]+\/[^/]+-\d{10,}\/trial-[^/]+(?:\/|$)/;

// Isolation probes (`probe-*`) run beneath a benchmark's folder with a synthetic secret.
const SYNTHETIC_PROBE_SEGMENT = /(?:^|\/)probe-[^/]*(?:\/|$)/;

// macOS reports `/tmp` and `/var` through `/private`, and agents record either spelling.
function withPrivateAliases(root: string): ReadonlyArray<string> {
  if (root.startsWith("/private/")) return [root, root.slice("/private".length)];
  if (/^\/(?:tmp|var)(?:\/|$)/.test(root)) return [root, `/private${root}`];
  return [root];
}

/**
 * Matches only agent runs our own benchmarks and tooling leave under a temp root, so a genuine
 * project that happens to be called `cwd`, or any other repo kept in a temp folder, stays importable.
 */
export function makeBenchmarkPathMatcher(tempRoots: ReadonlyArray<string>) {
  const roots = temporaryRootAliases(tempRoots);
  return (candidatePath: string): boolean => {
    const relative = relativeToTemporaryRoot(roots, candidatePath);
    if (relative === undefined) return false;
    const lowered = relative.toLowerCase();
    return (
      BENCHMARK_TEMP_DIRECTORY_PREFIXES.some((prefix) => lowered.startsWith(prefix)) ||
      CLAUDE_SCRATCHPAD_PATH.test(relative) ||
      AGENT_REPRO_TRIAL_PATH.test(relative)
    );
  };
}

function temporaryRootAliases(tempRoots: ReadonlyArray<string>): ReadonlySet<string> {
  return new Set(
    tempRoots.flatMap((root) =>
      withPrivateAliases(comparisonKey(root)).map((alias) =>
        alias.length > 1 && alias.endsWith("/") ? alias.slice(0, -1) : alias,
      ),
    ),
  );
}

function relativeToTemporaryRoot(
  roots: ReadonlySet<string>,
  candidatePath: string,
): string | undefined {
  const candidate = comparisonKey(candidatePath);
  for (const root of roots) {
    if (candidate.startsWith(`${root}/`)) return candidate.slice(root.length + 1);
  }
  return undefined;
}

/**
 * Whether a recorded session root may claim ownership: a benchmark folder under a temp root, and
 * never a synthetic isolation probe. A project's own file cannot claim a user's temp repo or any
 * other real folder.
 */
export function makeOwnableSessionRootMatcher(tempRoots: ReadonlyArray<string>) {
  const isBenchmarkPath = makeBenchmarkPathMatcher(tempRoots);
  const roots = temporaryRootAliases(tempRoots);
  return (candidatePath: string): boolean => {
    const relative = relativeToTemporaryRoot(roots, candidatePath);
    return (
      relative !== undefined &&
      !SYNTHETIC_PROBE_SEGMENT.test(relative) &&
      isBenchmarkPath(candidatePath)
    );
  };
}

/** Whether `candidatePath` sits in a synthetic probe folder below `root`; those are never routed. */
export function isSyntheticProbeBelow(root: string, candidatePath: string): boolean {
  const rootKey = comparisonKey(root);
  const candidate = comparisonKey(candidatePath);
  return (
    candidate.startsWith(`${rootKey}/`) &&
    SYNTHETIC_PROBE_SEGMENT.test(candidate.slice(rootKey.length + 1))
  );
}
