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

/**
 * Records a temp folder an agent CLI will write sessions for, in the project that launched it.
 * The record outlives the folder, so the session importer files those chats under this project
 * instead of offering the folder as one. Best effort: a benchmark never fails over bookkeeping.
 */
export function recordSessionRoot(directory: string, projectRoot = originatingProjectRoot()) {
  try {
    const file = NodePath.join(projectRoot, SESSION_ROOT_PROVENANCE_FILE);
    NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
    const roots = new Set([NodePath.resolve(directory), NodeFS.realpathSync(directory)]);
    for (const root of roots) NodeFS.appendFileSync(file, encodeSessionRootRecord(root));
  } catch (error) {
    console.warn(`Could not record session root ${directory}: ${String(error)}`);
  }
}
