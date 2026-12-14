// oxlint-disable effecttsgo/node-builtin-import -- eval-only test touching real temp folders
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  SESSION_ROOT_PROVENANCE_FILE,
  decodeSessionRootRecords,
} from "@t3tools/shared/sessionRootProvenance";

import { recordSessionRoot } from "./sessionRoots.ts";

const created: Array<string> = [];
const makeDirectory = (prefix: string) => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  created.push(directory);
  return directory;
};

afterEach(() => {
  for (const directory of created.splice(0))
    NodeFS.rmSync(directory, { recursive: true, force: true });
});

const readRecords = (project: string) =>
  decodeSessionRootRecords(
    NodeFS.readFileSync(NodePath.join(project, SESSION_ROOT_PROVENANCE_FILE), "utf8"),
  );

describe("recordSessionRoot", () => {
  it("records the folder as running, then completed after the folder is gone", () => {
    const project = makeDirectory("t3-session-roots-project-");
    const run = makeDirectory("live-harness-");

    const recording = recordSessionRoot(run, project);
    expect(readRecords(project)).toContainEqual({
      root: NodePath.resolve(run),
      state: "running",
    });

    NodeFS.rmSync(run, { recursive: true });
    recording.complete();
    recording.complete();

    expect(readRecords(project)).toContainEqual({
      root: NodePath.resolve(run),
      state: "completed",
    });
    const lines = NodeFS.readFileSync(
      NodePath.join(project, SESSION_ROOT_PROVENANCE_FILE),
      "utf8",
    ).split("\n");
    // One completion per recorded root, however often it is signalled.
    expect(lines.filter((line) => line.includes('"completed"'))).toHaveLength(
      readRecords(project).length,
    );
  });

  it("never throws when the project cannot be written", () => {
    const run = makeDirectory("live-harness-");
    const recording = recordSessionRoot(run, "/dev/null/missing");
    expect(() => recording.complete()).not.toThrow();
  });
});
