import type { OrchestratorWorkerCounts } from "@t3tools/client-runtime/project-orchestrator";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";

export type OrchestratorWorkerChipStatus = "approval" | "input" | "failed" | "working" | "ready";

const WORKER_STATUS_PRIORITY: Record<OrchestratorWorkerChipStatus, number> = {
  approval: 0,
  input: 1,
  failed: 2,
  working: 3,
  ready: 4,
};

export function resolveOrchestratorWorkerChipStatus(
  worker: Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "latestRun" | "source"
  >,
): OrchestratorWorkerChipStatus {
  if (worker.hasPendingApprovals) return "approval";
  if (worker.hasPendingUserInput) return "input";
  const status = worker.latestRun?.status ?? worker.source.status;
  if (status === "failed") return "failed";
  if (
    status === "queued" ||
    status === "preparing" ||
    status === "starting" ||
    status === "running" ||
    status === "waiting"
  ) {
    return "working";
  }
  return "ready";
}

/** Sorts workers with blocked and failed work first while keeping relative order within each bucket. */
export function sortOrchestratorWorkersForBoard<
  TWorker extends Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "latestRun" | "source"
  >,
>(workers: ReadonlyArray<TWorker>): TWorker[] {
  return [...workers].sort(
    (left, right) =>
      WORKER_STATUS_PRIORITY[resolveOrchestratorWorkerChipStatus(left)] -
      WORKER_STATUS_PRIORITY[resolveOrchestratorWorkerChipStatus(right)],
  );
}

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
