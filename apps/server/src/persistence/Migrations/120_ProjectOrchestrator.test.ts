import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("120_ProjectOrchestrator", (it) => {
  it.effect(
    "adds project orchestrator columns, managed worker index, and ledger table idempotently",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 119 });

        const createdAt = "2026-11-30T12:00:00.000Z";
        yield* sql`
        INSERT INTO projection_projects (
          project_id, title, workspace_root, scripts_json, created_at, updated_at
        ) VALUES ('proj-legacy', 'Legacy', '/tmp/legacy', '[]', ${createdAt}, ${createdAt})
      `;

        yield* runMigrations();

        const cols = yield* sql<{ readonly name: string }>`PRAGMA table_info(projection_projects)`;
        const colNames = new Set(cols.map((c) => c.name));
        assert.isTrue(colNames.has("orchestrator_thread_id"));
        assert.isTrue(colNames.has("instructions"));
        assert.isTrue(colNames.has("pinned_context_json"));

        const rows = yield* sql<{
          readonly orchestrator_thread_id: string | null;
          readonly instructions: string | null;
          readonly pinned_context_json: string;
        }>`
        SELECT orchestrator_thread_id, instructions, pinned_context_json
        FROM projection_projects
        WHERE project_id = 'proj-legacy'
      `;
        assert.deepEqual(rows, [
          { orchestrator_thread_id: null, instructions: null, pinned_context_json: "[]" },
        ]);

        const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND name = 'orchestration_v2_projection_threads_managed_by_idx'
      `;
        assert.equal(indexes.length, 1);

        yield* sql`
        INSERT INTO project_orchestrator_ledger (
          orchestrator_thread_id, worker_thread_id, last_woken_run_id, last_woken_sequence,
          consecutive_auto_turns, breaker_tripped_at, updated_at
        ) VALUES ('orch-1', 'worker-1', 'run-1', 42, 2, NULL, ${createdAt})
      `;
        const ledgerRows = yield* sql<{ readonly consecutive_auto_turns: number }>`
        SELECT consecutive_auto_turns FROM project_orchestrator_ledger
        WHERE orchestrator_thread_id = 'orch-1' AND worker_thread_id = 'worker-1'
      `;
        assert.deepEqual(ledgerRows, [{ consecutive_auto_turns: 2 }]);

        // Verify partial index covers listManagedWorkers (active & includeArchived) and listActiveManagedWorkers.
        const activeWorkersPlan = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT payload_json
          FROM orchestration_v2_projection_threads
          WHERE deleted_at IS NULL
            AND archived_at IS NULL
            AND json_valid(payload_json)
            AND json_extract(payload_json, '$.managedByThreadId') IS NOT NULL
            AND json_extract(payload_json, '$.managedByThreadId') = 'orch-1'
          ORDER BY updated_at DESC, thread_id ASC
        `;
        assert.isTrue(
          activeWorkersPlan.some((row) =>
            row.detail.includes("USING INDEX orchestration_v2_projection_threads_managed_by_idx"),
          ),
          `Expected managed_by_idx for includeArchived=false, got: ${JSON.stringify(activeWorkersPlan)}`,
        );

        const includeArchivedPlan = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT payload_json
          FROM orchestration_v2_projection_threads
          WHERE deleted_at IS NULL
            AND json_valid(payload_json)
            AND json_extract(payload_json, '$.managedByThreadId') IS NOT NULL
            AND json_extract(payload_json, '$.managedByThreadId') = 'orch-1'
          ORDER BY updated_at DESC, thread_id ASC
        `;
        assert.isTrue(
          includeArchivedPlan.some((row) =>
            row.detail.includes("USING INDEX orchestration_v2_projection_threads_managed_by_idx"),
          ),
          `Expected managed_by_idx for includeArchived=true, got: ${JSON.stringify(includeArchivedPlan)}`,
        );

        const allActiveManagedPlan = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT payload_json
          FROM orchestration_v2_projection_threads
            INDEXED BY orchestration_v2_projection_threads_managed_by_idx
          WHERE deleted_at IS NULL
            AND archived_at IS NULL
            AND json_valid(payload_json)
            AND json_extract(payload_json, '$.managedByThreadId') IS NOT NULL
            AND COALESCE(json_extract(payload_json, '$.role'), 'standard') != 'orchestrator'
            AND COALESCE(json_extract(payload_json, '$.orchestratorMuted'), 0) != 1
          ORDER BY updated_at ASC, thread_id ASC
        `;
        assert.isTrue(
          allActiveManagedPlan.some((row) =>
            row.detail.includes("USING INDEX orchestration_v2_projection_threads_managed_by_idx"),
          ),
          `Expected managed_by_idx for listActiveManagedWorkers, got: ${JSON.stringify(allActiveManagedPlan)}`,
        );
      }),
  );
});
