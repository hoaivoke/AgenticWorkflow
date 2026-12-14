import { isWindowsAbsolutePath, normalizeProjectPathForComparison } from "./path.ts";

/**
 * Project-relative log of temp folders our own tooling ran agent CLIs in. It lives in the
 * originating project, so it outlives the temp folder, a restart, and a deleted thread.
 */
export const SESSION_ROOT_PROVENANCE_FILE = ".t3/session-roots.jsonl";

const MAX_RECORDS = 2_000;
const MAX_PATH_LENGTH = 1_024;

export function encodeSessionRootRecord(root: string): string {
  return `${JSON.stringify({ v: 1, root })}\n`;
}

/** Valid roots only; torn, foreign, relative, or traversing lines are dropped. Newest first. */
export function decodeSessionRootRecords(contents: string): ReadonlyArray<string> {
  const roots = new Set<string>();
  const lines = contents.split("\n");
  for (let index = lines.length - 1; index >= 0 && roots.size < MAX_RECORDS; index -= 1) {
    const line = lines[index]!.trim();
    if (line.length === 0) continue;
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (typeof record !== "object" || record === null) continue;
    const { v, root } = record as { v?: unknown; root?: unknown };
    if (v !== 1 || typeof root !== "string") continue;
    if (root.length > MAX_PATH_LENGTH || root.includes("\0")) continue;
    if (!(root.startsWith("/") || isWindowsAbsolutePath(root))) continue;
    if (root.split(/[\\/]/).includes("..")) continue;
    roots.add(root);
  }
  return Array.from(roots);
}

/** Longest recorded root that contains `candidate`, so nested roots resolve to the closest one. */
export function findSessionRoot(
  roots: ReadonlyArray<string>,
  candidate: string,
): string | undefined {
  const target = normalizeProjectPathForComparison(candidate);
  let best: { readonly root: string; readonly length: number } | undefined;
  for (const root of roots) {
    const key = normalizeProjectPathForComparison(root);
    const separator = isWindowsAbsolutePath(key) ? "\\" : "/";
    const prefix = key.endsWith(separator) ? key : key + separator;
    if (
      (target === key || target.startsWith(prefix)) &&
      (best === undefined || key.length > best.length)
    ) {
      best = { root, length: key.length };
    }
  }
  return best?.root;
}
