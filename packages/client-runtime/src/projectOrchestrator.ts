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
    const byId = threads.find(
      (thread) =>
        thread.environmentId === project.environmentId &&
        thread.id === project.orchestratorThreadId &&
        thread.deletedAt === null,
    );
    if (byId) return byId;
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
    if (worker.hasPendingApprovals) {
      needsApproval += 1;
      continue;
    }
    if (worker.hasPendingUserInput) {
      needsInput += 1;
      continue;
    }
    const status = worker.latestRun?.status ?? worker.source.status;
    if (status === "failed") {
      failed += 1;
    } else if (
      status === "queued" ||
      status === "preparing" ||
      status === "starting" ||
      status === "running" ||
      status === "waiting"
    ) {
      working += 1;
    } else {
      ready += 1;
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
