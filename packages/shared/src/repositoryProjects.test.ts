import { expect, it } from "@effect/vitest";

import { projectsWithRepository } from "./repositoryProjects.ts";

const remote = (canonicalKey: string) => ({ canonicalKey });
const project = (id: string, canonicalKey: string | null, rootCommit?: string) => ({
  id,
  repositoryIdentity: canonicalKey === null ? null : remote(canonicalKey),
  rootCommit,
});

it("matches a repository by its first commit only where a side has no remote", () => {
  const there = [
    project("fork", "github.com/me/app", "aaa"),
    project("other-fork", "github.com/you/app", "aaa"),
    project("local", null, "aaa"),
    project("unrelated", null, "bbb"),
    project("no-commit", null),
  ];
  const match = (canonicalKey: string | null, rootCommit: string | null) =>
    projectsWithRepository(there, {
      repositoryIdentity: canonicalKey === null ? null : remote(canonicalKey),
      rootCommit,
    }).map(({ id }) => id);

  expect(match("github.com/me/app", "aaa")).toEqual(["fork"]);
  // Published on this side only.
  expect(match("github.com/new/app", "aaa")).toEqual(["local"]);
  expect(match(null, "bbb")).toEqual(["unrelated"]);
  expect(match(null, "aaa")).toEqual(["fork", "other-fork", "local"]);
  expect(match(null, null)).toEqual([]);
});
