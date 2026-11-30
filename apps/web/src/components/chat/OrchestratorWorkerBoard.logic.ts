import {
  resolveOrchestratorWorkerStatus,
  sortOrchestratorWorkers,
  type OrchestratorWorkerCounts,
  type OrchestratorWorkerStatus,
} from "@t3tools/client-runtime/project-orchestrator";

export type OrchestratorWorkerChipStatus = OrchestratorWorkerStatus;

export const resolveOrchestratorWorkerChipStatus = resolveOrchestratorWorkerStatus;

export const sortOrchestratorWorkersForBoard = sortOrchestratorWorkers;

export interface OrchestratorSummaryItem {
  readonly status: OrchestratorWorkerChipStatus;
  readonly count: number;
}

export function buildOrchestratorSummaryItems(
  counts: OrchestratorWorkerCounts,
): ReadonlyArray<OrchestratorSummaryItem> {
  const items: OrchestratorSummaryItem[] = [];
  if (counts.needsApproval > 0) items.push({ status: "approval", count: counts.needsApproval });
  if (counts.needsInput > 0) items.push({ status: "input", count: counts.needsInput });
  if (counts.failed > 0) items.push({ status: "failed", count: counts.failed });
  if (counts.working > 0) items.push({ status: "working", count: counts.working });
  if (counts.ready > 0) items.push({ status: "ready", count: counts.ready });
  return items;
}
