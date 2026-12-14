import { describe, expect, it } from "vite-plus/test";

import {
  decodeSessionRootRecords,
  encodeSessionRootRecord,
  findSessionRoot,
} from "./sessionRootProvenance.ts";

describe("sessionRootProvenance", () => {
  it("round-trips roots, newest first, and drops duplicates", () => {
    const contents = ["/tmp/a", "/tmp/b", "/tmp/a"]
      .map((root) => encodeSessionRootRecord(root))
      .join("");
    expect(decodeSessionRootRecords(contents)).toEqual([
      { root: "/tmp/a", state: undefined },
      { root: "/tmp/b", state: undefined },
    ]);
  });

  it("lets a root's newest record decide its state, and reads stateless records as legacy", () => {
    const contents = [
      encodeSessionRootRecord("/tmp/finished", "running"),
      encodeSessionRootRecord("/tmp/reused", "running"),
      encodeSessionRootRecord("/tmp/finished", "completed"),
      encodeSessionRootRecord("/tmp/reused", "completed"),
      encodeSessionRootRecord("/tmp/reused", "running"),
      encodeSessionRootRecord("/tmp/legacy"),
      '{"v":1,"root":"/tmp/unknown","state":"paused"}',
    ].join("");
    expect(decodeSessionRootRecords(contents)).toEqual([
      { root: "/tmp/unknown", state: undefined },
      { root: "/tmp/legacy", state: undefined },
      { root: "/tmp/reused", state: "running" },
      { root: "/tmp/finished", state: "completed" },
    ]);
  });

  it("skips torn, foreign, relative, and traversing lines", () => {
    const contents = [
      '{"v":1,"root":"/tmp/ok"}',
      '{"v":1,"root":"/tmp/torn',
      '{"v":2,"root":"/tmp/future"}',
      '{"v":1,"root":"relative/path"}',
      '{"v":1,"root":"/tmp/../etc"}',
      '{"v":1,"root":42}',
      "null",
      "",
    ].join("\n");
    expect(decodeSessionRootRecords(contents)).toEqual([{ root: "/tmp/ok", state: undefined }]);
  });

  it("finds the closest recorded root containing a folder", () => {
    const roots = ["/tmp/run", "/tmp/run/nested", "/tmp/other"];
    expect(findSessionRoot(roots, "/tmp/run/nested/cwd")).toBe("/tmp/run/nested");
    expect(findSessionRoot(roots, "/tmp/run/cwd")).toBe("/tmp/run");
    expect(findSessionRoot(roots, "/tmp/run")).toBe("/tmp/run");
    expect(findSessionRoot(roots, "/tmp/running")).toBeUndefined();
  });
});
