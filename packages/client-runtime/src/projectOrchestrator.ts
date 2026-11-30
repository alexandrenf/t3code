import type { ThreadId } from "@t3tools/contracts";

import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";

export function isOrchestratorThread(
  thread: Pick<EnvironmentThreadShell, "role"> | null | undefined,
): boolean {
  return thread?.role === "orchestrator";
}

export function isManagedWorkerThread(
  thread: Pick<EnvironmentThreadShell, "managedByThreadId"> | null | undefined,
): boolean {
  return thread?.managedByThreadId !== undefined && thread.managedByThreadId !== null;
}

export function getProjectOrchestratorThread(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  project:
    | Pick<EnvironmentProject, "environmentId" | "id" | "orchestratorThreadId">
    | null
    | undefined,
): EnvironmentThreadShell | null {
  if (!project) return null;
  if (project.orchestratorThreadId != null) {
    return (
      threads.find(
        (thread) =>
          thread.environmentId === project.environmentId &&
          thread.id === project.orchestratorThreadId &&
          thread.deletedAt === null &&
          thread.archivedAt === null,
      ) ?? null
    );
  }
  return (
    threads.find(
      (thread) =>
        thread.environmentId === project.environmentId &&
        thread.projectId === project.id &&
        thread.role === "orchestrator" &&
        thread.deletedAt === null &&
        thread.archivedAt === null,
    ) ?? null
  );
}

export function getOrchestratorWorkers(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  orchestrator:
    | Pick<EnvironmentThreadShell, "environmentId" | "id">
    | {
        readonly environmentId: EnvironmentThreadShell["environmentId"];
        readonly threadId: ThreadId;
      }
    | null
    | undefined,
): ReadonlyArray<EnvironmentThreadShell> {
  if (!orchestrator) return [];
  const orchestratorId = "threadId" in orchestrator ? orchestrator.threadId : orchestrator.id;
  return threads.filter(
    (thread) =>
      thread.environmentId === orchestrator.environmentId &&
      thread.managedByThreadId === orchestratorId &&
      thread.deletedAt === null &&
      thread.archivedAt === null,
  );
}

export type OrchestratorWorkerStatus = "approval" | "input" | "failed" | "working" | "ready";

const ORCHESTRATOR_WORKER_STATUS_PRIORITY: Record<OrchestratorWorkerStatus, number> = {
  approval: 0,
  input: 1,
  failed: 2,
  working: 3,
  ready: 4,
};

export function resolveOrchestratorWorkerStatus(
  worker: Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "latestRun" | "source"
  >,
): OrchestratorWorkerStatus {
  if (worker.hasPendingApprovals) return "approval";
  if (worker.hasPendingUserInput) return "input";
  const runStatus = worker.latestRun?.status ?? worker.source.status;
  if (runStatus === "failed") return "failed";
  if (
    runStatus === "queued" ||
    runStatus === "preparing" ||
    runStatus === "starting" ||
    runStatus === "running" ||
    runStatus === "waiting"
  ) {
    return "working";
  }
  return "ready";
}

export function sortOrchestratorWorkers<
  T extends Pick<
    EnvironmentThreadShell,
    "hasPendingApprovals" | "hasPendingUserInput" | "latestRun" | "source" | "title"
  >,
>(workers: ReadonlyArray<T>): ReadonlyArray<T> {
  return [...workers].sort((left, right) => {
    const priorityDiff =
      ORCHESTRATOR_WORKER_STATUS_PRIORITY[resolveOrchestratorWorkerStatus(left)] -
      ORCHESTRATOR_WORKER_STATUS_PRIORITY[resolveOrchestratorWorkerStatus(right)];
    if (priorityDiff !== 0) return priorityDiff;
    return left.title.localeCompare(right.title);
  });
}

export interface OrchestratorWorkerCounts {
  readonly total: number;
  readonly working: number;
  readonly needsInput: number;
  readonly needsApproval: number;
  readonly failed: number;
  readonly ready: number;
  readonly muted: number;
}

export function summarizeOrchestratorWorkers(
  workers: ReadonlyArray<EnvironmentThreadShell>,
): OrchestratorWorkerCounts {
  let working = 0;
  let needsInput = 0;
  let needsApproval = 0;
  let failed = 0;
  let ready = 0;
  let muted = 0;

  for (const worker of workers) {
    if (worker.orchestratorMuted === true) muted += 1;
    switch (resolveOrchestratorWorkerStatus(worker)) {
      case "approval":
        needsApproval += 1;
        break;
      case "input":
        needsInput += 1;
        break;
      case "failed":
        failed += 1;
        break;
      case "working":
        working += 1;
        break;
      case "ready":
        ready += 1;
        break;
    }
  }

  return {
    total: workers.length,
    working,
    needsInput,
    needsApproval,
    failed,
    ready,
    muted,
  };
}
