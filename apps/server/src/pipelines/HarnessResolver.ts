// Only discover references here. Workers read files with their own permissions.
import * as NodeOS from "node:os";

import {
  matchSkillsForRole,
  type ModelFamily,
  type ResolvedRoleHarness,
  type Role,
  type SkillEntry,
} from "@t3tools/pipelines";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

function isInsideRoot(path: Path.Path, root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export interface DiscoveredSkill {
  readonly name: string;
  readonly path: string;
  readonly scope: "project" | "user" | "plugin";
}

const collectSkillRoots = Effect.fn("HarnessResolver.collectSkillRoots")(function* (
  workspaceRoot: string | null,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const homeDir = Option.getOrElse(yield* Effect.serviceOption(HostProcess.HomeDirectory), () =>
    NodeOS.homedir(),
  );

  const roots: Array<{ readonly dir: string; readonly scope: DiscoveredSkill["scope"] }> = [];
  if (workspaceRoot !== null) {
    const root = path.resolve(workspaceRoot);
    roots.push(
      { dir: path.join(root, ".pipelines", "skills"), scope: "project" },
      { dir: path.join(root, ".agents", "skills"), scope: "project" },
      { dir: path.join(root, ".claude", "skills"), scope: "project" },
    );
  }
  roots.push(
    { dir: path.join(homeDir, ".gemini", "antigravity", "skills"), scope: "user" },
    { dir: path.join(homeDir, ".gemini", "antigravity", "builtin", "skills"), scope: "plugin" },
    { dir: path.join(homeDir, ".gemini", "antigravity-cli", "skills"), scope: "user" },
    { dir: path.join(homeDir, ".gemini", "config", "skills"), scope: "user" },
    { dir: path.join(homeDir, ".gemini", "skills"), scope: "user" },
    { dir: path.join(homeDir, ".agents", "skills"), scope: "user" },
    { dir: path.join(homeDir, ".claude", "skills"), scope: "user" },
  );

  const pluginRoot = path.join(homeDir, ".gemini", "config", "plugins");
  const pluginNames = yield* fs
    .readDirectory(pluginRoot)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  for (const pluginName of pluginNames.toSorted()) {
    roots.push({ dir: path.join(pluginRoot, pluginName, "skills"), scope: "plugin" });
  }
  return roots;
});

/** List available skills across project, user, and plugin skill directories (deduplicated). */
export const discoverAvailableSkills = Effect.fn("HarnessResolver.discoverAvailableSkills")(
  function* (
    workspaceRoot: string | null,
  ): Effect.fn.Return<ReadonlyArray<DiscoveredSkill>, never, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const roots = yield* collectSkillRoots(workspaceRoot);
    const seen = new Set<string>();
    const discovered: Array<DiscoveredSkill> = [];

    for (const { dir, scope } of roots) {
      const entries = yield* fs
        .readDirectory(dir)
        .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
      for (const entry of entries.toSorted()) {
        if (entry.startsWith(".")) continue;
        const skillFile = path.join(dir, entry, "SKILL.md");
        const exists = yield* fs.exists(skillFile).pipe(Effect.orElseSucceed(() => false));
        if (!exists) continue;
        const normalizedKey = entry.toLowerCase();
        if (seen.has(normalizedKey)) continue;
        seen.add(normalizedKey);
        discovered.push({
          name: entry,
          path:
            scope === "project" && workspaceRoot !== null
              ? path.relative(path.resolve(workspaceRoot), skillFile)
              : skillFile,
          scope,
        });
      }
    }
    return discovered;
  },
);

export const resolveRoleHarness = Effect.fn("HarnessResolver.resolveRoleHarness")(
  function* (input: {
    readonly role: Role;
    readonly workspaceRoot: string | null;
    readonly skillCatalog?: ReadonlyMap<string, SkillEntry> | undefined;
    readonly modelFamily?: ModelFamily | null | undefined;
  }): Effect.fn.Return<ResolvedRoleHarness, never, FileSystem.FileSystem | Path.Path> {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = input.workspaceRoot === null ? null : path.resolve(input.workspaceRoot);
    const projectFile = Effect.fn("HarnessResolver.projectFile")(function* (name: string) {
      if (!root) return;
      const target = path.resolve(root, name);
      if (!isInsideRoot(path, root, target) || path.basename(target).toLowerCase() === "agents.md")
        return;
      if (yield* fs.exists(target).pipe(Effect.orElseSucceed(() => false)))
        return path.relative(root, target);
    });
    const contextFiles = new Set<string>();
    for (const name of input.role.contextFiles ?? []) {
      const file = yield* projectFile(name.trim());
      if (file) contextFiles.add(file);
    }

    const matched = matchSkillsForRole({
      config: { skills: input.skillCatalog ?? new Map() },
      role: input.role,
      modelFamily: input.modelFamily,
    });
    const roots = matched.length ? yield* collectSkillRoots(root) : [];
    const skills: Array<{ name: string; path?: string }> = [];
    for (const { name, entry } of matched) {
      let file: string | undefined;
      if (name.endsWith(".md")) {
        file = yield* projectFile(name);
      } else if (/^[a-z0-9][a-z0-9_.-]*$/iu.test(name)) {
        const variants = new Set([name, name.replaceAll("-", "_"), name.replaceAll("_", "-")]);
        for (const { dir, scope } of roots) {
          for (const variant of variants) {
            const candidate = path.join(dir, variant, "SKILL.md");
            if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
              file = scope === "project" && root ? path.relative(root, candidate) : candidate;
              break;
            }
          }
          if (file) break;
        }
      }
      if (file) skills.push({ name, path: file });
      else if (entry) skills.push({ name });
    }
    return {
      ...(contextFiles.size ? { contextFiles: [...contextFiles] } : {}),
      ...(skills.length ? { skills } : {}),
    };
  },
);
