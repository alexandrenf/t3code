import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { ChildThreadUserInput } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { makeThreadShellFixture } from "../../test-fixtures";

type Children = { readonly children?: ReactNode };

const harness = vi.hoisted(() => ({
  openLinkedThread: vi.fn(),
  dispatch: vi.fn(),
  navigate: vi.fn(),
  dismissUserInput: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  threads: [] as EnvironmentThreadShell[],
  orchestratorShell: null as EnvironmentThreadShell | null,
  childUserInputs: [] as ChildThreadUserInput[],
  lastPendingUserInputProps: null as null | {
    readonly onInputFocusChange?: (focused: boolean) => void;
    readonly onDismiss: () => Promise<unknown>;
  },
  getLastPendingUserInputProps() {
    return harness.lastPendingUserInputProps;
  },
}));

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Keyboard: { dismiss: () => {} },
  View: ({ children, className }: Children & { readonly className?: string }) => (
    <div data-rn="View" data-classname={className}>
      {children}
    </div>
  ),
  ScrollView: ({
    children,
    horizontal,
    className,
  }: Children & { readonly horizontal?: boolean; readonly className?: string }) => (
    <div
      data-rn="ScrollView"
      data-horizontal={horizontal ? "true" : "false"}
      data-classname={className}
    >
      {children}
    </div>
  ),
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
    disabled,
    className,
  }: Children & {
    readonly onPress?: () => void;
    readonly accessibilityLabel?: string;
    readonly disabled?: boolean;
    readonly className?: string;
  }) => (
    <button
      type="button"
      data-rn="Pressable"
      data-classname={className}
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: ({ children }: Children) => <div>{children}</div> },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: number) => ({ value, set: () => {} }),
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));
vi.mock("expo-haptics", () => ({
  selectionAsync: async () => {},
}));
vi.mock("@react-navigation/native", () => ({
  StackActions: {
    push: (name: string, params?: object) => ({ type: "PUSH", name, params }),
    replace: (name: string, params?: object) => ({ type: "REPLACE", name, params }),
  },
  useNavigation: () => ({
    navigate: harness.navigate,
    dispatch: harness.dispatch,
    goBack: () => {},
  }),
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({ AppActivityIndicator: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    className,
    numberOfLines,
  }: Children & { readonly className?: string; readonly numberOfLines?: number }) => (
    <span
      data-rn="Text"
      data-classname={className}
      data-lines={numberOfLines === undefined ? undefined : String(numberOfLines)}
    >
      {children}
    </span>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: () => {},
  confirm: () => {},
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => () => {},
}));
vi.mock("./thread-inspector-navigation", () => ({
  useOpenThreadInspector: () => () => false,
}));
vi.mock("./useOpenLinkedThread", () => ({
  useOpenLinkedThread: () => harness.openLinkedThread,
}));
vi.mock("./PendingApprovalCard", () => ({ PendingApprovalCard: () => null }));
vi.mock("./PendingUserInputCard", () => ({
  PendingUserInputCard: (props: {
    readonly onInputFocusChange?: (focused: boolean) => void;
    readonly onDismiss: () => Promise<unknown>;
  }) => {
    harness.lastPendingUserInputProps = props;
    return <div data-testid="pending-user-input-card" />;
  },
}));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: {
    get: () => ({}),
    set: () => {},
  },
}));
vi.mock("../../state/composer-attachment-uploads", () => ({
  composerAttachmentUploadBlockReason: () => null,
  composerAttachmentUploadsAtom: Atom.make({}),
  composerAttachmentsStillUploading: () => false,
}));
vi.mock("../../state/entities", () => ({
  useProject: () => null,
  useServerConfigs: () => new Map(),
  useThreadShell: () => harness.orchestratorShell,
  useThreadShells: () => harness.threads,
}));
vi.mock("../../state/projects", () => ({
  projectEnvironment: { ensureOrchestrator: { _tag: "ensureOrchestrator" } },
}));
vi.mock("../../state/question-attachment-preparation", () => ({
  resolveQuestionImagePreparations: () => {},
}));
vi.mock("../../state/question-attachments", () => ({
  questionAttachmentDraftKey: (...parts: string[]) => parts.join(":"),
  questionAttachmentDraftPrefix: (...parts: string[]) => parts.join(":"),
  questionAttachmentPreparationAtom: Atom.make({}),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
}));
vi.mock("../../state/threads", () => ({
  childThreadApprovalsAtom: () => Atom.make([]),
  childThreadUserInputsAtom: () => Atom.make(harness.childUserInputs),
  threadEnvironment: {
    updateMetadata: { _tag: "updateMetadata" },
    respondToApproval: { _tag: "respondToApproval" },
    respondToUserInput: { _tag: "respondToUserInput" },
    dismissUserInput: { _tag: "dismissUserInput" },
  },
}));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { readonly _tag?: string }) =>
    command._tag === "dismissUserInput"
      ? harness.dismissUserInput
      : async () => ({ _tag: "Success" as const, value: undefined }),
}));
vi.mock("../../state/use-composer-drafts", () => ({
  clearComposerDraft: () => {},
  composerDraftsAtom: Atom.make({}),
  questionAttachmentDraftsAtom: () => Atom.make({}),
}));

import { ChildThreadApprovals } from "./ChildThreadApprovals";
import { ManagedByOrchestratorBar, OrchestratorWorkerStrip } from "./OrchestratorWorkerStrip";
import { ProjectWorkersSheet } from "./ProjectWorkersSheet";

const environmentId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("project-1");
const orchestratorId = ThreadId.make("orch-1");
const workerId = ThreadId.make("worker-1");

function renderElement(element: ReactNode) {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const container = document.createElement("div");
  const root = createRoot(container);
  act(() => root.render(element));
  return {
    container,
    [Symbol.dispose]() {
      act(() => root.unmount());
    },
  };
}

describe("OrchestratorWorkerStrip and ManagedByOrchestratorBar", () => {
  it("renders summary badges in a dedicated horizontal row and opens workers via useOpenLinkedThread", async () => {
    harness.openLinkedThread.mockClear();
    harness.dispatch.mockClear();
    harness.threads = [
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: workerId,
        title: "Worker Alpha",
        managedByThreadId: orchestratorId,
        hasPendingApprovals: true,
      }),
    ];

    using rendered = renderElement(
      <OrchestratorWorkerStrip
        environmentId={environmentId}
        projectId={projectId}
        orchestratorThreadId={orchestratorId}
        canOperateThread
      />,
    );

    const horizontalScrollViews = rendered.container.querySelectorAll(
      '[data-rn="ScrollView"][data-horizontal="true"]',
    );
    // Row 1 (actions), Row 2 (summary badges), Row 3 (worker pills) are separate rows.
    expect(horizontalScrollViews.length).toBe(3);
    expect(horizontalScrollViews[1]?.textContent).toContain("1 approval");

    const workerButton = rendered.container.querySelector(
      'button[aria-label="Open worker Worker Alpha"]',
    ) as HTMLButtonElement | null;
    expect(workerButton).not.toBeNull();
    await act(async () => workerButton!.click());

    expect(harness.openLinkedThread).toHaveBeenCalledWith({
      environmentId: String(environmentId),
      threadId: String(workerId),
    });
    expect(harness.dispatch).not.toHaveBeenCalled();
  });

  it("opens the orchestrator from ManagedByOrchestratorBar via useOpenLinkedThread", async () => {
    harness.openLinkedThread.mockClear();
    harness.dispatch.mockClear();
    harness.orchestratorShell = makeThreadShellFixture({
      environmentId,
      projectId,
      id: orchestratorId,
      title: "Project Orchestrator",
      role: "orchestrator",
    });

    using rendered = renderElement(
      <ManagedByOrchestratorBar
        environmentId={environmentId}
        threadId={workerId}
        orchestratorThreadId={orchestratorId}
        muted={false}
        canOperateThread
      />,
    );

    const orchestratorButton = rendered.container.querySelector(
      'button[aria-label="Managed by Orchestrator, open Project Orchestrator"]',
    ) as HTMLButtonElement | null;
    expect(orchestratorButton).not.toBeNull();
    await act(async () => orchestratorButton!.click());

    expect(harness.openLinkedThread).toHaveBeenCalledWith({
      environmentId: String(environmentId),
      threadId: String(orchestratorId),
    });
    expect(harness.dispatch).not.toHaveBeenCalled();
  });
});

describe("ChildThreadApprovals", () => {
  it("forwards onInputFocusChange and blocks dismiss when entry.userInput.dismissible is false", async () => {
    harness.dismissUserInput.mockClear();
    harness.lastPendingUserInputProps = null;
    const onInputFocusChange = vi.fn();

    harness.childUserInputs = [
      {
        thread: { environmentId, threadId: workerId },
        title: "Worker Alpha",
        userInput: {
          requestId: RuntimeRequestId.make("req-1"),
          responseCapability: "resumable",
          dismissible: false,
          questions: [],
        } as never,
      },
    ];

    {
      using _rendered = renderElement(
        <ChildThreadApprovals
          threadRef={{ environmentId, threadId: orchestratorId }}
          maxHeight={{ value: 600 } as never}
          onInputFocusChange={onInputFocusChange}
        />,
      );

      expect(harness.getLastPendingUserInputProps()?.onInputFocusChange).toBe(onInputFocusChange);
      await act(async () => {
        await harness.getLastPendingUserInputProps()?.onDismiss();
      });
      expect(harness.dismissUserInput).not.toHaveBeenCalled();
    }

    harness.childUserInputs = [
      {
        thread: { environmentId, threadId: workerId },
        title: "Worker Alpha",
        userInput: {
          requestId: RuntimeRequestId.make("req-2"),
          responseCapability: "resumable",
          dismissible: true,
          questions: [],
        } as never,
      },
    ];

    {
      using _rendered = renderElement(
        <ChildThreadApprovals
          threadRef={{ environmentId, threadId: orchestratorId }}
          maxHeight={{ value: 600 } as never}
          onInputFocusChange={onInputFocusChange}
        />,
      );

      await act(async () => {
        await harness.getLastPendingUserInputProps()?.onDismiss();
      });
      expect(harness.dismissUserInput).toHaveBeenCalledTimes(1);
    }
  });
});

describe("ProjectWorkersSheet", () => {
  it("places Mute/Unmute and Detach on a separate second row and keeps Muted badge and status single-line", () => {
    harness.orchestratorShell = makeThreadShellFixture({
      environmentId,
      projectId,
      id: orchestratorId,
      title: "Project Orchestrator",
      role: "orchestrator",
    });
    harness.threads = [
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: workerId,
        title: "Very long worker title for narrow 375px screens",
        branch: "feat/very-long-branch-name-that-should-not-be-crushed",
        managedByThreadId: orchestratorId,
        orchestratorMuted: true,
      }),
    ];

    using rendered = renderElement(
      <ProjectWorkersSheet
        route={{ params: { environmentId, threadId: orchestratorId } } as never}
      />,
    );

    const inspectButton = rendered.container.querySelector(
      'button[aria-label="Inspect worker Very long worker title for narrow 375px screens"]',
    );
    const unmuteButton = rendered.container.querySelector(
      'button[aria-label="Unmute Very long worker title for narrow 375px screens"]',
    );
    const detachButton = rendered.container.querySelector(
      'button[aria-label="Detach Very long worker title for narrow 375px screens from Orchestrator"]',
    );
    expect(inspectButton).not.toBeNull();
    expect(unmuteButton).not.toBeNull();
    expect(detachButton).not.toBeNull();

    // Row container stacks vertically (not flex-row) so actions sit on a clean second row.
    const rowContainer = inspectButton!.parentElement;
    expect(rowContainer?.getAttribute("data-classname")).not.toContain("flex-row");
    expect(unmuteButton!.parentElement?.parentElement).toBe(rowContainer);

    const mutedSpan = [...rendered.container.querySelectorAll('[data-rn="Text"]')].find(
      (node) => node.textContent === "Muted",
    );
    expect(mutedSpan?.getAttribute("data-lines")).toBe("1");
    expect(mutedSpan?.getAttribute("data-classname")).toContain("shrink-0");
    expect(mutedSpan?.parentElement?.getAttribute("data-classname")).toContain("shrink-0");

    const statusSpan = [...rendered.container.querySelectorAll('[data-rn="Text"]')].find(
      (node) => node.textContent === "Ready",
    );
    expect(statusSpan?.getAttribute("data-lines")).toBe("1");
    expect(statusSpan?.getAttribute("data-classname")).toContain("shrink-0");
  });
});
