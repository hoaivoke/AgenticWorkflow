import { describe, expect, it } from "vite-plus/test";

import {
  decodeSessionRootRecords,
  encodeSessionRootRecord,
  findSessionRoot,
} from "./sessionRootProvenance.ts";

describe("sessionRootProvenance", () => {
  it("round-trips roots, newest first, and drops duplicates", () => {
    const contents = ["/tmp/a", "/tmp/b", "/tmp/a"].map(encodeSessionRootRecord).join("");
    expect(decodeSessionRootRecords(contents)).toEqual(["/tmp/a", "/tmp/b"]);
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
    expect(decodeSessionRootRecords(contents)).toEqual(["/tmp/ok"]);
  });

  it("finds the closest recorded root containing a folder", () => {
    const roots = ["/tmp/run", "/tmp/run/nested", "/tmp/other"];
    expect(findSessionRoot(roots, "/tmp/run/nested/cwd")).toBe("/tmp/run/nested");
    expect(findSessionRoot(roots, "/tmp/run/cwd")).toBe("/tmp/run");
    expect(findSessionRoot(roots, "/tmp/run")).toBe("/tmp/run");
    expect(findSessionRoot(roots, "/tmp/running")).toBeUndefined();
  });
});
