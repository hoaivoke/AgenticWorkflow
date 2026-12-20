import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { PmPipelineRole as PmPipelineRoleWire, ProjectId } from "@t3tools/contracts";
import { loadPipelineConfig } from "@t3tools/pipelines";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectService from "../project/ProjectService.ts";
import * as PipelineService from "./PipelineService.ts";

// The PmPipelineRole wire shape clients shipped before runInstructions existed.
const LegacyPmPipelineRole = Schema.Struct({
  name: PmPipelineRoleWire.fields.name,
  description: PmPipelineRoleWire.fields.description,
  tier: PmPipelineRoleWire.fields.tier,
  access: PmPipelineRoleWire.fields.access,
  instructions: PmPipelineRoleWire.fields.instructions,
});
const decodeLegacyRole = Schema.decodeUnknownSync(LegacyPmPipelineRole);

const projectId = ProjectId.make("project-1");

const withProject = <A, E>(
  files: Readonly<Record<string, string>>,
  body: (
    service: PipelineService.PipelineServiceShape,
    root: string,
  ) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "pipeline-service-" });
    for (const [file, text] of Object.entries(files)) {
      const absolute = path.join(root, ".pipelines", file);
      yield* fs.makeDirectory(path.dirname(absolute), { recursive: true });
      yield* fs.writeFileString(absolute, text);
    }
    const projects = Layer.succeed(ProjectService.ProjectService, {
      getById: () => Effect.succeedSome({ workspaceRoot: root }),
    } as never);
    const service = yield* PipelineService.PipelineService.pipe(
      Effect.provide(PipelineService.layer.pipe(Layer.provide(projects))),
    );
    return yield* body(service, root);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const ROLE_FILE = `name: scribe
description: Writes notes
tier: mid
access: read-only
instructions: Write notes.
runInstructions: Save them to notes.md.
`;

describe("PipelineService.saveRole", () => {
  it.effect("keeps runInstructions when a legacy Studio save omits it", () =>
    withProject({ "roles/scribe.yaml": ROLE_FILE }, (service, root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const snapshot = yield* service.snapshotFor(projectId);
        const wire = snapshot.roles.find((entry) => entry.role.name === "scribe")!.role;
        expect(wire.runInstructions).toBe("Save them to notes.md.");
        // A legacy client decodes the snapshot (dropping the field) and sends that back.
        const legacy = decodeLegacyRole(wire);
        expect("runInstructions" in legacy).toBe(false);
        yield* service.saveRole({
          projectId,
          role: { ...legacy, instructions: "Write careful notes." },
        });
        const text = yield* fs.readFileString(path.join(root, ".pipelines/roles/scribe.yaml"));
        const role = loadPipelineConfig([{ path: "roles/scribe.yaml", text }]).config.roles.get(
          "scribe",
        );
        expect(role?.instructions).toBe("Write careful notes.");
        expect(role?.runInstructions).toBe("Save them to notes.md.");
      }),
    ),
  );

  it.effect("carries runInstructions through a legacy rename and a built-in copy", () =>
    withProject({ "roles/scribe.yaml": ROLE_FILE }, (service, root) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const read = (name: string) =>
          fs
            .readFileString(path.join(root, `.pipelines/roles/${name}.yaml`))
            .pipe(
              Effect.map((text) =>
                loadPipelineConfig([{ path: `roles/${name}.yaml`, text }]).config.roles.get(name)!,
              ),
            );
        const legacyOf = (name: string) =>
          decodeLegacyRole({
            ...loadPipelineConfig([
              { path: "roles/scribe.yaml", text: ROLE_FILE },
            ]).config.roles.get("scribe")!,
            name,
          });
        yield* service.saveRole({
          projectId,
          role: legacyOf("note-taker"),
          previousName: "scribe",
        });
        expect((yield* read("note-taker")).runInstructions).toBe("Save them to notes.md.");
        expect(yield* fs.exists(path.join(root, ".pipelines/roles/scribe.yaml"))).toBe(false);

        const builtin = loadPipelineConfig([]).config.roles.get("builder")!;
        yield* service.saveRole({
          projectId,
          role: decodeLegacyRole({ ...builtin, name: "builder-copy" }),
          previousName: "builder",
        });
        expect((yield* read("builder-copy")).runInstructions).toBe(builtin.runInstructions);
      }),
    ),
  );

  it.effect(
    "does not borrow another role's runInstructions and lets YAML or the wire clear it",
    () =>
      withProject({ "roles/scribe.yaml": ROLE_FILE }, (service, root) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const read = (name: string) =>
            fs
              .readFileString(path.join(root, `.pipelines/roles/${name}.yaml`))
              .pipe(
                Effect.map((text) =>
                  loadPipelineConfig([{ path: `roles/${name}.yaml`, text }]).config.roles.get(
                    name,
                  )!,
                ),
              );
          yield* service.saveRole({
            projectId,
            role: decodeLegacyRole({
              name: "fresh",
              description: "A new role",
              tier: "mid",
              access: "read-only",
              instructions: "Do it.",
            }),
          });
          expect((yield* read("fresh")).runInstructions).toBeUndefined();

          // An explicit value from a current client replaces the stored one.
          yield* service.saveRole({
            projectId,
            role: {
              name: "scribe",
              description: "Writes notes",
              tier: "mid",
              access: "read-only",
              instructions: "Write notes.",
              runInstructions: "Save them to journal.md.",
            },
          });
          expect((yield* read("scribe")).runInstructions).toBe("Save them to journal.md.");

          // Removal is editing the file; the next legacy save keeps what the file says.
          yield* fs.writeFileString(
            path.join(root, ".pipelines/roles/scribe.yaml"),
            ROLE_FILE.replace(/runInstructions:.*\n/, ""),
          );
          yield* service.saveRole({
            projectId,
            role: decodeLegacyRole({
              name: "scribe",
              description: "Writes notes",
              tier: "mid",
              access: "read-only",
              instructions: "Write more notes.",
            }),
          });
          expect((yield* read("scribe")).runInstructions).toBeUndefined();
        }),
      ),
  );
});
