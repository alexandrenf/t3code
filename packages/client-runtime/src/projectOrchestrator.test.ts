import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildOrchestratorInitPrompt,
  buildOrchestratorSummaryItems,
  canAttachThreadToOrchestrator,
  getOrchestratorWorkers,
  getProjectOrchestratorFromIndex,
  getProjectOrchestratorThread,
  indexProjectOrchestrators,
  isManagedWorkerThread,
  isOrchestratorThread,
  ORCHESTRATOR_PLAYBOOKS,
  resolveOrchestratorWorkerStatus,
  sortOrchestratorWorkers,
  summarizeOrchestratorWorkers,
} from "./projectOrchestrator.ts";
import { sideThreadComposer, sideThreadKindOf } from "./sideThread.ts";
import type { EnvironmentProject, EnvironmentThreadShell } from "./state/models.ts";

const envId = EnvironmentId.make("env-local");
const projectId = ProjectId.make("proj-1");
const orchestratorId = ThreadId.make("thread-orch");

function makeShell(
  overrides: Partial<EnvironmentThreadShell> & { id: ThreadId },
): EnvironmentThreadShell {
  return {
    environmentId: envId,
    projectId,
    title: "Thread",
    providerInstanceId: "claudeAgent" as EnvironmentThreadShell["providerInstanceId"],
    modelSelection: {
      instanceId: "claudeAgent" as EnvironmentThreadShell["providerInstanceId"],
      model: "claude-sonnet-5-5",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    lineage: { rootThreadId: overrides.id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    linkOrigin: null,
    delegatedFrom: null,
    workflowRun: null,
    activeProviderThreadId: null,
    latestRun: null,
    runtime: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    pendingBackgroundTasks: [],
    providerInstanceHistory: [],
    goal: null,
    itemCount: 0,
    visibleItemCount: 0,
    createdAt: "2026-11-30T00:00:00.000Z",
    updatedAt: "2026-11-30T00:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    unsettledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    pinOrderKey: null,
    activeOrderKey: null,
    pullRequests: [],
    deletedAt: null,
    source: { status: "idle" } as EnvironmentThreadShell["source"],
    ...overrides,
  };
}

describe("projectOrchestrator helpers", () => {
  it("identifies orchestrator threads, managed workers, and worker side-thread kind", () => {
    const orchestrator = makeShell({ id: orchestratorId, role: "orchestrator" });
    const worker1 = makeShell({
      id: ThreadId.make("worker-1"),
      role: "worker",
      managedByThreadId: orchestratorId,
      latestRun: {
        runId: RunId.make("run-1"),
        status: "running",
        requestedAt: null,
        startedAt: null,
        completedAt: null,
        assistantMessageId: null,
      },
    });
    const worker2 = makeShell({
      id: ThreadId.make("worker-2"),
      role: "worker",
      managedByThreadId: orchestratorId,
      hasPendingUserInput: true,
    });
    const worker3 = makeShell({
      id: ThreadId.make("worker-3"),
      role: "worker",
      managedByThreadId: orchestratorId,
      orchestratorMuted: true,
    });
    const standalone = makeShell({ id: ThreadId.make("standalone") });

    const project = {
      environmentId: envId,
      id: projectId,
      orchestratorThreadId: orchestratorId,
    } as Pick<EnvironmentProject, "environmentId" | "id" | "orchestratorThreadId">;

    const all = [orchestrator, worker1, worker2, worker3, standalone];
    expect(isOrchestratorThread(orchestrator)).toBe(true);
    expect(isOrchestratorThread(worker1)).toBe(false);
    expect(isManagedWorkerThread(worker1)).toBe(true);
    expect(isManagedWorkerThread(standalone)).toBe(false);
    expect(getProjectOrchestratorThread(all, project)?.id).toBe(orchestratorId);

    const workers = getOrchestratorWorkers(all, orchestrator);
    expect(workers.map((w) => w.id)).toEqual([worker1.id, worker2.id, worker3.id]);
    expect(summarizeOrchestratorWorkers(workers)).toEqual({
      total: 3,
      working: 1,
      needsInput: 1,
      needsApproval: 0,
      failed: 0,
      ready: 1,
      muted: 1,
    });

    expect(sideThreadKindOf(worker1)).toBe("worker");
    expect(sideThreadComposer("worker")).toBe("composer");
    expect(sideThreadKindOf(standalone)).toBeNull();
    expect(resolveOrchestratorWorkerStatus(worker2)).toBe("input");
    expect(resolveOrchestratorWorkerStatus(worker1)).toBe("working");
    expect(resolveOrchestratorWorkerStatus(worker3)).toBe("ready");
    expect(sortOrchestratorWorkers([worker3, worker1, worker2]).map((w) => w.id)).toEqual([
      worker2.id,
      worker1.id,
      worker3.id,
    ]);
  });

  it("ignores archived orchestrators and does not fall back to stale orchestrators when orchestratorThreadId is set", () => {
    const staleOrchestrator = makeShell({
      id: ThreadId.make("thread-orch-old"),
      role: "orchestrator",
    });
    const archivedCurrent = makeShell({
      id: orchestratorId,
      role: "orchestrator",
      archivedAt: "2026-11-30T01:00:00.000Z",
    });
    const project = {
      environmentId: envId,
      id: projectId,
      orchestratorThreadId: orchestratorId,
    } as Pick<EnvironmentProject, "environmentId" | "id" | "orchestratorThreadId">;

    expect(getProjectOrchestratorThread([staleOrchestrator, archivedCurrent], project)).toBeNull();
    expect(getProjectOrchestratorThread([staleOrchestrator], project)).toBeNull();
    expect(
      getProjectOrchestratorThread([staleOrchestrator], {
        environmentId: envId,
        id: projectId,
        orchestratorThreadId: null,
      })?.id,
    ).toBe(staleOrchestrator.id);
  });

  it("indexes project orchestrators once with identical semantics to getProjectOrchestratorThread", () => {
    const otherEnvId = EnvironmentId.make("env-remote");
    const otherProjectId = ProjectId.make("proj-2");
    const activeOrch = makeShell({ id: orchestratorId, role: "orchestrator" });
    const secondOrchSameProject = makeShell({
      id: ThreadId.make("thread-orch-second"),
      role: "orchestrator",
    });
    const archivedOrch = makeShell({
      id: ThreadId.make("thread-orch-archived"),
      role: "orchestrator",
      archivedAt: "2026-11-30T01:00:00.000Z",
    });
    const deletedOrch = makeShell({
      id: ThreadId.make("thread-orch-deleted"),
      role: "orchestrator",
      deletedAt: "2026-11-30T01:00:00.000Z",
    });
    const remoteOrch = makeShell({
      id: orchestratorId,
      environmentId: otherEnvId,
      projectId: otherProjectId,
      role: "orchestrator",
    });
    const threads = [archivedOrch, deletedOrch, activeOrch, secondOrchSameProject, remoteOrch];
    const index = indexProjectOrchestrators(threads);

    const cases: ReadonlyArray<
      Pick<EnvironmentProject, "environmentId" | "id" | "orchestratorThreadId"> | null | undefined
    > = [
      null,
      undefined,
      { environmentId: envId, id: projectId, orchestratorThreadId: orchestratorId },
      { environmentId: envId, id: projectId, orchestratorThreadId: archivedOrch.id },
      { environmentId: envId, id: projectId, orchestratorThreadId: deletedOrch.id },
      { environmentId: envId, id: projectId, orchestratorThreadId: ThreadId.make("missing") },
      { environmentId: envId, id: projectId, orchestratorThreadId: null },
      { environmentId: otherEnvId, id: otherProjectId, orchestratorThreadId: null },
      { environmentId: otherEnvId, id: projectId, orchestratorThreadId: null },
    ];

    for (const project of cases) {
      expect(getProjectOrchestratorFromIndex(index, project)).toBe(
        getProjectOrchestratorThread(threads, project),
      );
    }
    expect(
      getProjectOrchestratorFromIndex(index, {
        environmentId: envId,
        id: projectId,
        orchestratorThreadId: null,
      })?.id,
    ).toBe(activeOrch.id);
    expect(
      getProjectOrchestratorFromIndex(index, {
        environmentId: envId,
        id: projectId,
        orchestratorThreadId: archivedOrch.id,
      }),
    ).toBeNull();
  });

  it("builds ordered non-zero orchestrator summary items", () => {
    expect(
      buildOrchestratorSummaryItems({
        total: 0,
        working: 0,
        needsInput: 0,
        needsApproval: 0,
        failed: 0,
        ready: 0,
        muted: 2,
      }),
    ).toEqual([]);

    expect(
      buildOrchestratorSummaryItems({
        total: 9,
        working: 2,
        needsInput: 1,
        needsApproval: 3,
        failed: 1,
        ready: 2,
        muted: 1,
      }),
    ).toEqual([
      { status: "approval", count: 3 },
      { status: "input", count: 1 },
      { status: "failed", count: 1 },
      { status: "working", count: 2 },
      { status: "ready", count: 2 },
    ]);

    expect(
      buildOrchestratorSummaryItems({
        total: 3,
        working: 2,
        needsInput: 0,
        needsApproval: 0,
        failed: 0,
        ready: 1,
        muted: 0,
      }),
    ).toEqual([
      { status: "working", count: 2 },
      { status: "ready", count: 1 },
    ]);
  });

  it("canAttachThreadToOrchestrator mirrors server workerBindingRejectionReason", () => {
    const standard = makeShell({ id: ThreadId.make("t-std") });
    expect(canAttachThreadToOrchestrator(null)).toBe(false);
    expect(canAttachThreadToOrchestrator(undefined)).toBe(false);
    expect(canAttachThreadToOrchestrator(standard)).toBe(true);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({ id: ThreadId.make("t-orch"), role: "orchestrator" }),
      ),
    ).toBe(false);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({ id: ThreadId.make("t-worker"), managedByThreadId: orchestratorId }),
      ),
    ).toBe(false);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({ id: ThreadId.make("t-arch"), archivedAt: "2026-11-30T01:00:00.000Z" }),
      ),
    ).toBe(false);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({ id: ThreadId.make("t-del"), deletedAt: "2026-11-30T01:00:00.000Z" }),
      ),
    ).toBe(false);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({
          id: ThreadId.make("t-sub"),
          lineage: {
            rootThreadId: orchestratorId,
            parentThreadId: orchestratorId,
            relationshipToParent: "subagent",
          },
        }),
      ),
    ).toBe(false);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({
          id: ThreadId.make("t-side"),
          lineage: {
            rootThreadId: orchestratorId,
            parentThreadId: orchestratorId,
            relationshipToParent: null,
            sideChat: true,
          },
        }),
      ),
    ).toBe(false);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({
          id: ThreadId.make("t-wf-step"),
          lineage: {
            rootThreadId: ThreadId.make("t-wf-step"),
            parentThreadId: null,
            relationshipToParent: null,
            workflowStep: true,
          },
        }),
      ),
    ).toBe(false);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({
          id: ThreadId.make("t-delegated"),
          delegatedFrom: {} as NonNullable<EnvironmentThreadShell["delegatedFrom"]>,
        }),
      ),
    ).toBe(false);
    expect(
      canAttachThreadToOrchestrator(
        makeShell({
          id: ThreadId.make("t-wf-run"),
          workflowRun: {} as NonNullable<EnvironmentThreadShell["workflowRun"]>,
        }),
      ),
    ).toBe(false);
  });

  it("builds distinct orchestrator init prompts for empty vs active boards and exposes playbooks", () => {
    const freshPrompt = buildOrchestratorInitPrompt({
      projectTitle: "T3 Code",
      activeWorkerCount: 0,
    });
    expect(freshPrompt).toContain('for "T3 Code"');
    expect(freshPrompt).toContain("t3_project_read");
    expect(freshPrompt).toContain("pull_request_list");
    expect(freshPrompt).toContain("Do not edit files or launch workers yet");

    const rolloverPrompt = buildOrchestratorInitPrompt({
      projectTitle: "T3 Code",
      activeWorkerCount: 3,
    });
    expect(rolloverPrompt).toContain("managedByCurrentThread: true");
    expect(rolloverPrompt).toContain("t3_pending_request");

    expect(ORCHESTRATOR_PLAYBOOKS.map((p) => p.id)).toEqual([
      "plan-and-delegate",
      "triage-prs-ci",
      "audit-board",
      "draft-instructions",
    ]);
    expect(ORCHESTRATOR_PLAYBOOKS[0]?.mode).toBe("prefill");
  });
});
