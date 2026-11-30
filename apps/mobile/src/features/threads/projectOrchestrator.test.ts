import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";
import {
  deriveOrchestratorWorkerStripModel,
  resolveOrchestratorWorkerPillStatus,
} from "./orchestratorWorkerStrip.logic";
import {
  buildOrchestratorThreadMenuActions,
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  layoutThreadListV2RowMenuActions,
  threadListV2ListItemsAreEqual,
} from "./threadListV2";

const environmentId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("project-1");
const NOW = "2026-06-02T00:00:00.000Z";

function makeThread(
  input: Partial<EnvironmentThreadShell> & Pick<EnvironmentThreadShell, "id" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    environmentId,
    projectId,
    ...input,
  });
}

function makeProject(overrides: Partial<EnvironmentProject> = {}): EnvironmentProject {
  return {
    environmentId,
    id: projectId,
    title: "T3 Code",
    workspaceRoot: "/repo/t3code",
    defaultModelSelection: null,
    scripts: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("Project Orchestrator thread list grouping and pinning", () => {
  it("pins the project orchestrator first and indents managed workers directly underneath", () => {
    const orchestratorId = ThreadId.make("orch-1");
    const orchestrator = makeThread({
      id: orchestratorId,
      title: "Project Orchestrator",
      role: "orchestrator",
      createdAt: "2026-06-01T10:00:00.000Z",
    });
    const pinnedRegular = makeThread({
      id: ThreadId.make("pinned-regular"),
      title: "Pinned standalone",
      pinnedAt: "2026-06-01T12:00:00.000Z",
      pinOrderKey: "a",
    });
    const workerActive = makeThread({
      id: ThreadId.make("worker-active"),
      title: "Worker active",
      managedByThreadId: orchestratorId,
      createdAt: "2026-06-01T11:00:00.000Z",
    });
    const workerMuted = makeThread({
      id: ThreadId.make("worker-muted"),
      title: "Worker muted",
      managedByThreadId: orchestratorId,
      orchestratorMuted: true,
      pinnedAt: "2026-06-01T13:00:00.000Z",
      pinOrderKey: "b",
    });
    const activeRegular = makeThread({
      id: ThreadId.make("active-regular"),
      title: "Regular active",
      createdAt: "2026-06-01T14:00:00.000Z",
    });

    const layout = buildThreadListV2Items({
      threads: [activeRegular, pinnedRegular, workerActive, workerMuted, orchestrator],
      environmentId,
      projectRefs: [{ environmentId, projectId }],
      searchQuery: "",
      now: NOW,
    });

    expect(layout.items.map((item) => item.thread.id)).toEqual([
      orchestratorId,
      ThreadId.make("worker-muted"),
      ThreadId.make("worker-active"),
      ThreadId.make("pinned-regular"),
      ThreadId.make("active-regular"),
    ]);

    expect(layout.items[0]).toMatchObject({
      isOrchestrator: true,
    });
    expect(layout.items[0]?.indentedUnderOrchestrator).toBeUndefined();

    expect(layout.items[1]).toMatchObject({
      indentedUnderOrchestrator: true,
      orchestratorMuted: true,
      pinned: true,
    });
    expect(layout.items[2]).toMatchObject({
      indentedUnderOrchestrator: true,
    });
    expect(layout.items[2]?.orchestratorMuted).toBeUndefined();

    expect(layout.items[3]?.indentedUnderOrchestrator).toBeUndefined();
    expect(layout.items[4]?.indentedUnderOrchestrator).toBeUndefined();
  });

  it("prepends an orchestrator initialization row when a scoped project has no orchestrator", () => {
    const project = makeProject();
    const regular = makeThread({
      id: ThreadId.make("thread-1"),
      title: "Fix bug",
    });
    const layout = buildThreadListV2Items({
      threads: [regular],
      environmentId,
      projectRefs: [{ environmentId, projectId }],
      searchQuery: "",
      now: NOW,
    });

    const listItems = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [],
      orchestratorInitProject: project,
    });

    expect(listItems[0]).toMatchObject({
      type: "v2-orchestrator-init",
      key: `v2-orchestrator-init:${environmentId}:${projectId}`,
      project,
      showTrailingDivider: true,
    });
    expect(listItems[1]?.type).toBe("v2-thread");
    expect(threadListV2ListItemsAreEqual(listItems[0]!, listItems[0]!)).toBe(true);
    expect(
      threadListV2ListItemsAreEqual(listItems[0]!, {
        ...listItems[0]!,
        showTrailingDivider: false,
      } as (typeof listItems)[0]),
    ).toBe(false);
  });

  it("detects orchestrator muted and indentation changes in list item equality", () => {
    const orchestratorId = ThreadId.make("orch-1");
    const orchestrator = makeThread({
      id: orchestratorId,
      title: "Orchestrator",
      role: "orchestrator",
    });
    const worker = makeThread({
      id: ThreadId.make("worker-1"),
      title: "Worker",
      managedByThreadId: orchestratorId,
      orchestratorMuted: false,
    });

    const before = buildThreadListV2ListItems({
      items: buildThreadListV2Items({
        threads: [orchestrator, worker],
        environmentId,
        searchQuery: "",
        now: NOW,
      }).items,
      pendingTasks: [],
    });
    const after = buildThreadListV2ListItems({
      items: buildThreadListV2Items({
        threads: [orchestrator, { ...worker, orchestratorMuted: true }],
        environmentId,
        searchQuery: "",
        now: NOW,
      }).items,
      pendingTasks: [],
    });

    expect(threadListV2ListItemsAreEqual(before[1]!, after[1]!)).toBe(false);
  });
});

describe("Project Orchestrator row context menu layout", () => {
  const actions = (...ids: string[]): MenuAction[] => ids.map((id) => ({ id, title: id }));
  const leafIds = (items: readonly MenuAction[]): string[] =>
    items.flatMap((item) => (item.subactions ? leafIds(item.subactions) : [item.id!]));

  it("nests attach action inside More on iOS and keeps it flat on Android for regular threads", () => {
    const regular = makeThread({ id: ThreadId.make("regular"), title: "Regular" });
    const orchestratorActions = buildOrchestratorThreadMenuActions({ thread: regular });
    expect(orchestratorActions.map((action) => action.id)).toEqual(["orchestrator:attach"]);

    const base = {
      direct: actions("copy-thread", "settle"),
      reorder: actions("arrange", "move-up", "move-down"),
      pin: actions("pin"),
      secondary: [...orchestratorActions, ...actions("rename", "archive", "delete")],
    };

    const iosMenu = layoutThreadListV2RowMenuActions({ ...base, nested: true });
    const androidMenu = layoutThreadListV2RowMenuActions({ ...base, nested: false });

    expect(iosMenu.map((action) => action.id)).toEqual(["copy-thread", "settle", "pin", "more"]);
    expect(iosMenu.at(-1)?.subactions?.map((action) => action.id)).toEqual([
      "arrange-menu",
      "orchestrator:attach",
      "rename",
      "archive",
      "delete",
    ]);
    expect(leafIds(iosMenu).toSorted()).toEqual(leafIds(androidMenu).toSorted());
  });

  it("offers mute/unmute and detach actions under More on iOS for managed workers", () => {
    const unmutedWorker = makeThread({
      id: ThreadId.make("worker-1"),
      title: "Worker 1",
      managedByThreadId: ThreadId.make("orch-1"),
      orchestratorMuted: false,
    });
    const mutedWorker = makeThread({
      id: ThreadId.make("worker-2"),
      title: "Worker 2",
      managedByThreadId: ThreadId.make("orch-1"),
      orchestratorMuted: true,
    });

    const unmutedActions = buildOrchestratorThreadMenuActions({ thread: unmutedWorker });
    const mutedActions = buildOrchestratorThreadMenuActions({ thread: mutedWorker });

    expect(unmutedActions.map((action) => action.id)).toEqual([
      "orchestrator:mute",
      "orchestrator:detach",
    ]);
    expect(mutedActions.map((action) => action.id)).toEqual([
      "orchestrator:unmute",
      "orchestrator:detach",
    ]);

    const iosMenu = layoutThreadListV2RowMenuActions({
      nested: true,
      direct: actions("copy-thread", "settle"),
      reorder: [],
      pin: [],
      secondary: [...mutedActions, ...actions("delete")],
    });
    expect(iosMenu.at(-1)?.id).toBe("more");
    expect(iosMenu.at(-1)?.subactions?.map((action) => action.id)).toEqual([
      "orchestrator:unmute",
      "orchestrator:detach",
      "delete",
    ]);
  });

  it("omits attach, detach, and mute actions on the orchestrator thread itself", () => {
    const orchestrator = makeThread({
      id: ThreadId.make("orch-1"),
      title: "Orchestrator",
      role: "orchestrator",
    });
    expect(buildOrchestratorThreadMenuActions({ thread: orchestrator })).toEqual([]);
  });
});

describe("OrchestratorWorkerStrip state logic", () => {
  it("summarizes worker counts and sorts pills by attention priority", () => {
    const orchestratorId = ThreadId.make("orch-1");
    const readyWorker = makeThread({
      id: ThreadId.make("w-ready"),
      title: "Alpha ready",
      managedByThreadId: orchestratorId,
      latestRun: {
        runId: RunId.make("r-1"),
        status: "completed",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: NOW,
        assistantMessageId: null,
      },
    });
    const workingWorker = makeThread({
      id: ThreadId.make("w-working"),
      title: "Beta working",
      managedByThreadId: orchestratorId,
      orchestratorMuted: true,
      latestRun: {
        runId: RunId.make("r-2"),
        status: "running",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: null,
        assistantMessageId: null,
      },
    });
    const failedWorker = makeThread({
      id: ThreadId.make("w-failed"),
      title: "Gamma failed",
      managedByThreadId: orchestratorId,
      latestRun: {
        runId: RunId.make("r-3"),
        status: "failed",
        requestedAt: NOW,
        startedAt: NOW,
        completedAt: NOW,
        assistantMessageId: null,
      },
    });
    const inputWorker = makeThread({
      id: ThreadId.make("w-input"),
      title: "Delta input",
      managedByThreadId: orchestratorId,
      hasPendingUserInput: true,
    });
    const approvalWorker = makeThread({
      id: ThreadId.make("w-approval"),
      title: "Epsilon approval",
      managedByThreadId: orchestratorId,
      hasPendingApprovals: true,
      hasPendingUserInput: true,
    });

    expect(resolveOrchestratorWorkerPillStatus(approvalWorker)).toBe("approval");
    expect(resolveOrchestratorWorkerPillStatus(inputWorker)).toBe("input");
    expect(resolveOrchestratorWorkerPillStatus(failedWorker)).toBe("failed");
    expect(resolveOrchestratorWorkerPillStatus(workingWorker)).toBe("working");
    expect(resolveOrchestratorWorkerPillStatus(readyWorker)).toBe("ready");

    const model = deriveOrchestratorWorkerStripModel([
      readyWorker,
      workingWorker,
      failedWorker,
      inputWorker,
      approvalWorker,
    ]);

    expect(model.counts).toEqual({
      total: 5,
      working: 1,
      needsInput: 1,
      needsApproval: 1,
      failed: 1,
      ready: 1,
      muted: 1,
    });
    expect(model.badges).toEqual([
      { kind: "needsApproval", count: 1 },
      { kind: "needsInput", count: 1 },
      { kind: "failed", count: 1 },
      { kind: "working", count: 1 },
      { kind: "ready", count: 1 },
    ]);
    expect(model.workers.map((entry) => [entry.worker.id, entry.status, entry.muted])).toEqual([
      [ThreadId.make("w-approval"), "approval", false],
      [ThreadId.make("w-input"), "input", false],
      [ThreadId.make("w-failed"), "failed", false],
      [ThreadId.make("w-working"), "working", true],
      [ThreadId.make("w-ready"), "ready", false],
    ]);
  });

  it("returns empty badges and workers when no workers are attached", () => {
    const model = deriveOrchestratorWorkerStripModel([]);
    expect(model.counts).toEqual({
      total: 0,
      working: 0,
      needsInput: 0,
      needsApproval: 0,
      failed: 0,
      ready: 0,
      muted: 0,
    });
    expect(model.badges).toEqual([]);
    expect(model.workers).toEqual([]);
  });
});
