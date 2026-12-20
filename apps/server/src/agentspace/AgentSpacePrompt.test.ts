import { describe, expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as SqlClient from "effect/sql/SqlClient";

import { OrchestrationEffectWorkerV2 } from "../orchestration-v2/EffectWorker.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import {
  agentSpaceMode,
  expandAgentSpacePrompt,
  isAgentSpaceCommand,
  startsSwarmByDefault,
} from "./AgentSpacePrompt.ts";
import * as AgentSpaceSettings from "./AgentSpaceSettings.ts";

const topLevel = {
  lineage: { parentThreadId: null },
  delegatedFrom: undefined,
  workflowRun: undefined,
};

const firstUserTurn = {
  defaultMode: "swarm" as const,
  isFirstTurn: true,
  message: { createdBy: "user" },
  thread: topLevel,
};

describe("expandAgentSpacePrompt", () => {
  it("wraps a first message in the coordinator brief when Swarm is the default", () => {
    const text = expandAgentSpacePrompt({ text: "Add dark mode", startsSwarm: true }) ?? "";
    expect(text).toContain("Swarm coordinator");
    expect(text).not.toContain("read-only");
    expect(text).toContain('role: "builder"');
    expect(text).toContain('role: "reviewer"');
    expect(text.endsWith("Add dark mode")).toBe(true);
  });

  it("leaves later messages and provider commands alone", () => {
    expect(expandAgentSpacePrompt({ text: "Add dark mode", startsSwarm: false })).toBeNull();
    expect(expandAgentSpacePrompt({ text: "/compact", startsSwarm: true })).toBeNull();
    expect(expandAgentSpacePrompt({ text: "/model opus", startsSwarm: true })).toBeNull();
  });

  it("/solo opts a first message out, and /swarm starts one anywhere", () => {
    expect(expandAgentSpacePrompt({ text: "/solo fix the typo", startsSwarm: true })).toBe(
      "fix the typo",
    );
    expect(expandAgentSpacePrompt({ text: "/swarm ship it", startsSwarm: false })).toContain(
      "Swarm coordinator",
    );
  });

  it("/swarm --pipeline binds the pipeline before anything else", () => {
    const text =
      expandAgentSpacePrompt({
        text: "/swarm --pipeline scorched-earth verify the counters",
        startsSwarm: false,
      }) ?? "";
    expect(text).toContain('pipeline "scorched-earth"');
    expect(text).not.toContain("read-only");
    expect(text).toContain('role: "builder"');
    expect(text).toContain('role: "reviewer"');
    expect(text).toContain("without `fork`");
    expect(text).toContain("acceptance criteria");
    expect(text.endsWith("verify the counters")).toBe(true);
  });

  it("knows its own commands from a provider's", () => {
    expect(isAgentSpaceCommand("/swarm x")).toBe(true);
    expect(isAgentSpaceCommand("/grill-me")).toBe(true);
    expect(isAgentSpaceCommand("/compact")).toBe(false);
    // Removed commands go to the provider untouched.
    expect(isAgentSpaceCommand("/plan x")).toBe(false);
    expect(isAgentSpaceCommand("/smart x")).toBe(false);
  });
});

describe("startsSwarmByDefault", () => {
  it("starts a swarm only for a person's first message in a top-level thread", () => {
    expect(startsSwarmByDefault(firstUserTurn)).toBe(true);
    expect(startsSwarmByDefault({ ...firstUserTurn, defaultMode: "single" })).toBe(false);
    expect(startsSwarmByDefault({ ...firstUserTurn, isFirstTurn: false })).toBe(false);
    expect(startsSwarmByDefault({ ...firstUserTurn, message: { createdBy: "agent" } })).toBe(false);
    expect(
      startsSwarmByDefault({
        ...firstUserTurn,
        message: { createdBy: "user", scheduledTaskId: "task-1" },
      }),
    ).toBe(false);
  });

  it("never turns side chats, forks, subagents or workflow steps into coordinators", () => {
    for (const thread of [
      { ...topLevel, lineage: { parentThreadId: "thread-1" } },
      { ...topLevel, lineage: { parentThreadId: null, sideChat: true } },
      { ...topLevel, lineage: { parentThreadId: null, workflowStep: true } },
      { ...topLevel, delegatedFrom: { environmentId: "env" } },
      { ...topLevel, workflowRun: { runId: "run-1" } },
    ]) {
      expect(startsSwarmByDefault({ ...firstUserTurn, thread })).toBe(false);
    }
  });
});

it.effect.each([
  { type: "workspaceWrite", writableRoots: [], networkAccess: false },
  { type: "readOnly", access: { type: "restricted", readableRoots: [] }, networkAccess: false },
])("preserves the $type sandbox, approvals and plan mode on a Swarm turn", (sandboxPolicy) =>
  Effect.gen(function* () {
    const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
    const threadId = ThreadId.make("swarm-policy");
    const policy = { approvalPolicy: "on-request", sandboxPolicy };
    const layer = ProviderReplayHarness.layerWithRegistry(
      { name: "swarm-policy", runtimePolicyOverride: policy },
      ProviderAdapterRegistry.layerSingle(
        makeCapturingCodexAdapter(turns, { modelSelection, response: "Done" }),
      ),
      { runEffectWorker: false },
    );
    yield* Effect.gen(function* () {
      const orchestrator = yield* OrchestratorV2;
      const worker = yield* OrchestrationEffectWorkerV2;
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make("project"),
        title: "Swarm",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "plan",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("start"),
        threadId,
        messageId: MessageId.make("message"),
        text: "/swarm Plan a migration",
        attachments: [],
        dispatchMode: { type: "start_immediately" },
        createdBy: "user",
        creationSource: "web",
      });
      yield* worker.drain();
      const [turn] = yield* Ref.get(turns);
      expect(turn?.text).toContain("Swarm coordinator");
      expect(turn?.runtimePolicy).toMatchObject({
        ...policy,
        runtimeMode: "approval-required",
        interactionMode: "plan",
      });
    }).pipe(Effect.provide(layer));
  }),
);

describe("AgentSpaceSettings", () => {
  it.effect("defaults to swarm on a fresh database without creating PM3 tables", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const settings = yield* AgentSpaceSettings.AgentSpaceSettings;
      expect(yield* settings.getSettings).toEqual({
        enabled: false,
        defaultMode: "swarm",
        playbookVersion: 0,
        playbookOverrides: [],
      });
      expect(agentSpaceMode.get()).toBe("swarm");

      const updated = yield* settings.setSettings({ defaultMode: "single" });
      expect(updated).toEqual({
        enabled: false,
        defaultMode: "single",
        playbookVersion: 0,
        playbookOverrides: [],
      });
      expect(agentSpaceMode.get()).toBe("single");

      const tables = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'pm_%'
      `;
      const names = new Set(tables.map((row) => row.name));
      expect(names.has("pm_swarms")).toBe(true);
      expect(names.has("pm_settings")).toBe(true);
      expect(names.has("pm_threads")).toBe(false);
      expect(names.has("pm_asks")).toBe(false);
    }).pipe(
      Effect.provide(
        AgentSpaceSettings.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
      ),
    ),
  );

  it.effect("preserves and updates saved default mode when opening a legacy fork database", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE pm_migrations (
          migration_id INTEGER PRIMARY KEY NOT NULL,
          created_at DATETIME NOT NULL DEFAULT current_timestamp,
          name VARCHAR(255) NOT NULL
        )
      `;
      yield* sql`INSERT INTO pm_migrations (migration_id, name) VALUES (1, 'PmTables'), (5, 'PmWorkerComputers'), (103, 'PmSwarmProgress')`;
      yield* sql`CREATE TABLE pm_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL) WITHOUT ROWID`;
      yield* sql`INSERT INTO pm_settings (key, value_json) VALUES ('default_mode', '"single"')`;

      const { initial, afterWrite } = yield* Effect.gen(function* () {
        const settings = yield* AgentSpaceSettings.AgentSpaceSettings;
        const initial = yield* settings.getSettings;
        expect(agentSpaceMode.get()).toBe("single");
        const afterWrite = yield* settings.setSettings({ defaultMode: "swarm" });
        return { initial, afterWrite };
      }).pipe(Effect.provide(AgentSpaceSettings.layer));

      expect(initial).toEqual({
        enabled: false,
        defaultMode: "single",
        playbookVersion: 0,
        playbookOverrides: [],
      });
      expect(afterWrite).toEqual({
        enabled: false,
        defaultMode: "swarm",
        playbookVersion: 0,
        playbookOverrides: [],
      });
      expect(agentSpaceMode.get()).toBe("swarm");
      const rows = yield* sql<{ readonly value_json: string }>`
        SELECT value_json FROM pm_settings WHERE key = 'default_mode'
      `;
      expect(rows).toEqual([{ value_json: '"swarm"' }]);
    }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
  );
});
