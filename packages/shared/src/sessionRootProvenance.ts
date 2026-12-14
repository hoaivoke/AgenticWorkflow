import { isWindowsAbsolutePath, normalizeProjectPathForComparison } from "./path.ts";

/**
 * Project-relative log of temp folders our own tooling ran agent CLIs in. It lives in the
 * originating project, so it outlives the temp folder, a restart, and a deleted thread.
 */
export const SESSION_ROOT_PROVENANCE_FILE = ".t3/session-roots.jsonl";

const MAX_RECORDS = 2_000;
const MAX_PATH_LENGTH = 1_024;

/**
 * A recorded root is `running` while its tooling may still be calling agent CLIs there, and
 * `completed` once every call has settled and cleanup is done. A record without a state predates
 * the completion signal, so nothing will ever complete it.
 */
export type SessionRootState = "running" | "completed";

export interface SessionRootRecord {
  readonly root: string;
  readonly state: SessionRootState | undefined;
}

export function encodeSessionRootRecord(root: string, state?: SessionRootState): string {
  return `${JSON.stringify(state === undefined ? { v: 1, root } : { v: 1, root, state })}\n`;
}

/**
 * Valid roots only; torn, foreign, relative, or traversing lines are dropped. Newest first, and
 * a root's newest record decides its state, so a folder recorded again after completion is running.
 */
export function decodeSessionRootRecords(contents: string): ReadonlyArray<SessionRootRecord> {
  const roots = new Map<string, SessionRootState | undefined>();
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
    const { v, root, state } = record as { v?: unknown; root?: unknown; state?: unknown };
    if (v !== 1 || typeof root !== "string") continue;
    if (root.length > MAX_PATH_LENGTH || root.includes("\0")) continue;
    if (!(root.startsWith("/") || isWindowsAbsolutePath(root))) continue;
    if (root.split(/[\\/]/).includes("..")) continue;
    if (roots.has(root)) continue;
    roots.set(root, state === "running" || state === "completed" ? state : undefined);
  }
  return Array.from(roots, ([root, state]) => ({ root, state }));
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
