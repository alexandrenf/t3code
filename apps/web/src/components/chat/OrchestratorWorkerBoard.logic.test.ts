import {
  resolveOrchestratorWorkerStatus,
  sortOrchestratorWorkers,
  summarizeOrchestratorWorkers,
} from "@t3tools/client-runtime/project-orchestrator";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "../../test-fixtures";
import {
  buildOrchestratorSummaryItems,
  resolveOrchestratorWorkerChipStatus,
  sortOrchestratorWorkersForBoard,
} from "./OrchestratorWorkerBoard.logic";

const envId = EnvironmentId.make("environment-local");

describe("OrchestratorWorkerBoard.logic", () => {
  it("classifies worker chip status by approval, input, failed, working, then ready", () => {
    const approvalWorker = makeThreadFixture({
      id: ThreadId.make("w-approval"),
      environmentId: envId,
      hasPendingApprovals: true,
      hasPendingUserInput: true,
    });
    const inputWorker = makeThreadFixture({
      id: ThreadId.make("w-input"),
      environmentId: envId,
      hasPendingUserInput: true,
    });
    const failedWorker = makeThreadFixture({
      id: ThreadId.make("w-failed"),
      environmentId: envId,
      latestRun: {
        runId: RunId.make("run-fail"),
        status: "failed",
        assistantMessageId: null,
        requestedAt: "2026-08-07T15:00:00Z",
        startedAt: "2026-08-07T15:00:00Z",
        completedAt: "2026-08-07T15:01:00Z",
      },
    });
    const workingWorker = makeThreadFixture({
      id: ThreadId.make("w-working"),
      environmentId: envId,
      latestRun: {
        runId: RunId.make("run-work"),
        status: "running",
        assistantMessageId: null,
        requestedAt: "2026-08-07T15:00:00Z",
        startedAt: "2026-08-07T15:00:00Z",
        completedAt: null,
      },
    });
    const readyWorker = makeThreadFixture({
      id: ThreadId.make("w-ready"),
      environmentId: envId,
    });

    expect(resolveOrchestratorWorkerChipStatus(approvalWorker)).toBe("approval");
    expect(resolveOrchestratorWorkerChipStatus(inputWorker)).toBe("input");
    expect(resolveOrchestratorWorkerChipStatus(failedWorker)).toBe("failed");
    expect(resolveOrchestratorWorkerChipStatus(workingWorker)).toBe("working");
    expect(resolveOrchestratorWorkerChipStatus(readyWorker)).toBe("ready");

    const sorted = sortOrchestratorWorkersForBoard([
      readyWorker,
      workingWorker,
      failedWorker,
      inputWorker,
      approvalWorker,
    ]);
    expect(sorted.map((worker) => worker.id)).toEqual([
      approvalWorker.id,
      inputWorker.id,
      failedWorker.id,
      workingWorker.id,
      readyWorker.id,
    ]);

    const summary = buildOrchestratorSummaryItems(summarizeOrchestratorWorkers(sorted));
    expect(summary).toEqual([
      { status: "approval", count: 1 },
      { status: "input", count: 1 },
      { status: "failed", count: 1 },
      { status: "working", count: 1 },
      { status: "ready", count: 1 },
    ]);
  });

  it("omits zero-count buckets from summary items", () => {
    const readyA = makeThreadFixture({ id: ThreadId.make("r-a"), environmentId: envId });
    const readyB = makeThreadFixture({ id: ThreadId.make("r-b"), environmentId: envId });
    expect(buildOrchestratorSummaryItems(summarizeOrchestratorWorkers([readyA, readyB]))).toEqual([
      { status: "ready", count: 2 },
    ]);
  });

  it("reuses client-runtime worker status resolution and sorting", () => {
    expect(resolveOrchestratorWorkerChipStatus).toBe(resolveOrchestratorWorkerStatus);
    expect(sortOrchestratorWorkersForBoard).toBe(sortOrchestratorWorkers);
    const zeta = makeThreadFixture({
      id: ThreadId.make("w-z"),
      environmentId: envId,
      title: "Zeta",
    });
    const alpha = makeThreadFixture({
      id: ThreadId.make("w-a"),
      environmentId: envId,
      title: "Alpha",
    });
    expect(sortOrchestratorWorkersForBoard([zeta, alpha]).map((w) => w.title)).toEqual([
      "Alpha",
      "Zeta",
    ]);
  });
});
