// An eval script, not server code: it shells out to git and writes files directly.
// oxlint-disable effecttsgo/node-builtin-import
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

type Pipelines = typeof import("../../packages/pipelines/src/index.ts");
type Resolver = typeof import("../../apps/server/src/pipelines/HarnessResolver.ts");

const ENVELOPE = "function renderSwarmWorkerEnvelope(";

export interface Arm {
  readonly sha: string;
  readonly skill: (model: string, name: string) => string | undefined;
  readonly render: (input: {
    readonly roleName: string;
    readonly model: string;
    readonly instanceId?: string;
    readonly brief: string;
  }) => Promise<string>;
}

/** Pulls `renderSwarmWorkerEnvelope` out of SwarmService.ts, which cannot be imported alone. */
export function sliceEnvelope(source: string): string {
  const start = source.indexOf(ENVELOPE);
  const end = source.indexOf("\n}\n", start);
  if (start === -1 || end === -1) throw new Error("renderSwarmWorkerEnvelope not found");
  return source.slice(start, end + 2);
}

/**
 * Loads a commit's worker prompt path from source: role config, HarnessResolver, renderRoleBrief
 * and the Swarm envelope. Skills and context files resolve against `workspace` and an empty home,
 * so nothing from the developer's machine reaches a prompt.
 */
export async function loadArm(input: {
  readonly repo: string;
  readonly rev: string;
  readonly dir: string;
  readonly workspace: string;
  readonly home: string;
}): Promise<Arm> {
  const { repo, dir } = input;
  const git = (args: ReadonlyArray<string>) =>
    NodeChildProcess.execFileSync("git", args, { cwd: repo, maxBuffer: 64 << 20 });
  const sha = git(["rev-parse", "--verify", "--end-of-options", `${input.rev}^{commit}`])
    .toString()
    .trim();
  NodeFS.mkdirSync(dir, { recursive: true });
  const resolverPath = "apps/server/src/pipelines/HarnessResolver.ts";
  NodeChildProcess.execFileSync("tar", ["-xf", "-", "-C", dir], {
    input: git(["archive", sha, "packages/pipelines/src", resolverPath]),
  });
  for (const pkg of ["packages/pipelines", "apps/server"]) {
    NodeFS.symlinkSync(
      NodePath.join(repo, pkg, "node_modules"),
      NodePath.join(dir, pkg, "node_modules"),
      "dir",
    );
  }
  const index = NodePath.join(dir, "packages/pipelines/src/index.ts");
  const indexUrl = NodeURL.pathToFileURL(index).href;
  // The resolver must use this commit's pipelines package, not the workspace one.
  const resolverFile = NodePath.join(dir, resolverPath);
  const resolverSource = NodeFS.readFileSync(resolverFile, "utf8");
  if (!resolverSource.includes('from "@t3tools/pipelines"'))
    throw new Error("HarnessResolver import changed");
  NodeFS.writeFileSync(
    resolverFile,
    resolverSource.replaceAll('from "@t3tools/pipelines"', `from "${indexUrl}"`),
  );
  const envelopeFile = NodePath.join(dir, "envelope.ts");
  const swarm = git(["show", `${sha}:apps/server/src/swarm/SwarmService.ts`]).toString();
  NodeFS.writeFileSync(
    envelopeFile,
    `import { WORKER_RESOURCES } from "${indexUrl}";\nexport ${sliceEnvelope(swarm)}`,
  );

  const pipelines: Pipelines = await import(indexUrl);
  const resolver: Resolver = await import(NodeURL.pathToFileURL(resolverFile).href);
  const { renderSwarmWorkerEnvelope } = await import(NodeURL.pathToFileURL(envelopeFile).href);
  const { config } = pipelines.loadPipelineConfig([]);

  return {
    sha,
    skill: (model, name) => {
      const entry = config.skills.get(name);
      if (!entry) return undefined;
      const family = pipelines.detectModelFamily(model);
      return [entry.instructions, family && entry.familyGuidance?.[family]]
        .filter(Boolean)
        .join("\n")
        .slice(0, 6000);
    },
    render: async ({ roleName, model, brief, instanceId }) => {
      const role = config.roles.get(roleName);
      if (!role) throw new Error(`Unknown role ${roleName} at ${sha}`);
      const harness = await Effect.runPromise(
        resolver
          .resolveRoleHarness({
            role,
            workspaceRoot: input.workspace,
            skillCatalog: config.skills,
            modelFamily: pipelines.detectModelFamily(model),
          })
          .pipe(
            Effect.provideService(HostProcess.HomeDirectory, input.home),
            Effect.provide(NodeServices.layer),
          ),
      );
      // Historical live-harness arms predate selectedTier. A pinned benchmark uses the live tier map.
      const tier = instanceId
        ? pipelines.selectedTier(config, [], { instanceId, model }, role.tier)
        : role.tier;
      // Commits before provenance existed ignore the last argument and tell built-ins apart themselves.
      const rolePreamble = pipelines.renderRoleBrief(
        role,
        tier,
        harness,
        false,
        config.sources.get(`role:${roleName}`) === "built-in",
      );
      return renderSwarmWorkerEnvelope({
        swarmTitle: "Synthetic benchmark",
        memberName: roleName,
        coordinatorThreadId: "coordinator",
        primaryChannel: "main",
        rolePreamble,
        brief,
      });
    },
  };
}
