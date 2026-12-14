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

describe("recordSessionRoot", () => {
  it("records the folder in the originating project, readable after the folder is gone", () => {
    const project = makeDirectory("t3-session-roots-project-");
    const run = makeDirectory("live-harness-");

    recordSessionRoot(run, project);
    recordSessionRoot(run, project);
    NodeFS.rmSync(run, { recursive: true });

    const contents = NodeFS.readFileSync(
      NodePath.join(project, SESSION_ROOT_PROVENANCE_FILE),
      "utf8",
    );
    expect(decodeSessionRootRecords(contents)).toContain(NodePath.resolve(run));
  });

  it("never throws when the project cannot be written", () => {
    const run = makeDirectory("live-harness-");
    expect(() => recordSessionRoot(run, "/dev/null/missing")).not.toThrow();
  });
});
