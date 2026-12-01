import {
  buildOrchestratorSummaryItems,
  resolveOrchestratorWorkerStatus,
  sortOrchestratorWorkers,
  summarizeOrchestratorWorkers,
  type OrchestratorSummaryItem,
  type OrchestratorWorkerCounts,
  type OrchestratorWorkerStatus,
} from "@t3tools/client-runtime/project-orchestrator";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

export interface OrchestratorWorkerPillModel {
  readonly worker: EnvironmentThreadShell;
  readonly status: OrchestratorWorkerStatus;
  readonly muted: boolean;
}

export interface OrchestratorWorkerStripModel {
  readonly counts: OrchestratorWorkerCounts;
  readonly badges: ReadonlyArray<OrchestratorSummaryItem>;
  readonly workers: ReadonlyArray<OrchestratorWorkerPillModel>;
}

export function deriveOrchestratorWorkerStripModel(
  workers: ReadonlyArray<EnvironmentThreadShell>,
): OrchestratorWorkerStripModel {
  const counts = summarizeOrchestratorWorkers(workers);
  return {
    counts,
    badges: buildOrchestratorSummaryItems(counts),
    workers: sortOrchestratorWorkers(workers).map((worker): OrchestratorWorkerPillModel => ({
      worker,
      status: resolveOrchestratorWorkerStatus(worker),
      muted: worker.orchestratorMuted === true,
    })),
  };
}
