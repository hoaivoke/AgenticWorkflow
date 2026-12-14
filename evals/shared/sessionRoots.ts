// Eval-only helper: a plain Node script records where it ran agent CLIs.
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  SESSION_ROOT_PROVENANCE_FILE,
  encodeSessionRootRecord,
} from "@t3tools/shared/sessionRootProvenance";

const checkoutRoot = NodePath.resolve(import.meta.dirname, "../..");

/** The main checkout, which is the registered project even when evals run from a linked worktree. */
function originatingProjectRoot() {
  try {
    const common = NodeChildProcess.execFileSync(
      "git",
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      { cwd: checkoutRoot, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    return NodePath.basename(common) === ".git" ? NodePath.dirname(common) : checkoutRoot;
  } catch {
    return checkoutRoot;
  }
}

export interface SessionRootRecording {
  /** Marks the folder finished. Safe to call again, and after the folder is gone. */
  readonly complete: () => void;
}

/**
 * Records a temp folder agent CLIs write sessions in, under the project that launched it. The
 * importer holds its chats back until `complete()`, so call that in a `finally` after every call
 * has settled and cleanup is done. Best effort: a benchmark never fails over bookkeeping.
 */
export function recordSessionRoot(
  directory: string,
  projectRoot = originatingProjectRoot(),
): SessionRootRecording {
  const file = NodePath.join(projectRoot, SESSION_ROOT_PROVENANCE_FILE);
  let roots: ReadonlyArray<string>;
  try {
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    roots = Array.from(new Set([NodePath.resolve(directory), NodeFS.realpathSync(directory)]));
    NodeFS.appendFileSync(
      file,
      roots.map((root) => encodeSessionRootRecord(root, "running")).join(""),
    );
  } catch (error) {
    console.warn(`Could not record session root ${directory}: ${String(error)}`);
    return { complete: () => {} };
  }

  let completed = false;
  const interrupted = (code: number) => () => {
    complete();
    process.exit(code);
  };
  const onSigint = interrupted(130);
  const onSigterm = interrupted(143);
  const complete = () => {
    if (completed) return;
    completed = true;
    process.off("exit", complete);
    process.off("SIGINT", onSigint);
    process.off("SIGTERM", onSigterm);
    try {
      NodeFS.appendFileSync(
        file,
        roots.map((root) => encodeSessionRootRecord(root, "completed")).join(""),
      );
    } catch (error) {
      console.warn(`Could not complete session root ${directory}: ${String(error)}`);
    }
  };
  process.once("exit", complete);
  process.once("SIGINT", onSigint);
  process.once("SIGTERM", onSigterm);
  return { complete };
}
