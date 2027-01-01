import { AgentSpaceDefaultMode, PmError, type PmSettings } from "@t3tools/contracts/pm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { runPmMigrations } from "../pm/PmMigrations.ts";
import { agentSpaceMode } from "./AgentSpacePrompt.ts";

const DEFAULT_MODE_KEY = "default_mode";
const DefaultModeJson = Schema.fromJsonString(AgentSpaceDefaultMode);
const decodeDefaultModeJson = Schema.decodeUnknownOption(DefaultModeJson);
const encodeDefaultModeJson = Schema.encodeSync(DefaultModeJson);

const storageError = (cause: unknown) =>
  new PmError({
    code: "unavailable",
    message: cause instanceof Error ? cause.message : String(cause),
  });

export interface AgentSpaceSettingsShape {
  readonly getSettings: Effect.Effect<PmSettings, PmError>;
  readonly setSettings: (input: {
    readonly defaultMode?: AgentSpaceDefaultMode | undefined;
  }) => Effect.Effect<PmSettings, PmError>;
}

export class AgentSpaceSettings extends Context.Service<
  AgentSpaceSettings,
  AgentSpaceSettingsShape
>()("t3/agentspace/AgentSpaceSettings") {}

export const layer = Layer.effect(
  AgentSpaceSettings,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runPmMigrations();

    const readDefaultMode = Effect.fn("AgentSpaceSettings.readDefaultMode")(function* () {
      const rows = yield* sql<{ readonly value_json: string }>`
        SELECT value_json FROM pm_settings WHERE key = ${DEFAULT_MODE_KEY} LIMIT 1
      `.pipe(Effect.mapError(storageError));
      const raw = rows[0]?.value_json;
      const decoded = raw === undefined ? Option.none() : decodeDefaultModeJson(raw);
      return Option.getOrElse(decoded, () => "swarm" as const);
    });

    const initialMode = yield* readDefaultMode().pipe(Effect.orElseSucceed(() => "swarm" as const));
    agentSpaceMode.set(initialMode);

    const getSettings = Effect.fn("AgentSpaceSettings.getSettings")(function* () {
      const defaultMode = yield* readDefaultMode();
      agentSpaceMode.set(defaultMode);
      return {
        enabled: false,
        defaultMode,
        playbookVersion: 0,
        playbookOverrides: [],
      } satisfies PmSettings;
    });

    const setSettings = Effect.fn("AgentSpaceSettings.setSettings")(function* (input: {
      readonly defaultMode?: AgentSpaceDefaultMode | undefined;
    }) {
      if (input.defaultMode !== undefined) {
        const valueJson = encodeDefaultModeJson(input.defaultMode);
        yield* sql`
          INSERT INTO pm_settings (key, value_json) VALUES (${DEFAULT_MODE_KEY}, ${valueJson})
          ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json
        `.pipe(Effect.mapError(storageError));
        agentSpaceMode.set(input.defaultMode);
      }
      return yield* getSettings();
    });

    return AgentSpaceSettings.of({
      getSettings: getSettings(),
      setSettings,
    });
  }),
);
