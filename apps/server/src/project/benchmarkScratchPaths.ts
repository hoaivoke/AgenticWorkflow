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
  const roots = new Set(
    tempRoots.flatMap((root) =>
      withPrivateAliases(comparisonKey(root)).map((alias) =>
        alias.length > 1 && alias.endsWith("/") ? alias.slice(0, -1) : alias,
      ),
    ),
  );
  return (candidatePath: string): boolean => {
    const candidate = comparisonKey(candidatePath);
    for (const root of roots) {
      if (!candidate.startsWith(`${root}/`)) continue;
      const relative = candidate.slice(root.length + 1);
      const lowered = relative.toLowerCase();
      if (BENCHMARK_TEMP_DIRECTORY_PREFIXES.some((prefix) => lowered.startsWith(prefix))) {
        return true;
      }
      if (CLAUDE_SCRATCHPAD_PATH.test(relative)) return true;
    }
    return false;
  };
}
