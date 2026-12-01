import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const columns = yield* sql<{ readonly name: string }>`
    PRAGMA table_info(projection_projects)
  `;
  const names = new Set(columns.map((column) => column.name));

  if (!names.has("orchestrator_thread_id")) {
    yield* sql`
      ALTER TABLE projection_projects
      ADD COLUMN orchestrator_thread_id TEXT
    `;
  }
  if (!names.has("instructions")) {
    yield* sql`
      ALTER TABLE projection_projects
      ADD COLUMN instructions TEXT
    `;
  }
  if (!names.has("pinned_context_json")) {
    yield* sql`
      ALTER TABLE projection_projects
      ADD COLUMN pinned_context_json TEXT NOT NULL DEFAULT '[]'
    `;
  }

  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_threads_managed_by_idx
    ON orchestration_v2_projection_threads(
      json_extract(payload_json, '$.managedByThreadId'),
      archived_at
    )
    WHERE deleted_at IS NULL
      AND json_valid(payload_json)
      AND json_extract(payload_json, '$.managedByThreadId') IS NOT NULL
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS project_orchestrator_ledger (
      orchestrator_thread_id TEXT NOT NULL,
      worker_thread_id TEXT NOT NULL,
      last_woken_run_id TEXT,
      last_woken_sequence INTEGER NOT NULL DEFAULT 0,
      consecutive_auto_turns INTEGER NOT NULL DEFAULT 0,
      breaker_tripped_at TEXT,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (orchestrator_thread_id, worker_thread_id)
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS project_orchestrator_ledger_worker_idx
    ON project_orchestrator_ledger(worker_thread_id)
  `;
});
