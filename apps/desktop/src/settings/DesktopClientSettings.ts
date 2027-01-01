import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import { decodeClientSettingsJson as decodeSavedClientSettingsJson } from "@t3tools/shared/clientSettingsFile";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

const ClientSettingsJson = fromLenientJson(ClientSettingsSchema);
const decodeClientSettingsDocument = Schema.decodeEffect(
  fromLenientJson(Schema.Record(Schema.String, Schema.Unknown)),
);
const decodeClientSettingsJson = Effect.fnUntraced(function* (raw: string) {
  const settings = yield* decodeSavedClientSettingsJson(raw);
  const document = yield* decodeClientSettingsDocument(raw);
  const payload = Object.hasOwn(document, "settings") ? document.settings : document;
  // t3code-pm: write back the one-time math default migration when the stored file predates it.
  const needsMigrationWriteback =
    typeof payload === "object" &&
    payload !== null &&
    !Array.isArray(payload) &&
    (payload as Record<string, unknown>).pmMathDefaultMigrated !== true;
  return { settings, needsMigrationWriteback };
});
const encodeClientSettingsJson = Schema.encodeEffect(ClientSettingsJson);

export class DesktopClientSettingsReadError extends Schema.TaggedError<DesktopClientSettingsReadError>()(
  "DesktopClientSettingsReadError",
  {
    operation: Schema.Literals(["read-file", "decode-document"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop client settings read failed during ${this.operation} at ${this.path}.`;
  }
}

export class DesktopClientSettingsWriteError extends Schema.TaggedError<DesktopClientSettingsWriteError>()(
  "DesktopClientSettingsWriteError",
  {
    operation: Schema.Literals(["encode-document", "write-file"]),
    path: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Desktop client settings write failed during ${this.operation} at ${this.path}.`;
  }
}

export class DesktopClientSettings extends Context.Service<
  DesktopClientSettings,
  {
    readonly get: Effect.Effect<Option.Option<ClientSettings>, DesktopClientSettingsReadError>;
    readonly set: (
      settings: ClientSettings,
    ) => Effect.Effect<void, DesktopClientSettingsWriteError>;
  }
>()("@t3tools/desktop/settings/DesktopClientSettings") {}

const readClientSettings = (
  fileSystem: FileSystem.FileSystem,
  settingsPath: string,
  writeMigrated: (
    expectedRaw: string,
    settings: ClientSettings,
  ) => Effect.Effect<void, DesktopClientSettingsWriteError>,
): Effect.Effect<Option.Option<ClientSettings>, DesktopClientSettingsReadError> =>
  fileSystem.readFileString(settingsPath).pipe(
    Effect.asSome,
    Effect.catchTags({
      PlatformError: (cause) =>
        cause.reason._tag === "NotFound"
          ? Effect.succeed(Option.none<string>())
          : Effect.logWarning("Could not read desktop client settings.", cause).pipe(
              Effect.annotateLogs({ settingsPath }),
              Effect.andThen(
                Effect.fail(
                  new DesktopClientSettingsReadError({
                    operation: "read-file",
                    path: settingsPath,
                    cause,
                  }),
                ),
              ),
            ),
    }),
    // Power lost during a save can leave a file of NULs, or an empty one: no settings to keep.
    Effect.map(Option.filter((raw) => raw.replaceAll("\0", "").trim() !== "")),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.succeed(Option.none<ClientSettings>()),
        onSome: (raw) =>
          decodeClientSettingsJson(raw).pipe(
            Effect.flatMap(({ settings, needsMigrationWriteback }) =>
              needsMigrationWriteback
                ? writeMigrated(raw, settings).pipe(
                    Effect.catch((error) =>
                      Effect.logWarning(
                        "Could not persist migrated desktop client settings.",
                        error,
                      ).pipe(Effect.annotateLogs({ settingsPath })),
                    ),
                    Effect.as(Option.some(settings)),
                  )
                : Effect.succeedSome(settings),
            ),
            Effect.catchTags({
              SchemaError: (cause) =>
                Effect.logWarning("Could not decode desktop client settings.", cause).pipe(
                  Effect.annotateLogs({ settingsPath }),
                  Effect.andThen(
                    Effect.fail(
                      new DesktopClientSettingsReadError({
                        operation: "decode-document",
                        path: settingsPath,
                        cause,
                      }),
                    ),
                  ),
                ),
            }),
          ),
      }),
    ),
  );

const writeClientSettings = Effect.fnUntraced(function* (input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly settingsPath: string;
  readonly settings: ClientSettings;
}): Effect.fn.Return<void, DesktopClientSettingsWriteError> {
  const encoded = yield* encodeClientSettingsJson(input.settings).pipe(
    Effect.mapError(
      (cause) =>
        new DesktopClientSettingsWriteError({
          operation: "encode-document",
          path: input.settingsPath,
          cause,
        }),
    ),
  );
  yield* writeFileStringAtomically({
    filePath: input.settingsPath,
    contents: `${encoded}\n`,
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, input.fileSystem),
    Effect.provideService(Path.Path, input.path),
    Effect.mapError(
      (cause) =>
        new DesktopClientSettingsWriteError({
          operation: "write-file",
          path: input.settingsPath,
          cause,
        }),
    ),
  );
});

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const lock = yield* Semaphore.make(1);

  const persistSettings = (settings: ClientSettings) =>
    writeClientSettings({
      fileSystem,
      path,
      settingsPath: environment.clientSettingsPath,
      settings,
    });

  // t3code-pm: serialize migration writebacks with `set()` and skip if the file changed since read.
  const writeMigratedIfUnchanged = (expectedRaw: string, settings: ClientSettings) =>
    lock.withPermits(1)(
      fileSystem.readFileString(environment.clientSettingsPath).pipe(
        Effect.option,
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: (currentRaw) =>
              currentRaw === expectedRaw ? persistSettings(settings) : Effect.void,
          }),
        ),
      ),
    );

  return DesktopClientSettings.of({
    get: readClientSettings(
      fileSystem,
      environment.clientSettingsPath,
      writeMigratedIfUnchanged,
    ).pipe(Effect.withSpan("desktop.clientSettings.get")),
    set: Effect.fn("desktop.clientSettings.set")(function (settings) {
      return lock.withPermits(1)(persistSettings(settings));
    }),
  });
});

export const layer = Layer.effect(DesktopClientSettings, make);

export const layerTest = (initialSettings: Option.Option<ClientSettings> = Option.none()) =>
  Layer.effect(
    DesktopClientSettings,
    Effect.gen(function* () {
      const settingsRef = yield* Ref.make(initialSettings);
      return DesktopClientSettings.of({
        get: Ref.get(settingsRef),
        set: Effect.fn("DesktopClientSettings.set")(function (settings) {
          return Ref.set(settingsRef, Option.some(settings));
        }),
      });
    }),
  );
