import {
  resolveOrchestratorWorkerStatus,
  sortOrchestratorWorkers,
  summarizeOrchestratorWorkers,
  type OrchestratorWorkerCounts,
  type OrchestratorWorkerStatus,
} from "@t3tools/client-runtime/project-orchestrator";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

export type OrchestratorWorkerPillStatus = OrchestratorWorkerStatus;
export const resolveOrchestratorWorkerPillStatus = resolveOrchestratorWorkerStatus;

export interface OrchestratorWorkerPillModel {
  readonly worker: EnvironmentThreadShell;
  readonly status: OrchestratorWorkerPillStatus;
  readonly muted: boolean;
}

export interface OrchestratorWorkerStripSummaryBadge {
  readonly kind: "needsApproval" | "needsInput" | "failed" | "working" | "ready";
  readonly count: number;
}

export interface OrchestratorWorkerStripModel {
  readonly counts: OrchestratorWorkerCounts;
  readonly badges: ReadonlyArray<OrchestratorWorkerStripSummaryBadge>;
  readonly workers: ReadonlyArray<OrchestratorWorkerPillModel>;
}

export function deriveOrchestratorWorkerStripModel(
  workers: ReadonlyArray<EnvironmentThreadShell>,
): OrchestratorWorkerStripModel {
  const counts = summarizeOrchestratorWorkers(workers);
  const badges: OrchestratorWorkerStripSummaryBadge[] = [];
  if (counts.needsApproval > 0) badges.push({ kind: "needsApproval", count: counts.needsApproval });
  if (counts.needsInput > 0) badges.push({ kind: "needsInput", count: counts.needsInput });
  if (counts.failed > 0) badges.push({ kind: "failed", count: counts.failed });
  if (counts.working > 0) badges.push({ kind: "working", count: counts.working });
  if (counts.ready > 0) badges.push({ kind: "ready", count: counts.ready });

  const pillModels = sortOrchestratorWorkers(workers).map(
    (worker): OrchestratorWorkerPillModel => ({
      worker,
      status: resolveOrchestratorWorkerStatus(worker),
      muted: worker.orchestratorMuted === true,
    }),
  );

  return {
    counts,
    badges,
    workers: pillModels,
  };
}
