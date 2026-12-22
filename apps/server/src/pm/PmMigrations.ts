import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { expandAgentSpacePrompt, isCoordinatorBrief } from "../agentspace/AgentSpacePrompt.ts";

// The fork keeps its own ledger so upstream's `effect_sql_migrations` never sees a fork id: an
// upstream build opens a fork database unchanged, and the fork opens an upstream one by adding
// these tables. Only `CREATE ... IF NOT EXISTS pm_*`; never touch an upstream table, and no
// foreign keys into upstream tables (upstream rebuilds them).
const PM_MIGRATIONS_TABLE = "pm_migrations";

const createSwarmTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_swarms (
      swarm_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      coordinator_thread_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      next_seq INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS pm_swarms_coordinator ON pm_swarms (coordinator_thread_id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_swarm_channels (
      swarm_id TEXT NOT NULL,
      name TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT '',
      archived INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, name)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_swarm_members (
      swarm_id TEXT NOT NULL,
      name TEXT NOT NULL,
      thread_id TEXT NOT NULL UNIQUE,
      role TEXT,
      workspace_mode TEXT NOT NULL DEFAULT 'inherit',
      channels_json TEXT NOT NULL DEFAULT '["main"]',
      primary_channel TEXT NOT NULL DEFAULT 'main',
      added_by TEXT NOT NULL DEFAULT 'coordinator',
      state TEXT NOT NULL DEFAULT 'working',
      wait_since_seq INTEGER NOT NULL DEFAULT 0,
      mentions_only INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, name)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS pm_swarm_members_thread ON pm_swarm_members (thread_id)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_swarm_posts (
      swarm_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      channel TEXT NOT NULL DEFAULT 'main',
      sender TEXT NOT NULL,
      text TEXT NOT NULL,
      mentions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, seq)
    ) WITHOUT ROWID
  `;
});

const createThreadHarnessTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_thread_harness (
      thread_id TEXT PRIMARY KEY,
      role_name TEXT,
      tracked_skills_json TEXT NOT NULL DEFAULT '[]',
      tracked_context_files_json TEXT NOT NULL DEFAULT '[]',
      delivered_by_provider_thread_json TEXT NOT NULL DEFAULT '{}',
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
});

const createOrchestrationStudioTables = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_pipeline_runs (
      run_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      pm_thread_id TEXT,
      pipeline_name TEXT NOT NULL,
      goal TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'running',
      budget_usd REAL,
      spent_usd REAL NOT NULL DEFAULT 0,
      baseline_frontier_usd REAL NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS pm_pipeline_runs_project ON pm_pipeline_runs (project_id, updated_at)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_pipeline_stage_runs (
      run_id TEXT NOT NULL,
      stage_id TEXT NOT NULL,
      stage_index INTEGER NOT NULL,
      role_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      worker_thread_id TEXT,
      provider_model TEXT,
      tier TEXT,
      input_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0,
      cached_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      summary TEXT,
      artifacts_json TEXT NOT NULL DEFAULT '[]',
      started_at TEXT,
      completed_at TEXT,
      PRIMARY KEY (run_id, stage_id)
    ) WITHOUT ROWID
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_eval_runs (
      eval_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      target_kind TEXT NOT NULL DEFAULT 'web_app',
      baseline_model_json TEXT NOT NULL,
      treatment_pipeline TEXT NOT NULL,
      baseline_thread_id TEXT,
      treatment_thread_id TEXT,
      baseline_worktree TEXT,
      treatment_worktree TEXT,
      verify_commands_json TEXT NOT NULL DEFAULT '[]',
      verify_start_command TEXT,
      verify_url TEXT,
      status TEXT NOT NULL DEFAULT 'running',
      baseline_verify_json TEXT,
      treatment_verify_json TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS pm_eval_runs_project ON pm_eval_runs (project_id, updated_at)`;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_harness_learnings (
      learning_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      role_name TEXT NOT NULL,
      source_run_id TEXT,
      source_thread_id TEXT,
      category TEXT NOT NULL DEFAULT 'bug_pattern',
      title TEXT NOT NULL,
      rule_text TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'proposed',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS pm_harness_learnings_project ON pm_harness_learnings (project_id, status, created_at)`;
});

const createSwarmProgressTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_swarm_worker_progress (
      swarm_id TEXT NOT NULL,
      member_name TEXT NOT NULL,
      thread_id TEXT NOT NULL,
      assignment TEXT NOT NULL DEFAULT '',
      completed_json TEXT NOT NULL DEFAULT '[]',
      verification_json TEXT NOT NULL DEFAULT '[]',
      next_action TEXT NOT NULL DEFAULT '',
      blockers_json TEXT NOT NULL DEFAULT '[]',
      source TEXT NOT NULL DEFAULT 'initial',
      revision INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (swarm_id, member_name)
    ) WITHOUT ROWID
  `;
  yield* sql`CREATE INDEX IF NOT EXISTS pm_swarm_worker_progress_thread ON pm_swarm_worker_progress (thread_id)`;
});

const createAgentSpaceSettingsTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_settings (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL
    ) WITHOUT ROWID
  `;
});

const addSwarmPrimaryInstanceColumn = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A database whose ledger skipped PmSwarm has no pm_swarms yet; the CREATEs are idempotent.
  yield* createSwarmTables;
  const columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(pm_swarms)`;
  if (columns.some((col) => col.name === "primary_instance_id")) return;
  yield* sql`ALTER TABLE pm_swarms ADD COLUMN primary_instance_id TEXT`;
});

/**
 * Threads that began as coordinators before `pm_coordinators` existed. The SQL mirrors
 * `startsSwarmByDefault`; json_extract reads JSON null and a missing field alike.
 */
const seedCoordinators = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const single = yield* sql`
    SELECT 1 FROM pm_settings WHERE key = 'default_mode' AND value_json = '"single"'
  `;
  const threads = yield* sql<{
    readonly thread_id: string;
    readonly created_at: string;
    readonly text: string | null;
  }>`
    WITH threads AS (
      SELECT thread_id, created_at,
        CASE WHEN json_valid(payload_json) THEN payload_json END AS payload
      FROM orchestration_v2_projection_threads
      WHERE archived_at IS NULL AND deleted_at IS NULL
    ), first_messages AS (
      SELECT t.thread_id, t.created_at,
        CASE WHEN json_valid(m.payload_json) THEN m.payload_json END AS payload
      FROM threads t
      JOIN orchestration_v2_projection_messages m ON m.message_id = (
        SELECT message_id FROM orchestration_v2_projection_messages
        WHERE thread_id = t.thread_id AND role = 'user'
        ORDER BY created_at, message_id
        LIMIT 1
      )
      WHERE t.payload IS NOT NULL
        AND json_extract(t.payload, '$.lineage.parentThreadId') IS NULL
        AND json_extract(t.payload, '$.lineage.sideChat') IS NOT 1
        AND json_extract(t.payload, '$.lineage.workflowStep') IS NOT 1
        AND json_extract(t.payload, '$.delegatedFrom') IS NULL
        AND json_extract(t.payload, '$.workflowRun') IS NULL
    )
    SELECT thread_id, created_at, json_extract(payload, '$.text') AS text
    FROM first_messages
    WHERE json_extract(payload, '$.createdBy') = 'user'
      AND json_extract(payload, '$.scheduledTaskId') IS NULL
  `;
  for (const thread of threads) {
    const prompt = expandAgentSpacePrompt({
      text: thread.text ?? "",
      startsSwarm: single.length === 0,
    });
    if (prompt === null || !isCoordinatorBrief(prompt)) continue;
    yield* sql`
      INSERT OR IGNORE INTO pm_coordinators (thread_id, created_at)
      VALUES (${thread.thread_id}, ${thread.created_at})
    `;
  }
});

const createCoordinatorsTable = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    CREATE TABLE IF NOT EXISTS pm_coordinators (
      thread_id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    ) WITHOUT ROWID
  `;
  // Old threads only lose their seat in the Coordinators room, so this never blocks startup.
  yield* seedCoordinators.pipe(Effect.ignore({ log: true }));
});

const pmMigrationEntries = [
  // High ids keep Agent Space migrations compatible with databases migrated by earlier fork builds.
  [100, "PmSwarm", createSwarmTables],
  [101, "PmThreadHarness", createThreadHarnessTable],
  [102, "PmOrchestrationStudio", createOrchestrationStudioTables],
  [103, "PmSwarmProgress", createSwarmProgressTable],
  [104, "AgentSpaceSettings", createAgentSpaceSettingsTable],
  [105, "PmSwarmPrimaryInstance", addSwarmPrimaryInstanceColumn],
  [106, "PmCoordinators", createCoordinatorsTable],
] as const;

const run = Migrator.make({});

export const runPmMigrations = Effect.fn("PmMigrations.run")(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Earlier fork builds recorded PmSwarm at id 4; clear that legacy ledger row so 100..104 run idempotently.
  yield* sql`DELETE FROM pm_migrations WHERE migration_id = 4 AND name = 'PmSwarm'`.pipe(
    Effect.ignore,
  );
  return yield* run({
    table: PM_MIGRATIONS_TABLE,
    loader: Migrator.fromRecord(
      Object.fromEntries(
        pmMigrationEntries.map(([id, name, migration]) => [`${id}_${name}`, migration]),
      ),
    ),
  });
});
