import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH,
  PROJECT_PINNED_CONTEXT_MAX,
  PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ServerConfig,
} from "@t3tools/contracts";
import type { MenuAction } from "@react-native-menu/menu";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

await vi.hoisted(async () => {
  const { createRequire } = await import("node:module");
  const req = createRequire(import.meta.url);
  const svgPath = req.resolve("react-native-svg");
  req.cache[svgPath] = {
    id: svgPath,
    filename: svgPath,
    loaded: true,
    exports: {},
  } as NodeJS.Module;
});

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  StyleSheet: { flatten: () => undefined },
  Keyboard: { dismiss: () => {} },
  Pressable: () => null,
  ScrollView: () => null,
  View: () => null,
}));
vi.mock("expo-haptics", () => ({
  selectionAsync: async () => {},
}));
vi.mock("expo-symbols", () => ({
  SymbolView: () => null,
}));
vi.mock("../../lib/uuid", () => ({
  uuidv4: () => "uuid-1",
}));
vi.mock("react-native-svg", () => ({}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("uniwind", () => ({
  withUniwind: <T>(component: T) => component,
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: () => null },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value, set: () => {} }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("react-native-keyboard-controller", () => ({
  useKeyboardState: () => 0,
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: () => {}, dispatch: () => {} }),
  usePreventRemove: () => {},
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: () => {},
  confirm: () => {},
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: () => null, AppTextInput: () => null }));
vi.mock("../../components/ui/Button", () => ({ Button: () => null }));
vi.mock("../../components/ui/ListRowLayout", () => ({ ListRowLayout: () => null }));
vi.mock("../../components/ui/ScreenScrollView", () => ({ ScreenScrollView: () => null }));
vi.mock("../settings/components/SettingsScreen", () => ({ SettingsScreen: () => null }));
vi.mock("../settings/components/SettingsSection", () => ({ SettingsSection: () => null }));
vi.mock("../settings/settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: [],
    projectGroups: [],
    selectedProjectKey: null,
  }),
}));
vi.mock("./PendingApprovalCard", () => ({ PendingApprovalCard: () => null }));
vi.mock("./PendingUserInputCard", () => ({ PendingUserInputCard: () => null }));
vi.mock("./useOpenLinkedThread", () => ({ useOpenLinkedThread: () => () => {} }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: undefined }));
vi.mock("../../state/composer-attachment-uploads", () => ({
  composerAttachmentUploadBlockReason: () => null,
  composerAttachmentUploadsAtom: Atom.make({}),
  composerAttachmentsStillUploading: () => false,
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => null,
  useProject: () => null,
  useQuietThreadShell: () => null,
}));
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: () => ({ isReady: true, presentation: null }),
}));
vi.mock("../../state/projects", () => ({
  projectEnvironment: { details: () => null, update: {} },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: null,
    error: null,
    isPending: false,
    refresh: () => {},
  }),
}));
vi.mock("../../state/question-attachment-preparation", () => ({
  resolveQuestionImagePreparations: () => {},
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/threads", () => ({
  childThreadApprovalsAtom: () => Atom.make([]),
  childThreadUserInputsAtom: () => Atom.make([]),
  threadEnvironment: {
    respondToApproval: {},
    respondToUserInput: {},
    dismissUserInput: {},
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: () => async () => ({ _tag: "Success", value: undefined }),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  clearComposerDraft: () => {},
  composerDraftsAtom: Atom.make({}),
  questionAttachmentDraftsAtom: () => Atom.make({}),
}));

import { isAppSymbolName } from "../../components/ui/AppSymbol.android";
import { questionAttachmentDraftKey } from "../../state/question-attachments";
import { createThreadListEnvironmentsAtom } from "../../state/thread-list-environments";
import { makeThreadShellFixture } from "../../test-fixtures";
import { isWorkspaceOverlayRoute } from "../layout/workspace-overlay-routes";
import {
  canAddProjectPinnedContext,
  hasProjectInstructionsUnsavedChanges,
  resolvePinnedContextListState,
  resolveProjectOverviewInstructionsMembers,
  resolveSettingsProjectInstructionsTarget,
} from "../settings/projectInstructions.logic";
import { resolveProjectInstructionsEditorState } from "../settings/SettingsProjectInstructionsRouteScreen";
import {
  ORCHESTRATOR_PLAYBOOKS,
  resolveOrchestratorWorkerStatus,
} from "@t3tools/client-runtime/project-orchestrator";
import { collectChildUserInputAttachments } from "./ChildThreadApprovals";
import { orchestratorPlaybookSymbol } from "./OrchestratorEmptyState";
import { deriveOrchestratorWorkerStripModel } from "./orchestratorWorkerStrip.logic";
import {
  buildOrchestratorThreadMenuActions,
  buildThreadListV2Items,
  buildThreadListV2ListItems,
  getThreadListV2OrderedSection,
  layoutThreadListV2RowMenuActions,
  partitionThreadArrangementSections,
  resolveOrchestratorInitProject,
  threadListV2ListItemsAreEqual,
} from "./threadListV2";
import { computeThreadMoveAvailability } from "./threadOrder";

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

    expect(resolveOrchestratorWorkerStatus(approvalWorker)).toBe("approval");
    expect(resolveOrchestratorWorkerStatus(inputWorker)).toBe("input");
    expect(resolveOrchestratorWorkerStatus(failedWorker)).toBe("failed");
    expect(resolveOrchestratorWorkerStatus(workingWorker)).toBe("working");
    expect(resolveOrchestratorWorkerStatus(readyWorker)).toBe("ready");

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
      { status: "approval", count: 1 },
      { status: "input", count: 1 },
      { status: "failed", count: 1 },
      { status: "working", count: 1 },
      { status: "ready", count: 1 },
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

describe("Project Orchestrator capability, Android symbols, and overlay regressions", () => {
  it("maps every buildOrchestratorThreadMenuActions image in Android AppSymbol", () => {
    const regular = makeThread({ id: ThreadId.make("regular"), title: "Regular" });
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

    const allActions = [
      ...buildOrchestratorThreadMenuActions({
        thread: regular,
        projectOrchestrationSupported: true,
        isScratchProject: false,
      }),
      ...buildOrchestratorThreadMenuActions({ thread: unmutedWorker }),
      ...buildOrchestratorThreadMenuActions({ thread: mutedWorker }),
    ];

    expect(allActions.length).toBeGreaterThan(0);
    for (const action of allActions) {
      expect(action.image).toBeTruthy();
      expect(isAppSymbolName(action.image!)).toBe(true);
    }

    for (const playbook of ORCHESTRATOR_PLAYBOOKS) {
      const symbol = orchestratorPlaybookSymbol(playbook.id);
      expect(typeof symbol === "string" && isAppSymbolName(symbol)).toBe(true);
    }
  });

  it("gates Attach to Orchestrator on projectOrchestration capability and !isScratch", () => {
    const regular = makeThread({ id: ThreadId.make("regular"), title: "Regular" });
    const managedWorker = makeThread({
      id: ThreadId.make("worker-1"),
      title: "Worker 1",
      managedByThreadId: ThreadId.make("orch-1"),
    });

    expect(
      buildOrchestratorThreadMenuActions({
        thread: regular,
        projectOrchestrationSupported: false,
        isScratchProject: false,
      }),
    ).toEqual([]);
    expect(
      buildOrchestratorThreadMenuActions({
        thread: regular,
        projectOrchestrationSupported: true,
        isScratchProject: true,
      }),
    ).toEqual([]);
    expect(
      buildOrchestratorThreadMenuActions({
        thread: managedWorker,
        projectOrchestrationSupported: false,
        isScratchProject: false,
      }).map((action) => action.id),
    ).toEqual(["orchestrator:mute", "orchestrator:detach"]);
  });

  it("tracks projectOrchestrationEnvironmentIds in createThreadListEnvironmentsAtom", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const makeConfig = (projectOrchestration?: boolean): ServerConfig =>
      ({
        providers: [],
        environment: {
          capabilities: projectOrchestration === undefined ? {} : { projectOrchestration },
          platform: { machine: "laptop" },
        },
        settings: {},
      }) as unknown as ServerConfig;

    const configs = Atom.make<ReadonlyMap<EnvironmentId, ServerConfig>>(
      new Map([
        [envA, makeConfig(true)],
        [envB, makeConfig(false)],
      ]),
    );
    const environments = createThreadListEnvironmentsAtom(configs, Atom.make([envA]));
    const registry = AtomRegistry.make();
    registry.mount(environments);
    try {
      expect([...registry.get(environments).projectOrchestrationEnvironmentIds]).toEqual([envA]);
      expect([...registry.get(environments).connectedEnvironmentIds]).toEqual([envA]);

      registry.set(
        configs,
        new Map([
          [envA, makeConfig(true)],
          [envB, makeConfig(true)],
        ]),
      );
      expect([...registry.get(environments).projectOrchestrationEnvironmentIds]).toEqual([
        envA,
        envB,
      ]);
      expect([...registry.get(environments).connectedEnvironmentIds]).toEqual([envA]);
    } finally {
      registry.dispose();
    }
  });

  it("prefers connected and operable checkouts in resolveOrchestratorInitProject", () => {
    const envDisconnected = EnvironmentId.make("env-disconnected");
    const envReadOnly = EnvironmentId.make("env-readonly");
    const envReady = EnvironmentId.make("env-ready");
    const projectDisconnected = makeProject({
      environmentId: envDisconnected,
      id: ProjectId.make("proj-disconnected"),
    });
    const projectReadOnly = makeProject({
      environmentId: envReadOnly,
      id: ProjectId.make("proj-readonly"),
    });
    const projectReady = makeProject({
      environmentId: envReady,
      id: ProjectId.make("proj-ready"),
    });
    const projectByKey = new Map<string, EnvironmentProject>([
      [`${envDisconnected}:${projectDisconnected.id}`, projectDisconnected],
      [`${envReadOnly}:${projectReadOnly.id}`, projectReadOnly],
      [`${envReady}:${projectReady.id}`, projectReady],
    ]);
    const capableIds = new Set([envDisconnected, envReadOnly, envReady]);

    expect(
      resolveOrchestratorInitProject({
        searchQuery: "",
        projectRefs: [
          { environmentId: envDisconnected, projectId: projectDisconnected.id },
          { environmentId: envReadOnly, projectId: projectReadOnly.id },
          { environmentId: envReady, projectId: projectReady.id },
        ],
        projectByKey,
        threads: [],
        projectOrchestrationEnvironmentIds: capableIds,
        connectedEnvironmentIds: new Set([envReadOnly, envReady]),
        operableEnvironmentIds: new Set([envDisconnected, envReady]),
      }),
    ).toBe(projectReady);

    expect(
      resolveOrchestratorInitProject({
        searchQuery: "",
        projectRefs: [
          { environmentId: envDisconnected, projectId: projectDisconnected.id },
          { environmentId: envReadOnly, projectId: projectReadOnly.id },
        ],
        projectByKey,
        threads: [],
        projectOrchestrationEnvironmentIds: capableIds,
        connectedEnvironmentIds: new Set([envReadOnly]),
        operableEnvironmentIds: new Set([envDisconnected]),
      }),
    ).toBe(projectReadOnly);

    expect(
      resolveOrchestratorInitProject({
        searchQuery: "",
        projectRefs: [
          { environmentId: envReadOnly, projectId: projectReadOnly.id },
          { environmentId: envDisconnected, projectId: projectDisconnected.id },
        ],
        projectByKey,
        threads: [],
        projectOrchestrationEnvironmentIds: capableIds,
        connectedEnvironmentIds: new Set(),
        operableEnvironmentIds: new Set([envDisconnected]),
      }),
    ).toBe(projectDisconnected);
  });

  it("gates resolveOrchestratorInitProject on !isScratch, capability across members, and existing orchestrators", () => {
    const envLegacy = EnvironmentId.make("env-legacy");
    const envModern = EnvironmentId.make("env-modern");
    const projectLegacy = makeProject({
      environmentId: envLegacy,
      id: ProjectId.make("proj-legacy"),
    });
    const projectModern = makeProject({
      environmentId: envModern,
      id: ProjectId.make("proj-modern"),
    });
    const scratchProject = makeProject({
      environmentId: envModern,
      id: ProjectId.make("proj-scratch"),
      isScratch: true,
    });
    const projectByKey = new Map<string, EnvironmentProject>([
      [`${envLegacy}:${projectLegacy.id}`, projectLegacy],
      [`${envModern}:${projectModern.id}`, projectModern],
      [`${envModern}:${scratchProject.id}`, scratchProject],
    ]);
    const capableIds = new Set([envModern]);

    expect(
      resolveOrchestratorInitProject({
        searchQuery: "",
        projectRefs: [
          { environmentId: envLegacy, projectId: projectLegacy.id },
          { environmentId: envModern, projectId: projectModern.id },
        ],
        projectByKey,
        threads: [],
        projectOrchestrationEnvironmentIds: capableIds,
      }),
    ).toBe(projectModern);

    expect(
      resolveOrchestratorInitProject({
        searchQuery: "",
        projectRefs: [{ environmentId: envModern, projectId: scratchProject.id }],
        projectByKey,
        threads: [],
        projectOrchestrationEnvironmentIds: capableIds,
      }),
    ).toBeNull();

    expect(
      resolveOrchestratorInitProject({
        searchQuery: "",
        projectRefs: [{ environmentId: envLegacy, projectId: projectLegacy.id }],
        projectByKey,
        threads: [],
        projectOrchestrationEnvironmentIds: capableIds,
      }),
    ).toBeNull();

    const existingOrchestrator = makeThread({
      environmentId: envModern,
      projectId: projectModern.id,
      id: ThreadId.make("orch-existing"),
      title: "Project Orchestrator",
      role: "orchestrator",
    });
    expect(
      resolveOrchestratorInitProject({
        searchQuery: "",
        projectRefs: [
          { environmentId: envLegacy, projectId: projectLegacy.id },
          { environmentId: envModern, projectId: projectModern.id },
        ],
        projectByKey,
        threads: [existingOrchestrator],
        projectOrchestrationEnvironmentIds: capableIds,
      }),
    ).toBeNull();
  });

  it("keeps move availability aligned with rendered sections when orchestrators and workers exist", () => {
    const orchestratorId = ThreadId.make("orch-1");
    const orchestrator = makeThread({
      id: orchestratorId,
      title: "Orchestrator",
      role: "orchestrator",
      activeOrderKey: "a",
    });
    const worker = makeThread({
      id: ThreadId.make("worker-1"),
      title: "Worker",
      managedByThreadId: orchestratorId,
      activeOrderKey: "b",
    });
    const firstRegular = makeThread({
      id: ThreadId.make("regular-1"),
      title: "First regular",
      activeOrderKey: "c",
    });
    const secondRegular = makeThread({
      id: ThreadId.make("regular-2"),
      title: "Second regular",
      activeOrderKey: "d",
    });
    const threads = [orchestrator, worker, firstRegular, secondRegular];
    const orderedActive = getThreadListV2OrderedSection({
      threads,
      section: "active",
      now: NOW,
    });
    expect(orderedActive.map((thread) => thread.id)).toEqual([firstRegular.id, secondRegular.id]);

    const moveAvailability = computeThreadMoveAvailability({
      allThreads: threads,
      section: "active",
      reorderableEnvironmentIds: new Set([environmentId]),
      ordered: orderedActive,
    });
    const layout = buildThreadListV2Items({
      threads,
      environmentId,
      searchQuery: "",
      now: NOW,
    });
    const listItems = buildThreadListV2ListItems({
      items: layout.items,
      pendingTasks: [],
      moveAvailability,
    });
    const byId = new Map(
      listItems
        .filter((item) => item.type === "v2-thread")
        .map((item) => [
          item.item.thread.id,
          { canMoveUp: item.canMoveUp, canMoveDown: item.canMoveDown },
        ]),
    );
    expect(byId.get(orchestratorId)).toEqual({ canMoveUp: false, canMoveDown: false });
    expect(byId.get(worker.id)).toEqual({ canMoveUp: false, canMoveDown: false });
    expect(byId.get(firstRegular.id)).toEqual({ canMoveUp: false, canMoveDown: true });
    expect(byId.get(secondRegular.id)).toEqual({ canMoveUp: true, canMoveDown: false });
  });

  it("lists ProjectWorkers as a workspace overlay route", () => {
    expect(isWorkspaceOverlayRoute("ProjectWorkers")).toBe(true);
  });
});

describe("SettingsProjectInstructions editor state guards", () => {
  it("blocks editing while details are null, pending, or failed, and holds saved value until refresh settles", () => {
    expect(
      resolveProjectInstructionsEditorState({
        data: null,
        isPending: false,
        error: null,
        draft: null,
      }).detailsLoaded,
    ).toBe(false);

    expect(
      resolveProjectInstructionsEditorState({
        data: { instructions: "old" },
        isPending: true,
        error: null,
        draft: null,
      }).detailsLoaded,
    ).toBe(false);

    expect(
      resolveProjectInstructionsEditorState({
        data: { instructions: "old" },
        isPending: false,
        error: "Network error",
        draft: null,
      }).detailsLoaded,
    ).toBe(false);

    const savedWhileStale = resolveProjectInstructionsEditorState({
      data: { instructions: "old" },
      isPending: true,
      error: null,
      draft: { serverValue: "old", value: "new", saved: true },
    });
    expect(savedWhileStale.displayedInstructions).toBe("new");
    expect(savedWhileStale.instructionsDirty).toBe(false);
    expect(savedWhileStale.activeDraft).not.toBeNull();

    const afterRefresh = resolveProjectInstructionsEditorState({
      data: { instructions: "new" },
      isPending: false,
      error: null,
      draft: { serverValue: "old", value: "new", saved: true },
    });
    expect(afterRefresh.detailsLoaded).toBe(true);
    expect(afterRefresh.activeDraft).toBeNull();
    expect(afterRefresh.displayedInstructions).toBe("new");
    expect(afterRefresh.instructionsDirty).toBe(false);
  });

  it("lists all non-scratch orchestration-capable checkouts in project overview", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const envLegacy = EnvironmentId.make("env-legacy");
    const checkoutA = makeProject({ environmentId: envA, id: ProjectId.make("proj-a") });
    const checkoutB = makeProject({ environmentId: envB, id: ProjectId.make("proj-b") });
    const scratch = makeProject({
      environmentId: envA,
      id: ProjectId.make("proj-scratch"),
      isScratch: true,
    });
    const legacy = makeProject({ environmentId: envLegacy, id: ProjectId.make("proj-legacy") });

    const targets = [
      {
        environmentId: envA,
        serverConfig: { environment: { capabilities: { projectOrchestration: true } } },
      },
      {
        environmentId: envB,
        serverConfig: { environment: { capabilities: { projectOrchestration: true } } },
      },
      {
        environmentId: envLegacy,
        serverConfig: { environment: { capabilities: { projectOrchestration: false } } },
      },
    ];

    expect(
      resolveProjectOverviewInstructionsMembers({
        members: [checkoutA, scratch, legacy, checkoutB],
        connectedTargets: targets,
      }),
    ).toEqual([checkoutA, checkoutB]);
  });

  it("never falls back to another project when explicit route params are missing, and gates omitted fallback", () => {
    const envLegacy = EnvironmentId.make("env-legacy");
    const envCapable = EnvironmentId.make("env-capable");
    const legacyMember = makeProject({
      environmentId: envLegacy,
      id: ProjectId.make("proj-legacy"),
    });
    const scratchMember = makeProject({
      environmentId: envCapable,
      id: ProjectId.make("proj-scratch"),
      isScratch: true,
    });
    const capableMember = makeProject({
      environmentId: envCapable,
      id: ProjectId.make("proj-capable"),
    });
    const groups = [
      {
        key: "group-1",
        members: [
          { project: legacyMember },
          { project: scratchMember },
          { project: capableMember },
        ],
      },
    ] as never;
    const selectedTargets = [
      {
        environmentId: envLegacy,
        serverConfig: { environment: { capabilities: { projectOrchestration: false } } },
      },
      {
        environmentId: envCapable,
        serverConfig: { environment: { capabilities: { projectOrchestration: true } } },
      },
    ];

    expect(
      resolveSettingsProjectInstructionsTarget({
        routeParams: { environmentId: String(envCapable), projectId: "missing-proj" },
        routeProject: null,
        projectGroups: groups,
        selectedProjectKey: "group-1",
        selectedTargets,
      }),
    ).toEqual({ kind: "missing-route-project" });

    expect(
      resolveSettingsProjectInstructionsTarget({
        routeParams: { environmentId: String(envCapable), projectId: String(capableMember.id) },
        routeProject: capableMember,
        projectGroups: groups,
        selectedProjectKey: "group-1",
        selectedTargets,
      }),
    ).toEqual({ kind: "ready", project: capableMember });

    expect(
      resolveSettingsProjectInstructionsTarget({
        routeParams: undefined,
        routeProject: null,
        projectGroups: groups,
        selectedProjectKey: "group-1",
        selectedTargets,
      }),
    ).toEqual({ kind: "ready", project: capableMember });

    expect(
      resolveSettingsProjectInstructionsTarget({
        routeParams: undefined,
        routeProject: null,
        projectGroups: [
          {
            key: "group-scratch-only",
            members: [{ project: legacyMember }, { project: scratchMember }],
          },
        ] as never,
        selectedProjectKey: "group-scratch-only",
        selectedTargets,
      }),
    ).toEqual({ kind: "no-project" });
  });

  it("enforces pinned context label and value max lengths in canAddProjectPinnedContext", () => {
    const base = {
      canEdit: true,
      detailsLoaded: true,
      savingContext: false,
      label: "Spec",
      value: "docs/spec.md",
      currentCount: 0,
    };

    expect(canAddProjectPinnedContext(base)).toBe(true);
    expect(
      canAddProjectPinnedContext({
        ...base,
        label: "a".repeat(PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH),
      }),
    ).toBe(true);
    expect(
      canAddProjectPinnedContext({
        ...base,
        label: "a".repeat(PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH + 1),
      }),
    ).toBe(false);
    expect(
      canAddProjectPinnedContext({
        ...base,
        value: "x".repeat(PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH),
      }),
    ).toBe(true);
    expect(
      canAddProjectPinnedContext({
        ...base,
        value: "x".repeat(PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH + 1),
      }),
    ).toBe(false);
    expect(
      canAddProjectPinnedContext({
        ...base,
        currentCount: PROJECT_PINNED_CONTEXT_MAX,
      }),
    ).toBe(false);
  });

  it("tracks unsaved draft changes across instructions and pinned context inputs, gated on canEdit", () => {
    expect(
      hasProjectInstructionsUnsavedChanges({
        canEdit: true,
        instructionsDirty: false,
        newPinnedContextLabel: "   ",
        newPinnedContextValue: "",
      }),
    ).toBe(false);
    expect(
      hasProjectInstructionsUnsavedChanges({
        canEdit: true,
        instructionsDirty: true,
        newPinnedContextLabel: "",
        newPinnedContextValue: "",
      }),
    ).toBe(true);
    expect(
      hasProjectInstructionsUnsavedChanges({
        canEdit: true,
        instructionsDirty: false,
        newPinnedContextLabel: "Spec",
        newPinnedContextValue: "",
      }),
    ).toBe(true);
    expect(
      hasProjectInstructionsUnsavedChanges({
        canEdit: true,
        instructionsDirty: false,
        newPinnedContextLabel: "",
        newPinnedContextValue: "docs/spec.md",
      }),
    ).toBe(true);
    expect(
      hasProjectInstructionsUnsavedChanges({
        canEdit: false,
        instructionsDirty: true,
        newPinnedContextLabel: "Spec",
        newPinnedContextValue: "docs/spec.md",
      }),
    ).toBe(false);
  });

  it("resolves pinned context list loading, error, empty, and populated states accurately", () => {
    expect(
      resolvePinnedContextListState({
        count: 0,
        dataLoaded: false,
        isPending: true,
        error: null,
      }),
    ).toBe("loading");
    expect(
      resolvePinnedContextListState({
        count: 0,
        dataLoaded: false,
        isPending: false,
        error: "Network error",
      }),
    ).toBe("error");
    expect(
      resolvePinnedContextListState({
        count: 0,
        dataLoaded: true,
        isPending: false,
        error: "Refresh failed",
      }),
    ).toBe("error");
    expect(
      resolvePinnedContextListState({
        count: 0,
        dataLoaded: true,
        isPending: false,
        error: null,
      }),
    ).toBe("empty");
    expect(
      resolvePinnedContextListState({
        count: 2,
        dataLoaded: true,
        isPending: false,
        error: "Refresh failed",
      }),
    ).toBe("populated");
  });
});

describe("Escalated child user input attachments", () => {
  const workerRef = {
    environmentId,
    threadId: ThreadId.make("worker-thread"),
  };
  const orchestratorRef = {
    environmentId,
    threadId: ThreadId.make("orchestrator-thread"),
  };
  const requestId = RuntimeRequestId.make("req-1");
  const workerKey = questionAttachmentDraftKey(
    workerRef.environmentId,
    workerRef.threadId,
    requestId,
    "q1",
  );
  const orchestratorKey = questionAttachmentDraftKey(
    orchestratorRef.environmentId,
    orchestratorRef.threadId,
    requestId,
    "q1",
  );

  it("collects attachments strictly from the worker thread draft and ignores orchestrator drafts", () => {
    const result = collectChildUserInputAttachments({
      thread: workerRef,
      requestId,
      questions: [{ id: "q1" }],
      composerDrafts: {
        [workerKey]: {
          text: "",
          attachments: [
            {
              id: "local-1",
              type: "image",
              name: "worker.png",
              mimeType: "image/png",
              sizeBytes: 128,
              uri: "file:///worker.png",
              uploadedAttachmentId: "att-worker-1",
              uploadEnvironmentId: environmentId,
            },
          ],
        },
        [orchestratorKey]: {
          text: "",
          attachments: [
            {
              id: "local-2",
              type: "image",
              name: "orch.png",
              mimeType: "image/png",
              sizeBytes: 256,
              uri: "file:///orch.png",
              uploadedAttachmentId: "att-orch-1",
              uploadEnvironmentId: environmentId,
            },
          ],
        },
      } as never,
      preparationCounts: {},
    });

    expect(result).toEqual({
      _tag: "ready",
      attachmentsByQuestionId: {
        q1: [
          {
            type: "image",
            id: "att-worker-1",
            name: "worker.png",
            mimeType: "image/png",
            sizeBytes: 128,
          },
        ],
      },
    });
  });

  it("blocks submit when worker attachments are preparing or not uploaded, and counts attachments in answers", () => {
    expect(
      collectChildUserInputAttachments({
        thread: workerRef,
        requestId,
        questions: [{ id: "q1" }],
        composerDrafts: {},
        preparationCounts: { [workerKey]: 1 },
      }),
    ).toEqual({ _tag: "preparing" });

    expect(
      collectChildUserInputAttachments({
        thread: workerRef,
        requestId,
        questions: [{ id: "q1" }],
        composerDrafts: {
          [workerKey]: {
            text: "",
            attachments: [
              {
                id: "local-1",
                type: "image",
                name: "worker.png",
                mimeType: "image/png",
                sizeBytes: 128,
                uri: "file:///worker.png",
              },
            ],
          },
        } as never,
        preparationCounts: {},
      }),
    ).toEqual({ _tag: "not_ready" });

    expect(
      buildPendingUserInputAnswers([{ id: "q1", options: [], allowCustomAnswer: true }], {
        q1: { attachmentCount: 1, attachmentsBlocked: false },
      }),
    ).toEqual({ q1: "" });
    expect(
      buildPendingUserInputAnswers([{ id: "q1", options: [], allowCustomAnswer: true }], {
        q1: { attachmentCount: 1, attachmentsBlocked: true },
      }),
    ).toBeNull();
  });
});

describe("ThreadArrangementSheet section partitioning", () => {
  it("never dumps active orchestrators or active managed workers into settled or inflates settledCount", () => {
    const orchestrator = makeThread({
      id: ThreadId.make("orch-1"),
      title: "Project Orchestrator",
      role: "orchestrator",
    });
    const activeWorker = makeThread({
      id: ThreadId.make("worker-active"),
      title: "Active Worker",
      managedByThreadId: orchestrator.id,
    });
    const pinnedRegular = makeThread({
      id: ThreadId.make("pinned-1"),
      title: "Pinned Thread",
      pinnedAt: NOW,
    });
    const activeRegular = makeThread({
      id: ThreadId.make("active-1"),
      title: "Active Thread",
    });
    const settledRegular = makeThread({
      id: ThreadId.make("settled-1"),
      title: "Settled Thread",
      settledOverride: "settled",
    });
    const queuedSettled = makeThread({
      id: ThreadId.make("settled-queued"),
      title: "Queued Settled Thread",
      settledOverride: "settled",
    });
    const snoozedThread = makeThread({
      id: ThreadId.make("snoozed-1"),
      title: "Snoozed Thread",
      snoozedUntil: "2026-06-03T00:00:00.000Z",
      settledOverride: "settled",
    });
    const unlistedSubagent = makeThread({
      id: ThreadId.make("subagent-1"),
      title: "Hidden Subagent",
      lineage: {
        parentThreadId: activeRegular.id,
        rootThreadId: activeRegular.id,
        relationshipToParent: "subagent",
      },
    });
    const archivedThread = makeThread({
      id: ThreadId.make("archived-1"),
      title: "Archived Thread",
      archivedAt: NOW,
      settledOverride: "settled",
    });

    const sections = partitionThreadArrangementSections({
      threads: [
        orchestrator,
        activeWorker,
        pinnedRegular,
        activeRegular,
        settledRegular,
        queuedSettled,
        snoozedThread,
        unlistedSubagent,
        archivedThread,
      ],
      now: NOW,
      queuedThreadKeys: new Set([`${environmentId}:${queuedSettled.id}`]),
      settlementEnvironmentIds: new Set([environmentId]),
      snoozeEnvironmentIds: new Set([environmentId]),
    });

    expect(sections.pinned.map((t) => t.id)).toEqual([pinnedRegular.id]);
    expect(sections.active.map((t) => t.id)).toEqual([activeRegular.id, queuedSettled.id]);
    expect(sections.snoozed.map((t) => t.id)).toEqual([snoozedThread.id]);
    expect(sections.settled.map((t) => t.id)).toEqual([settledRegular.id]);
    expect(sections.settled.length).toBe(1);
  });
});
