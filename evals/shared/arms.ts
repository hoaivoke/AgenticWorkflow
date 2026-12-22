// An eval script, not server code: it shells out to git and writes files directly.
// oxlint-disable effecttsgo/node-builtin-import
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

type Kickoff = typeof import("../../apps/server/src/swarm/SwarmKickoff.ts");

const ENVELOPE = "function renderSwarmWorkerEnvelope(";
const KICKOFF_PATH = "apps/server/src/swarm/SwarmKickoff.ts";
const RESOLVER_PATH = "apps/server/src/pipelines/HarnessResolver.ts";
/** Where a synthetic worker is told pstack lives. Workers in these evals cannot read files. */
const PSTACK_ROOT = "/home/user/.t3/userdata/pstack/current";
/** Old role names that only read, for arms after roles became pstack kickoffs. */
const READ_ONLY_ROLES = new Set(["reviewer", "plan-reviewer", "verifier", "researcher"]);

// The pipelines package before pstack (role briefs, a skill catalog and HarnessResolver). Typed
// here because the workspace package no longer has these exports.
interface LegacyRole {
  readonly tier: string;
}
interface LegacyConfig {
  readonly roles: ReadonlyMap<string, LegacyRole>;
  readonly skills: ReadonlyMap<
    string,
    { readonly instructions: string; readonly familyGuidance?: Readonly<Record<string, string>> }
  >;
  readonly sources: ReadonlyMap<string, string>;
}
interface LegacyPipelines {
  readonly loadPipelineConfig: (files: ReadonlyArray<never>) => { readonly config: LegacyConfig };
  readonly detectModelFamily: (model: string) => string | null;
  readonly selectedTier: (
    config: LegacyConfig,
    providers: ReadonlyArray<never>,
    selection: { readonly instanceId: string; readonly model: string },
    fallback: string,
  ) => string;
  readonly renderRoleBrief: (
    role: LegacyRole,
    tier: string,
    harness: unknown,
    pipeline: boolean,
    builtin: boolean,
  ) => string;
}
interface LegacyResolver {
  readonly resolveRoleHarness: (input: {
    readonly role: LegacyRole;
    readonly workspaceRoot: string;
    readonly skillCatalog: LegacyConfig["skills"];
    readonly modelFamily: string | null;
  }) => Effect.Effect<unknown>;
}

export interface Arm {
  readonly sha: string;
  /** A catalog skill's text, at commits that still had a skill catalog. */
  readonly skill?: ((model: string, name: string) => string | undefined) | undefined;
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
 * Loads a commit's worker prompt path from source. Since pstack, that is `SwarmKickoff.ts`; before
 * it, role config, HarnessResolver, renderRoleBrief and the Swarm envelope, with skills and context
 * files resolved against `workspace` and an empty home, so nothing from the developer's machine
 * reaches a prompt.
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
  const hasFile = (file: string) => {
    try {
      NodeChildProcess.execFileSync("git", ["cat-file", "-e", `${sha}:${file}`], {
        cwd: repo,
        stdio: "ignore",
      });
      return true;
    } catch {
      return false;
    }
  };
  const pstackEra = hasFile(KICKOFF_PATH);
  const importedFile = pstackEra ? KICKOFF_PATH : RESOLVER_PATH;
  NodeFS.mkdirSync(dir, { recursive: true });
  NodeChildProcess.execFileSync("tar", ["-xf", "-", "-C", dir], {
    input: git(["archive", sha, "packages/pipelines/src", importedFile]),
  });
  // Pre-pstack pipelines imported `yaml`, which the workspace package no longer depends on;
  // apps/server still has it and `effect`.
  const pipelinesModules = pstackEra ? "packages/pipelines" : "apps/server";
  for (const [pkg, from] of [
    ["packages/pipelines", pipelinesModules],
    ["apps/server", "apps/server"],
  ] as const) {
    NodeFS.symlinkSync(
      NodePath.join(repo, from, "node_modules"),
      NodePath.join(dir, pkg, "node_modules"),
      "dir",
    );
  }
  const index = NodePath.join(dir, "packages/pipelines/src/index.ts");
  const indexUrl = NodeURL.pathToFileURL(index).href;
  // The imported file must use this commit's pipelines package, not the workspace one.
  const file = NodePath.join(dir, importedFile);
  const source = NodeFS.readFileSync(file, "utf8");
  if (!source.includes('from "@t3tools/pipelines"'))
    throw new Error(`${importedFile} import changed`);
  NodeFS.writeFileSync(file, source.replaceAll('from "@t3tools/pipelines"', `from "${indexUrl}"`));

  if (pstackEra) {
    const kickoff: Kickoff = await import(NodeURL.pathToFileURL(file).href);
    return {
      sha,
      render: async ({ roleName, brief }) =>
        kickoff.renderSwarmWorkerEnvelope({
          pstackRoot: PSTACK_ROOT,
          swarmTitle: "Synthetic benchmark",
          memberName: roleName,
          coordinatorThreadId: "coordinator",
          primaryChannel: "main",
          profile: READ_ONLY_ROLES.has(roleName)
            ? {
                agent: null,
                tier: "small",
                readonly: true,
                review: roleName === "reviewer",
              }
            : { agent: "poteto-agent", tier: "mid", readonly: false, review: false },
          brief,
        }),
    };
  }

  const envelopeFile = NodePath.join(dir, "envelope.ts");
  const swarm = git(["show", `${sha}:apps/server/src/swarm/SwarmService.ts`]).toString();
  NodeFS.writeFileSync(
    envelopeFile,
    `import { WORKER_RESOURCES } from "${indexUrl}";\nexport ${sliceEnvelope(swarm)}`,
  );
  const pipelines: LegacyPipelines = await import(indexUrl);
  const resolver: LegacyResolver = await import(NodeURL.pathToFileURL(file).href);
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
