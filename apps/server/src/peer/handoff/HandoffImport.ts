import { ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestratorMcpFailure,
  type OrchestratorMcpProjectImportInput,
  type OrchestratorMcpProjectImportResult,
  type OrchestratorMcpThreadImportInput,
} from "@t3tools/contracts/orchestratorMcp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { projectsWithRepository } from "@t3tools/shared/repositoryProjects";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import { deletePendingAttachment } from "../../assets/AttachmentUpload.ts";
import * as PendingUploadOwners from "../../assets/PendingUploadOwners.ts";
import {
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
} from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import type * as ThreadImportService from "../../orchestration-v2/ThreadImportService.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as RepositoryIdentityResolver from "../../project/RepositoryIdentityResolver.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { resolveWorktreesDirectory } from "../../worktreesDirectory.ts";
import * as HandoffGit from "./HandoffGit.ts";
import * as HandoffScratch from "./HandoffScratch.ts";

export const UPLOAD_OWNER_REFUSAL = "Only the caller that prepared a pending upload can import it.";

/** A move spends its pending upload once, only when creating the destination thread. */
export class HandoffImport extends Context.Service<
  HandoffImport,
  {
    readonly destination: (
      input: OrchestratorMcpThreadImportInput,
      uploadOwner: string,
    ) => Effect.Effect<
      {
        readonly projectId: ProjectId;
        readonly workspace?: (
          threadId: ThreadId,
        ) => Effect.Effect<ThreadImportService.ImportedWorkspace, OrchestratorMcpFailure>;
      },
      OrchestratorMcpFailure,
      ManagedProjectFolders.ManagedProjectFolders
    >;
    /**
     * Adds a project in a new folder that holds the sent repository as it was. Returns the one
     * already here instead when it has the same first commit, or when this move added it before.
     */
    readonly importProject: (
      input: OrchestratorMcpProjectImportInput,
      uploadOwner: string,
    ) => Effect.Effect<
      OrchestratorMcpProjectImportResult,
      OrchestratorMcpFailure,
      ManagedProjectFolders.ManagedProjectFolders | ProjectService.ProjectService
    >;
    readonly applyBundle: (input: {
      readonly projectId: ProjectId;
      readonly repoRoot: string;
      readonly handoffId: string;
      readonly uploadOwner: string;
      readonly fenced: boolean;
      readonly bundle: NonNullable<OrchestratorMcpThreadImportInput["bundle"]>;
      readonly subagentBranches?: OrchestratorMcpThreadImportInput["subagentBranches"];
    }) => Effect.Effect<ThreadImportService.ImportedWorkspace, OrchestratorMcpFailure>;
  }
>()("t3/peer/handoff/HandoffImport") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const path = yield* Path.Path;
  const fileSystem = yield* FileSystem.FileSystem;
  const git = yield* HandoffGit.HandoffGit;
  const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;
  const repositoryIdentities = yield* RepositoryIdentityResolver.RepositoryIdentityResolver;
  const crypto = yield* Digest.Digest;
  // One at a time, so a retry sees the project the first try is still adding.
  const projectImports = yield* Semaphore.make(1);

  const pendingUpload = Effect.fn("HandoffImport.pendingUpload")(function* (
    attachmentId: string,
    uploadOwner: string,
  ) {
    if (parseThreadSegmentFromAttachmentId(attachmentId) !== "pending") {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The file must be a pending upload from t3_attachment_prepare_upload.",
      });
    }
    if (!uploadOwners.owns(attachmentId, uploadOwner)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: UPLOAD_OWNER_REFUSAL,
      });
    }
    const bundlePath = resolveAttachmentPathById({
      attachmentsDir: config.attachmentsDir,
      attachmentId,
    });
    if (bundlePath === null) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The upload was not found. Upload it again.",
      });
    }
    const cleanupPendingUpload = deletePendingAttachment(attachmentId).pipe(
      Effect.provideService(ServerConfig.ServerConfig, config),
      Effect.provideService(FileSystem.FileSystem, fileSystem),
      Effect.ignore,
      Effect.andThen(uploadOwners.forget(attachmentId)),
    );
    return { bundlePath, cleanupPendingUpload };
  });

  const invalidRequest = (error: { readonly message: string }) =>
    new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

  const destination: HandoffImport["Service"]["destination"] = Effect.fn(
    "HandoffImport.destination",
  )(function* (input, uploadOwner) {
    const { scratch } = input;
    if (scratch === undefined) {
      if (input.projectId === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A move needs a project or a No project folder.",
        });
      return { projectId: input.projectId };
    }
    if (
      input.projectId !== undefined ||
      input.bundle !== undefined ||
      input.worktreePath !== undefined ||
      input.branch !== undefined ||
      input.subagentBranches !== undefined
    ) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "A No project move picks its own folder and cannot include a Git checkout.",
      });
    }
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const { projectId } = yield* folders.ensureScratchProject.pipe(Effect.mapError(invalidRequest));
    const workspace = Effect.fn("HandoffImport.applyScratch")(function* (threadId: ThreadId) {
      const { bundlePath, cleanupPendingUpload } = yield* pendingUpload(scratch, uploadOwner);
      return yield* Effect.gen(function* () {
        const folder = yield* folders
          .folderForThread({ projectId, threadId, text: input.title })
          .pipe(Effect.mapError(invalidRequest));
        if (Option.isNone(folder))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Could not create a No project folder.",
          });
        const undo = fileSystem.remove(folder.value, { recursive: true }).pipe(Effect.ignore);
        yield* HandoffScratch.unpack(bundlePath, folder.value).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.onError(() => undo),
        );
        return {
          worktreePath: folder.value,
          branch: null,
          undo,
          commit: cleanupPendingUpload,
        } satisfies ThreadImportService.ImportedWorkspace;
      }).pipe(Effect.tapError(() => cleanupPendingUpload));
    });
    return { projectId, workspace };
  });

  const importProject: HandoffImport["Service"]["importProject"] = Effect.fn(
    "HandoffImport.importProject",
  )(function* (input, uploadOwner) {
    const projects = yield* ProjectService.ProjectService;
    const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
    const { environmentId, handoffId } = input.source;
    const projectId = yield* crypto
      .digest(Digest.sha256, new TextEncoder().encode(`${environmentId}\n${handoffId}`))
      .pipe(
        Effect.map((digest) => ProjectId.make(Hex.encode(digest).slice(0, 32))),
        Effect.orDie,
      );
    // A project left unread could be this repository, so the move waits instead of adding a second.
    const unread = () =>
      new OrchestratorMcpFailure({
        code: "orchestration_error",
        message:
          "The projects on that machine could not be checked for this repository. Try again.",
      });
    const held = Effect.gen(function* () {
      const { projects: rows } = yield* projects.listPage({ cursor: 0, limit: 10_000 });
      if (rows.some(({ id }) => id === projectId)) return { projectId, added: true };
      const here = yield* Effect.forEach(
        rows,
        ({ id, archivedAt, workspaceRoot }) =>
          repositoryIdentities
            .rootCommit(workspaceRoot, { refresh: true })
            .pipe(Effect.map((rootCommit) => ({ id, archivedAt, rootCommit }))),
        { concurrency: 8 },
      );
      const match = projectsWithRepository(here, { rootCommit: input.rootCommit })[0];
      return match === undefined ? undefined : { projectId: match.id, added: false };
    }).pipe(Effect.mapError(unread));
    return yield* projectImports.withPermit(
      Effect.gen(function* () {
        const existing = yield* held;
        const upload = pendingUpload(input.bundle.attachmentId, uploadOwner);
        if (existing !== undefined) {
          yield* upload.pipe(
            Effect.flatMap(({ cleanupPendingUpload }) => cleanupPendingUpload),
            Effect.ignore,
          );
          return existing;
        }
        const { bundlePath, cleanupPendingUpload } = yield* upload;
        yield* folders
          .createFilledProject({
            name: input.title,
            projectId,
            fill: (workspaceRoot) =>
              git.apply({
                repoRoot: workspaceRoot,
                worktreePath: workspaceRoot,
                inPlace: true,
                handoffId,
                bundlePath,
                branch: input.bundle.branch,
                tip: input.bundle.tip,
                snapshot: input.bundle.snapshot,
              }),
          })
          .pipe(
            Effect.mapError(invalidRequest),
            Effect.tapError(() => cleanupPendingUpload),
          );
        yield* cleanupPendingUpload;
        return { projectId, added: true };
      }),
    );
  });

  const applyBundle: HandoffImport["Service"]["applyBundle"] = Effect.fn(
    "HandoffImport.applyBundle",
  )(function* (input) {
    const { bundlePath, cleanupPendingUpload } = yield* pendingUpload(
      input.bundle.attachmentId,
      input.uploadOwner,
    );
    return yield* Effect.gen(function* () {
      const currentSettings = yield* settings.getSettings.pipe(
        Effect.mapError(
          () =>
            // oxlint-disable-next-line t3code/require-error-cause -- MCP wire failure with no cause field; the settings read error is not shown to the agent
            new OrchestratorMcpFailure({
              // Known pre-import failure: let the source thread fail cleanly instead of retrying forever.
              code: "invalid_request",
              message: "Could not read server settings for this project. Try moving again.",
            }),
        ),
      );
      const worktreesSetting = currentSettings.worktreesDirectory;
      const submodules = resolveProjectSettings(currentSettings, input.projectId).settings
        .worktreeSubmodules;
      const parent = resolveWorktreesDirectory(
        worktreesSetting,
        config.worktreesDir,
        path,
        yield* HostProcess.HomeDirectory,
      );
      if (parent === null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "This environment's worktree location is not usable. Fix it in Settings → Storage.",
        });
      }
      // Thread worktree paths are stored trimmed, so the folder must not end in whitespace the branch
      // keeps. A branch like "\u00a0.\u00a0" trims to ".", which would name the parent itself.
      const trimmed = (input.bundle.branch ?? "").replace(/\//g, "-").trim();
      const name = trimmed === "" || trimmed === "." ? `handoff-${input.handoffId}` : trimmed;
      const applied = yield* git
        .apply({
          repoRoot: input.repoRoot,
          worktreePath: path.join(parent, path.basename(input.repoRoot), name),
          handoffId: input.handoffId,
          bundlePath,
          branch: input.bundle.branch,
          tip: input.bundle.tip,
          snapshot: input.bundle.snapshot,
          submodules,
          fenced: input.fenced,
          extras: input.subagentBranches,
        })
        .pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                // Git setup failures occur before the imported thread is written.
                code: "invalid_request",
                message: error.message,
              }),
          ),
        );
      return {
        worktreePath: applied.worktreePath,
        branch: applied.branch,
        undo: applied.undo,
        commit: cleanupPendingUpload,
      } satisfies ThreadImportService.ImportedWorkspace;
    }).pipe(Effect.tapError(() => cleanupPendingUpload));
  });

  return HandoffImport.of({ applyBundle, destination, importProject });
});

export const layer = Layer.effect(HandoffImport, make).pipe(
  Layer.provide(PendingUploadOwners.layer),
);
