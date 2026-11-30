import { RunId, ThreadId } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

export const DEFAULT_MAX_CONSECUTIVE_AUTO_TURNS = 6;

export class ProjectOrchestratorLedgerError extends Schema.TaggedError<ProjectOrchestratorLedgerError>()(
  "ProjectOrchestratorLedgerError",
  {
    operation: Schema.Literals([
      "getEntry",
      "recordAutoWake",
      "resetOnUserActivity",
      "clearWorker",
      "clearOrchestrator",
      "listOrchestratorsForWorker",
    ]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Project orchestrator ledger ${this.operation} failed.`;
  }
}

export interface ProjectOrchestratorLedgerEntry {
  readonly orchestratorThreadId: ThreadId;
  readonly workerThreadId: ThreadId;
  readonly lastWokenRunId: RunId | null;
  readonly lastWokenSequence: number;
  readonly consecutiveAutoTurns: number;
  readonly breakerTrippedAt: DateTime.Utc | null;
  readonly updatedAt: DateTime.Utc;
}

export interface RecordAutoWakeInput {
  readonly orchestratorThreadId: ThreadId;
  readonly workerThreadId: ThreadId;
  readonly runId?: RunId | null;
  readonly sequence?: number;
  readonly now: DateTime.Utc;
  readonly maxConsecutiveAutoTurns?: number;
}

export interface RecordAutoWakeResult {
  readonly allowed: boolean;
  readonly tripped: boolean;
  readonly justTripped: boolean;
  readonly consecutiveAutoTurns: number;
}

export interface ResetOnUserActivityInput {
  readonly orchestratorThreadId: ThreadId;
  readonly workerThreadId?: ThreadId;
  readonly now: DateTime.Utc;
}

interface LedgerRow {
  readonly orchestrator_thread_id: string;
  readonly worker_thread_id: string;
  readonly last_woken_run_id: string | null;
  readonly last_woken_sequence: number;
  readonly consecutive_auto_turns: number;
  readonly breaker_tripped_at: string | null;
  readonly updated_at: string;
}

function decodeRow(row: LedgerRow): ProjectOrchestratorLedgerEntry {
  return {
    orchestratorThreadId: ThreadId.make(row.orchestrator_thread_id),
    workerThreadId: ThreadId.make(row.worker_thread_id),
    lastWokenRunId: row.last_woken_run_id === null ? null : RunId.make(row.last_woken_run_id),
    lastWokenSequence: row.last_woken_sequence,
    consecutiveAutoTurns: row.consecutive_auto_turns,
    breakerTrippedAt:
      row.breaker_tripped_at === null ? null : DateTime.makeUnsafe(row.breaker_tripped_at),
    updatedAt: DateTime.makeUnsafe(row.updated_at),
  };
}

export class ProjectOrchestratorLedger extends Context.Service<
  ProjectOrchestratorLedger,
  {
    readonly getEntry: (
      orchestratorThreadId: ThreadId,
      workerThreadId: ThreadId,
    ) => Effect.Effect<ProjectOrchestratorLedgerEntry | null, ProjectOrchestratorLedgerError>;
    readonly recordAutoWake: (
      input: RecordAutoWakeInput,
    ) => Effect.Effect<RecordAutoWakeResult, ProjectOrchestratorLedgerError>;
    readonly resetOnUserActivity: (
      input: ResetOnUserActivityInput,
    ) => Effect.Effect<void, ProjectOrchestratorLedgerError>;
    readonly clearWorker: (
      workerThreadId: ThreadId,
      options?: { readonly exceptOrchestratorThreadId?: ThreadId },
    ) => Effect.Effect<void, ProjectOrchestratorLedgerError>;
    readonly clearOrchestrator: (
      orchestratorThreadId: ThreadId,
    ) => Effect.Effect<void, ProjectOrchestratorLedgerError>;
    readonly listOrchestratorsForWorker: (
      workerThreadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<ThreadId>, ProjectOrchestratorLedgerError>;
  }
>()("t3/orchestration-v2/ProjectOrchestratorLedger") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const getEntry: ProjectOrchestratorLedger["Service"]["getEntry"] = Effect.fn(
    "ProjectOrchestratorLedger.getEntry",
  )(
    function* (orchestratorThreadId, workerThreadId) {
      const rows = yield* sql<LedgerRow>`
        SELECT
          orchestrator_thread_id,
          worker_thread_id,
          last_woken_run_id,
          last_woken_sequence,
          consecutive_auto_turns,
          breaker_tripped_at,
          updated_at
        FROM project_orchestrator_ledger
        WHERE orchestrator_thread_id = ${orchestratorThreadId}
          AND worker_thread_id = ${workerThreadId}
        LIMIT 1
      `;
      return rows[0] === undefined ? null : decodeRow(rows[0]);
    },
    NodeSqliteClient.readOnly,
    Effect.mapError(
      (cause) => new ProjectOrchestratorLedgerError({ operation: "getEntry", cause }),
    ),
  );

  const recordAutoWake: ProjectOrchestratorLedger["Service"]["recordAutoWake"] = Effect.fn(
    "ProjectOrchestratorLedger.recordAutoWake",
  )(
    function* (input) {
      const maxTurns = Math.max(
        1,
        input.maxConsecutiveAutoTurns ?? DEFAULT_MAX_CONSECUTIVE_AUTO_TURNS,
      );
      const nowIso = DateTime.formatIso(input.now);
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const rows = yield* sql<LedgerRow>`
            SELECT
              orchestrator_thread_id,
              worker_thread_id,
              last_woken_run_id,
              last_woken_sequence,
              consecutive_auto_turns,
              breaker_tripped_at,
              updated_at
            FROM project_orchestrator_ledger
            WHERE orchestrator_thread_id = ${input.orchestratorThreadId}
              AND worker_thread_id = ${input.workerThreadId}
            LIMIT 1
          `;
          const existing = rows[0];
          if (existing !== undefined && existing.breaker_tripped_at !== null) {
            return {
              allowed: false,
              tripped: true,
              justTripped: false,
              consecutiveAutoTurns: existing.consecutive_auto_turns,
            } satisfies RecordAutoWakeResult;
          }

          const nextTurns = (existing?.consecutive_auto_turns ?? 0) + 1;
          const nextRunId = input.runId ?? existing?.last_woken_run_id ?? null;
          const nextSequence = Math.max(existing?.last_woken_sequence ?? 0, input.sequence ?? 0);
          const tripped = nextTurns > maxTurns;
          const breakerTrippedAt = tripped ? nowIso : null;

          yield* sql`
            INSERT INTO project_orchestrator_ledger (
              orchestrator_thread_id,
              worker_thread_id,
              last_woken_run_id,
              last_woken_sequence,
              consecutive_auto_turns,
              breaker_tripped_at,
              updated_at
            ) VALUES (
              ${input.orchestratorThreadId},
              ${input.workerThreadId},
              ${nextRunId},
              ${nextSequence},
              ${nextTurns},
              ${breakerTrippedAt},
              ${nowIso}
            )
            ON CONFLICT (orchestrator_thread_id, worker_thread_id) DO UPDATE SET
              last_woken_run_id = excluded.last_woken_run_id,
              last_woken_sequence = excluded.last_woken_sequence,
              consecutive_auto_turns = excluded.consecutive_auto_turns,
              breaker_tripped_at = excluded.breaker_tripped_at,
              updated_at = excluded.updated_at
          `;

          return {
            allowed: !tripped,
            tripped,
            justTripped: tripped,
            consecutiveAutoTurns: nextTurns,
          } satisfies RecordAutoWakeResult;
        }),
      );
    },
    Effect.mapError(
      (cause) => new ProjectOrchestratorLedgerError({ operation: "recordAutoWake", cause }),
    ),
  );

  const resetOnUserActivity: ProjectOrchestratorLedger["Service"]["resetOnUserActivity"] =
    Effect.fn("ProjectOrchestratorLedger.resetOnUserActivity")(
      function* (input) {
        const nowIso = DateTime.formatIso(input.now);
        if (input.workerThreadId !== undefined) {
          yield* sql`
          UPDATE project_orchestrator_ledger
          SET consecutive_auto_turns = 0,
              breaker_tripped_at = NULL,
              updated_at = ${nowIso}
          WHERE orchestrator_thread_id = ${input.orchestratorThreadId}
            AND worker_thread_id = ${input.workerThreadId}
        `;
          return;
        }
        yield* sql`
        UPDATE project_orchestrator_ledger
        SET consecutive_auto_turns = 0,
            breaker_tripped_at = NULL,
            updated_at = ${nowIso}
        WHERE orchestrator_thread_id = ${input.orchestratorThreadId}
      `;
      },
      Effect.mapError(
        (cause) => new ProjectOrchestratorLedgerError({ operation: "resetOnUserActivity", cause }),
      ),
    );

  const clearWorker: ProjectOrchestratorLedger["Service"]["clearWorker"] = Effect.fn(
    "ProjectOrchestratorLedger.clearWorker",
  )(
    function* (workerThreadId, options) {
      if (options?.exceptOrchestratorThreadId !== undefined) {
        yield* sql`
          DELETE FROM project_orchestrator_ledger
          WHERE worker_thread_id = ${workerThreadId}
            AND orchestrator_thread_id != ${options.exceptOrchestratorThreadId}
        `;
        return;
      }
      yield* sql`
        DELETE FROM project_orchestrator_ledger
        WHERE worker_thread_id = ${workerThreadId}
      `;
    },
    Effect.mapError(
      (cause) => new ProjectOrchestratorLedgerError({ operation: "clearWorker", cause }),
    ),
  );

  const clearOrchestrator: ProjectOrchestratorLedger["Service"]["clearOrchestrator"] = Effect.fn(
    "ProjectOrchestratorLedger.clearOrchestrator",
  )(
    function* (orchestratorThreadId) {
      yield* sql`
        DELETE FROM project_orchestrator_ledger
        WHERE orchestrator_thread_id = ${orchestratorThreadId}
      `;
    },
    Effect.mapError(
      (cause) => new ProjectOrchestratorLedgerError({ operation: "clearOrchestrator", cause }),
    ),
  );

  const listOrchestratorsForWorker: ProjectOrchestratorLedger["Service"]["listOrchestratorsForWorker"] =
    Effect.fn("ProjectOrchestratorLedger.listOrchestratorsForWorker")(
      function* (workerThreadId) {
        const rows = yield* sql<{ readonly orchestrator_thread_id: string }>`
          SELECT orchestrator_thread_id
          FROM project_orchestrator_ledger
          WHERE worker_thread_id = ${workerThreadId}
        `;
        return rows.map((row) => ThreadId.make(row.orchestrator_thread_id));
      },
      NodeSqliteClient.readOnly,
      Effect.mapError(
        (cause) =>
          new ProjectOrchestratorLedgerError({ operation: "listOrchestratorsForWorker", cause }),
      ),
    );

  return ProjectOrchestratorLedger.of({
    getEntry,
    recordAutoWake,
    resetOnUserActivity,
    clearWorker,
    clearOrchestrator,
    listOrchestratorsForWorker,
  });
});

export const layer = Layer.effect(ProjectOrchestratorLedger, make);
