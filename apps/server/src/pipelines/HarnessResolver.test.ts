import { describe, expect, it } from "@effect/vitest";
import * as NodePath from "@effect/platform-node/NodePath";
import { loadPipelineConfig, type Role } from "@t3tools/pipelines";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { resolveRoleHarness } from "./HarnessResolver.ts";

const makeTestFs = (
  files: Readonly<Record<string, string>>,
  pluginDirs: ReadonlyArray<string> = [],
) =>
  Layer.mergeAll(
    FileSystem.layerNoop({
      exists: (filePath) => Effect.succeed(filePath in files),
      readDirectory: (dirPath) =>
        dirPath.endsWith("/.gemini/config/plugins")
          ? Effect.succeed([...pluginDirs])
          : Effect.succeed([]),
    }),
    NodePath.layerPosix,
    Layer.succeed(HostProcess.HomeDirectory, "/home/tester"),
  );

describe("resolveRoleHarness", () => {
  it.effect(
    "references workspace files without reading bodies, duplicating AGENTS.md or allowing path escapes",
    () => {
      const role: Role = {
        name: "ui-review",
        description: "UI review",
        tier: "mid",
        instructions: "Review UI accessibility and polish.",
        skills: ["ui-review", "../escape.md"],
        contextFiles: ["AGENTS.md", "../outside.txt", "docs/ui.md"],
      };
      const layer = makeTestFs({
        "/repo/docs/ui.md": "Design rules",
        "/repo/AGENTS.md": "Use strict TypeScript.",
        "/outside.txt": "SECRET",
        "/repo/.pipelines/skills/ui-review/SKILL.md":
          "---\nname: ui-review\n---\n\nCheck keyboard navigation and contrast.",
        "/repo/escape.md": "nope",
      });

      return Effect.gen(function* () {
        const resolved = yield* resolveRoleHarness({ role, workspaceRoot: "/repo" });
        expect(resolved.contextFiles).toEqual(["docs/ui.md"]);
        expect(resolved.skills).toEqual([
          { name: "ui-review", path: ".pipelines/skills/ui-review/SKILL.md" },
        ]);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("returns empty object when role declares no skills or contextFiles", () => {
    const role: Role = {
      name: "triage",
      description: "Quick triage",
      tier: "small",
      instructions: "Triage incoming work.",
    };
    return Effect.gen(function* () {
      const resolved = yield* resolveRoleHarness({ role, workspaceRoot: "/repo" });
      expect(resolved).toEqual({});
    }).pipe(Effect.provide(makeTestFs({})));
  });

  it.effect("prefers disk references and lists applicable catalog-only skills by name", () => {
    const { config } = loadPipelineConfig([]);
    const role = config.roles.get("ui-builder")!;
    const layer = makeTestFs({
      // A disk skill wins over the catalog instructions, without reading either body.
      "/repo/.agents/skills/a11y-debugging/SKILL.md": "Project a11y rules.",
    });
    return Effect.gen(function* () {
      const resolved = yield* resolveRoleHarness({
        role,
        workspaceRoot: "/repo",
        skillCatalog: config.skills,
        modelFamily: "gemini",
      });
      expect(resolved.skills).toContainEqual({ name: "gemini-frontend-design" });
      expect(resolved.skills?.filter((skill) => skill.name === "a11y-debugging")).toEqual([
        { name: "a11y-debugging", path: ".agents/skills/a11y-debugging/SKILL.md" },
      ]);
    }).pipe(Effect.provide(layer));
  });
});
