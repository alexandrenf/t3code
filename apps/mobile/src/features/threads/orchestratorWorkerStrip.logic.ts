import {
  summarizeOrchestratorWorkers,
  type OrchestratorWorkerCounts,
} from "@t3tools/client-runtime/project-orchestrator";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

export type OrchestratorWorkerPillStatus = "approval" | "input" | "failed" | "working" | "ready";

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

const STATUS_PRIORITY: Record<OrchestratorWorkerPillStatus, number> = {
  approval: 0,
  input: 1,
  failed: 2,
  working: 3,
  ready: 4,
};

export function resolveOrchestratorWorkerPillStatus(
  worker: Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "latestRun" | "source"
  >,
): OrchestratorWorkerPillStatus {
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

  const pillModels = workers
    .map((worker): OrchestratorWorkerPillModel => ({
      worker,
      status: resolveOrchestratorWorkerPillStatus(worker),
      muted: worker.orchestratorMuted === true,
    }))
    .sort(
      (left, right) =>
        STATUS_PRIORITY[left.status] - STATUS_PRIORITY[right.status] ||
        left.worker.title.localeCompare(right.worker.title),
    );

  return {
    counts,
    badges,
    workers: pillModels,
  };
}
