import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { ChildThreadUserInput } from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ProjectPinnedContextEntry,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ConfirmDialogRequest } from "../../components/ui/Dialog.types";
import { makeThreadShellFixture } from "../../test-fixtures";

type Children = { readonly children?: ReactNode };

const harness = vi.hoisted(() => ({
  openLinkedThread: vi.fn(),
  dispatch: vi.fn(),
  navigate: vi.fn(),
  dialogAlert: vi.fn(),
  dialogConfirm: vi.fn<(request: ConfirmDialogRequest) => void>(),
  dismissUserInput: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  updateMetadata: vi.fn(async (_args?: unknown) => ({
    _tag: "Success" as const,
    value: undefined,
  })),
  ensureOrchestrator: vi.fn(async (_args?: unknown) => ({
    _tag: "Success" as const,
    value: { threadId: ThreadId.make("orch-1") },
  })),
  updateProject: vi.fn(async (_args?: unknown) => ({ _tag: "Success" as const, value: undefined })),
  canOperate: true,
  keyboardHeight: 0,
  routeProject: null as EnvironmentProject | null,
  detailsQuery: {
    data: null as null | {
      readonly instructions?: string | null;
      readonly pinnedContext?: ReadonlyArray<ProjectPinnedContextEntry>;
    },
    error: null as string | null,
    isPending: false,
    refresh: vi.fn(),
  },
  lastPreventRemove: null as null | {
    readonly preventRemove: boolean;
    readonly callback: (event: {
      readonly data: { readonly action: { readonly type: string } };
    }) => void;
  },
  getLastPreventRemove() {
    return harness.lastPreventRemove;
  },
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
  View: ({
    children,
    className,
    accessibilityRole,
    accessibilityLabel,
  }: Children & {
    readonly className?: string;
    readonly accessibilityRole?: string;
    readonly accessibilityLabel?: string;
  }) => (
    <div
      data-rn="View"
      data-classname={className}
      role={accessibilityRole}
      aria-label={accessibilityLabel}
    >
      {children}
    </div>
  ),
  ScrollView: ({
    children,
    horizontal,
    keyboardShouldPersistTaps,
    keyboardDismissMode,
    contentContainerStyle,
    className,
  }: Children & {
    readonly horizontal?: boolean;
    readonly keyboardShouldPersistTaps?: string;
    readonly keyboardDismissMode?: string;
    readonly contentContainerStyle?: Record<string, unknown>;
    readonly className?: string;
  }) => (
    <div
      data-rn="ScrollView"
      data-horizontal={horizontal ? "true" : "false"}
      data-keyboard-persist-taps={keyboardShouldPersistTaps}
      data-keyboard-dismiss-mode={keyboardDismissMode}
      data-content-container-style={
        contentContainerStyle ? JSON.stringify(contentContainerStyle) : undefined
      }
      data-classname={className}
    >
      {children}
    </div>
  ),
  Pressable: ({
    children,
    onPress,
    accessibilityLabel,
    accessibilityRole,
    accessibilityState,
    hitSlop,
    disabled,
    className,
  }: Children & {
    readonly onPress?: () => void;
    readonly accessibilityLabel?: string;
    readonly accessibilityRole?: string;
    readonly accessibilityState?: {
      readonly disabled?: boolean;
      readonly busy?: boolean;
      readonly checked?: boolean;
    };
    readonly hitSlop?: number | Record<string, number>;
    readonly disabled?: boolean;
    readonly className?: string;
  }) => (
    <button
      type="button"
      data-rn="Pressable"
      data-classname={className}
      data-role={accessibilityRole}
      data-hitslop={hitSlop === undefined ? undefined : JSON.stringify(hitSlop)}
      aria-label={accessibilityLabel}
      aria-busy={accessibilityState?.busy ? "true" : undefined}
      aria-checked={accessibilityState?.checked}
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
vi.mock("react-native-keyboard-controller", () => ({
  useKeyboardState: (selector?: (state: { readonly height: number }) => number) =>
    selector ? selector({ height: harness.keyboardHeight }) : { height: harness.keyboardHeight },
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
  usePreventRemove: (
    preventRemove: boolean,
    callback: (event: { readonly data: { readonly action: { readonly type: string } } }) => void,
  ) => {
    harness.lastPreventRemove = { preventRemove, callback };
  },
}));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: ({ colorClassName }: { readonly colorClassName?: string }) => (
    <span data-rn="ActivityIndicator" data-color-classname={colorClassName} />
  ),
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({
    children,
    className,
    numberOfLines,
    accessibilityRole,
  }: Children & {
    readonly className?: string;
    readonly numberOfLines?: number;
    readonly accessibilityRole?: string;
  }) => (
    <span
      data-rn="Text"
      data-classname={className}
      data-lines={numberOfLines === undefined ? undefined : String(numberOfLines)}
      role={accessibilityRole}
    >
      {children}
    </span>
  ),
  AppTextInput: ({
    accessibilityLabel,
    value,
    onChangeText,
    editable,
  }: {
    readonly accessibilityLabel?: string;
    readonly value?: string;
    readonly onChangeText?: (text: string) => void;
    readonly editable?: boolean;
  }) => (
    <input
      data-rn="TextInput"
      aria-label={accessibilityLabel}
      value={value ?? ""}
      disabled={editable === false}
      onChange={(event) => onChangeText?.(event.currentTarget.value)}
    />
  ),
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({
    label,
    disabled,
    onPress,
  }: {
    readonly label: string;
    readonly disabled?: boolean;
    readonly onPress?: () => void;
  }) => (
    <button type="button" data-rn="Button" disabled={disabled} onClick={onPress}>
      {label}
    </button>
  ),
}));
vi.mock("../../components/ui/Dialog", () => ({
  alert: (...args: unknown[]) => harness.dialogAlert(...args),
  confirm: (request: ConfirmDialogRequest) => harness.dialogConfirm(request),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({
    label,
    description,
    accessory,
  }: {
    readonly label: string;
    readonly description?: string;
    readonly accessory?: ReactNode;
  }) => (
    <div data-rn="ListRowLayout">
      <span>{label}</span>
      {description ? <span>{description}</span> : null}
      {accessory}
    </div>
  ),
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({
    children,
    keyboardShouldPersistTaps,
    keyboardDismissMode,
    contentContainerStyle,
  }: Children & {
    readonly keyboardShouldPersistTaps?: string;
    readonly keyboardDismissMode?: string;
    readonly contentContainerStyle?: Record<string, unknown>;
  }) => (
    <div
      data-rn="ScreenScrollView"
      data-keyboard-persist-taps={keyboardShouldPersistTaps}
      data-keyboard-dismiss-mode={keyboardDismissMode}
      data-content-container-style={
        contentContainerStyle ? JSON.stringify(contentContainerStyle) : undefined
      }
    >
      {children}
    </div>
  ),
}));
vi.mock("../../components/ui/ScreenContent", () => ({
  ScreenContent: ({ children }: Children) => <div>{children}</div>,
}));
vi.mock("../../components/ui/SheetHeader", () => ({ SheetHeader: () => null }));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({
    children,
    guardBack,
  }: Children & { readonly title: string; readonly guardBack?: boolean }) => (
    <div data-rn="SettingsScreen" data-guard-back={guardBack ? "true" : "false"}>
      {children}
    </div>
  ),
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({
    children,
    title,
    footer,
  }: Children & { readonly title?: string; readonly footer?: string }) => (
    <section data-rn="SettingsSection" data-title={title} data-footer={footer}>
      {children}
    </section>
  ),
}));
vi.mock("../settings/settings-environment-filter", () => ({
  useSettingsEnvironmentFilter: () => ({
    selectedTargets: [],
    projectGroups: [],
    selectedProjectKey: null,
  }),
}));
vi.mock("../../lib/uuid", () => ({
  uuidv4: () => "uuid-1",
}));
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
  useProject: () => harness.routeProject,
  useServerConfigs: () => new Map(),
  useThreadShell: () => harness.orchestratorShell,
  useThreadShells: () => harness.threads,
}));
vi.mock("../../state/presentation", () => ({
  useEnvironmentPresentation: () => ({ isReady: true, presentation: null }),
}));
vi.mock("../../state/projects", () => ({
  projectEnvironment: {
    details: () => null,
    update: { _tag: "updateProject" },
    ensureOrchestrator: { _tag: "ensureOrchestrator" },
  },
}));
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => harness.detailsQuery,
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
  useEnvironmentScope: () => harness.canOperate,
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
  useAtomCommand: (command: { readonly _tag?: string }) => {
    switch (command._tag) {
      case "dismissUserInput":
        return harness.dismissUserInput;
      case "updateMetadata":
        return harness.updateMetadata;
      case "ensureOrchestrator":
        return harness.ensureOrchestrator;
      case "updateProject":
        return harness.updateProject;
      default:
        return async () => ({ _tag: "Success" as const, value: undefined });
    }
  },
}));
vi.mock("../../state/use-composer-drafts", () => ({
  clearComposerDraft: () => {},
  composerDraftsAtom: Atom.make({}),
  questionAttachmentDraftsAtom: () => Atom.make({}),
}));

import { SettingsProjectInstructionsRouteScreen } from "../settings/SettingsProjectInstructionsRouteScreen";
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
  it("persists keyboard taps on all horizontal rows, announces worker status/muted/branch, and opens workers via useOpenLinkedThread", async () => {
    harness.openLinkedThread.mockClear();
    harness.dispatch.mockClear();
    const workerBetaId = ThreadId.make("worker-2");
    harness.threads = [
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: workerId,
        title: "Worker Alpha",
        managedByThreadId: orchestratorId,
        hasPendingApprovals: true,
      }),
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: workerBetaId,
        title: "Worker Beta",
        branch: "feat/beta",
        managedByThreadId: orchestratorId,
        orchestratorMuted: true,
        latestRun: {
          runId: RunId.make("run-beta"),
          status: "running",
          requestedAt: "2026-06-02T00:00:00.000Z",
          startedAt: "2026-06-02T00:00:00.000Z",
          completedAt: null,
          assistantMessageId: null,
        },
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
    expect(horizontalScrollViews.length).toBe(3);
    for (const scrollView of horizontalScrollViews) {
      expect(scrollView.getAttribute("data-keyboard-persist-taps")).toBe("handled");
    }
    expect(horizontalScrollViews[0]?.getAttribute("data-content-container-style")).toContain(
      '"paddingVertical":6',
    );
    expect(horizontalScrollViews[1]?.textContent).toContain("1 approval");
    expect(horizontalScrollViews[2]?.getAttribute("data-content-container-style")).toContain(
      '"paddingVertical":6',
    );

    const workersPill = rendered.container.querySelector(
      'button[aria-label="Manage 2 project workers"]',
    ) as HTMLButtonElement | null;
    expect(workersPill?.getAttribute("data-classname")).toContain("border-border-subtle");
    expect(workersPill?.getAttribute("data-classname")).toContain("min-h-9");
    expect(workersPill?.getAttribute("data-hitslop")).toContain('"top":6');

    const workerButton = rendered.container.querySelector(
      'button[aria-label="Open worker Worker Alpha, Needs approval"]',
    ) as HTMLButtonElement | null;
    const workerBetaButton = rendered.container.querySelector(
      'button[aria-label="Open worker Worker Beta, Working, Muted, feat/beta"]',
    ) as HTMLButtonElement | null;
    expect(workerButton).not.toBeNull();
    expect(workerBetaButton).not.toBeNull();
    expect(workerButton?.getAttribute("data-classname")).toContain("min-h-9");
    expect(workerButton?.getAttribute("data-hitslop")).toContain('"top":6');

    await act(async () => workerButton!.click());

    expect(harness.openLinkedThread).toHaveBeenCalledWith({
      environmentId: String(environmentId),
      threadId: String(workerId),
    });
    expect(harness.dispatch).not.toHaveBeenCalled();
  });

  it("opens the orchestrator, confirms destructive Detach, and exposes busy accessibilityState in ManagedByOrchestratorBar", async () => {
    harness.openLinkedThread.mockClear();
    harness.dispatch.mockClear();
    harness.dialogConfirm.mockClear();
    harness.updateMetadata.mockReset();

    let resolveMutation: ((value: { _tag: "Success"; value: undefined }) => void) | null = null;
    harness.updateMetadata.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveMutation = resolve;
        }),
    );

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
    expect(orchestratorButton?.getAttribute("data-classname")).toContain("border-border-subtle");
    expect(orchestratorButton?.getAttribute("data-classname")).toContain("min-h-9");
    await act(async () => orchestratorButton!.click());

    expect(harness.openLinkedThread).toHaveBeenCalledWith({
      environmentId: String(environmentId),
      threadId: String(orchestratorId),
    });

    const detachButton = rendered.container.querySelector(
      'button[aria-label="Detach from Orchestrator"]',
    ) as HTMLButtonElement | null;
    const muteButton = rendered.container.querySelector(
      'button[aria-label="Mute orchestrator updates"]',
    ) as HTMLButtonElement | null;
    expect(detachButton).not.toBeNull();
    expect(muteButton).not.toBeNull();
    expect(
      detachButton!.querySelector('[data-rn="Text"]')?.getAttribute("data-classname"),
    ).toContain("text-danger-foreground");

    // Tapping Detach asks for destructive confirmation before mutating.
    await act(async () => detachButton!.click());
    expect(harness.dialogConfirm).toHaveBeenCalledTimes(1);
    expect(harness.dialogConfirm.mock.calls[0]?.[0].destructive).toBe(true);
    expect(harness.updateMetadata).not.toHaveBeenCalled();

    // Confirming starts mutation and marks buttons disabled + Detach busy.
    await act(async () => {
      harness.dialogConfirm.mock.calls[0]?.[0].onConfirm();
    });
    expect(harness.updateMetadata).toHaveBeenCalledTimes(1);
    expect(detachButton!.disabled).toBe(true);
    expect(muteButton!.disabled).toBe(true);
    expect(detachButton!.getAttribute("aria-busy")).toBe("true");
    expect(muteButton!.getAttribute("aria-busy")).toBeNull();
    expect(detachButton!.querySelector('[data-rn="ActivityIndicator"]')).not.toBeNull();

    await act(async () => {
      resolveMutation?.({ _tag: "Success", value: undefined });
    });
    expect(detachButton!.disabled).toBe(false);
    expect(detachButton!.getAttribute("aria-busy")).toBeNull();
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
      using rendered = renderElement(
        <ChildThreadApprovals
          threadRef={{ environmentId, threadId: orchestratorId }}
          maxHeight={{ value: 600 } as never}
          onInputFocusChange={onInputFocusChange}
        />,
      );

      const openWorkerButton = rendered.container.querySelector(
        'button[aria-label="Open worker Worker Alpha"]',
      );
      expect(openWorkerButton?.getAttribute("data-classname")).toContain("min-h-9");
      expect(openWorkerButton?.getAttribute("data-hitslop")).toContain('"top":6');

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
  it("announces worker status/muted/branch, keeps actions on a 44pt second row, tracks per-worker busy states, and confirms Detach", async () => {
    harness.canOperate = true;
    harness.dialogConfirm.mockClear();
    harness.updateMetadata.mockReset();

    const resolvers = new Map<string, () => void>();
    harness.updateMetadata.mockImplementation((args) => {
      const threadId = (args as { readonly input: { readonly threadId: string } }).input.threadId;
      return new Promise((resolve) => {
        resolvers.set(threadId, () => resolve({ _tag: "Success", value: undefined }));
      });
    });

    const siblingWorkerId = ThreadId.make("worker-2");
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
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: siblingWorkerId,
        title: "Sibling Worker",
        managedByThreadId: orchestratorId,
        orchestratorMuted: false,
      }),
    ];

    using rendered = renderElement(
      <ProjectWorkersSheet
        route={{ params: { environmentId, threadId: orchestratorId } } as never}
      />,
    );

    const inspectButton = rendered.container.querySelector(
      'button[aria-label="Inspect worker Very long worker title for narrow 375px screens, Ready, Muted, feat/very-long-branch-name-that-should-not-be-crushed"]',
    );
    const unmuteButton = rendered.container.querySelector(
      'button[aria-label="Unmute Very long worker title for narrow 375px screens"]',
    ) as HTMLButtonElement | null;
    const detachButton = rendered.container.querySelector(
      'button[aria-label="Detach Very long worker title for narrow 375px screens from Orchestrator"]',
    ) as HTMLButtonElement | null;
    const siblingMuteButton = rendered.container.querySelector(
      'button[aria-label="Mute Sibling Worker"]',
    ) as HTMLButtonElement | null;
    const siblingDetachButton = rendered.container.querySelector(
      'button[aria-label="Detach Sibling Worker from Orchestrator"]',
    ) as HTMLButtonElement | null;
    expect(inspectButton).not.toBeNull();
    expect(unmuteButton).not.toBeNull();
    expect(detachButton).not.toBeNull();
    expect(siblingMuteButton).not.toBeNull();
    expect(siblingDetachButton).not.toBeNull();
    expect(unmuteButton!.getAttribute("data-classname")).toContain("min-h-11");
    expect(detachButton!.getAttribute("data-classname")).toContain("min-h-11");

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

    // Muting worker 1 marks worker 1 busy while leaving sibling worker 2 independently operable.
    await act(async () => unmuteButton!.click());
    expect(unmuteButton!.disabled).toBe(true);
    expect(detachButton!.disabled).toBe(true);
    expect(unmuteButton!.getAttribute("aria-busy")).toBe("true");
    expect(unmuteButton!.querySelector('[data-rn="ActivityIndicator"]')).not.toBeNull();
    expect(siblingMuteButton!.disabled).toBe(false);
    expect(siblingDetachButton!.disabled).toBe(false);

    // Detaching sibling worker requires destructive confirmation first.
    await act(async () => siblingDetachButton!.click());
    expect(harness.dialogConfirm).toHaveBeenCalledTimes(1);
    expect(harness.dialogConfirm.mock.calls[0]?.[0].destructive).toBe(true);
    expect(harness.updateMetadata).toHaveBeenCalledTimes(1);

    await act(async () => {
      harness.dialogConfirm.mock.calls[0]?.[0].onConfirm();
    });
    expect(harness.updateMetadata).toHaveBeenCalledTimes(2);
    expect(siblingDetachButton!.disabled).toBe(true);
    expect(siblingDetachButton!.getAttribute("aria-busy")).toBe("true");

    await act(async () => {
      resolvers.get(String(workerId))?.();
      resolvers.get(String(siblingWorkerId))?.();
    });
    expect(unmuteButton!.disabled).toBe(false);
    expect(siblingDetachButton!.disabled).toBe(false);
  });
});

describe("SettingsProjectInstructionsRouteScreen", () => {
  const projectFixture: EnvironmentProject = {
    environmentId,
    id: projectId,
    title: "T3 Code",
    workspaceRoot: "/repo/t3code",
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-02T00:00:00.000Z",
    updatedAt: "2026-06-02T00:00:00.000Z",
  };

  it("handles keyboard clearance, radiogroup a11y, 44pt targets, and unsaved draft navigation guard", async () => {
    harness.canOperate = true;
    harness.keyboardHeight = 320;
    harness.routeProject = projectFixture;
    harness.dispatch.mockClear();
    harness.dialogConfirm.mockClear();
    harness.lastPreventRemove = null;
    harness.detailsQuery = {
      data: {
        instructions: "Existing instructions",
        pinnedContext: [
          {
            id: "ctx-1",
            kind: "file",
            label: "Architecture",
            value: "docs/architecture.md",
            addedAt: "2026-06-02T00:00:00.000Z",
          },
        ],
      },
      error: null,
      isPending: false,
      refresh: vi.fn(),
    };

    using rendered = renderElement(
      <SettingsProjectInstructionsRouteScreen
        route={
          {
            params: { environmentId: String(environmentId), projectId: String(projectId) },
          } as never
        }
      />,
    );

    const scrollView = rendered.container.querySelector('[data-rn="ScreenScrollView"]');
    expect(scrollView?.getAttribute("data-keyboard-persist-taps")).toBe("handled");
    expect(scrollView?.getAttribute("data-keyboard-dismiss-mode")).toBe("on-drag");
    expect(scrollView?.getAttribute("data-content-container-style")).toContain(
      '"paddingBottom":356',
    );

    const radioGroup = rendered.container.querySelector('[role="radiogroup"]');
    expect(radioGroup?.getAttribute("aria-label")).toBe("Pinned context type");
    const radioButtons = radioGroup?.querySelectorAll('button[data-role="radio"]') ?? [];
    expect(radioButtons.length).toBe(3);
    for (const radio of radioButtons) {
      expect(radio.getAttribute("data-classname")).toContain("min-h-11");
    }

    const removeButton = rendered.container.querySelector(
      'button[aria-label="Remove Architecture"]',
    );
    expect(removeButton?.getAttribute("data-classname")).toContain("min-h-11");

    const screen = rendered.container.querySelector('[data-rn="SettingsScreen"]');
    expect(screen?.getAttribute("data-guard-back")).toBe("false");
    expect(harness.getLastPreventRemove()?.preventRemove).toBe(false);

    // Editing the pinned context label enables guardBack and usePreventRemove discard prompt.
    const labelInput = rendered.container.querySelector(
      'input[aria-label="Pinned context label"]',
    ) as HTMLInputElement | null;
    expect(labelInput).not.toBeNull();
    await act(async () => {
      const valueSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      valueSetter?.call(labelInput, "Draft label");
      labelInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });

    expect(screen?.getAttribute("data-guard-back")).toBe("true");
    expect(harness.getLastPreventRemove()?.preventRemove).toBe(true);

    const popAction = { type: "GO_BACK" };
    await act(async () => {
      harness.getLastPreventRemove()?.callback({ data: { action: popAction } });
    });
    expect(harness.dialogConfirm).toHaveBeenCalledTimes(1);
    expect(harness.dialogConfirm.mock.calls[0]?.[0].destructive).toBe(true);
    expect(harness.dispatch).not.toHaveBeenCalled();

    await act(async () => {
      harness.dialogConfirm.mock.calls[0]?.[0].onConfirm();
    });
    expect(harness.dispatch).toHaveBeenCalledWith(popAction);
  });

  it("shows loading state on initial fetch, hides empty state on error, and displays read-only caption", () => {
    harness.keyboardHeight = 0;
    harness.routeProject = projectFixture;
    harness.canOperate = false;

    // Loading state: shows Loading… instead of "No pinned context entries yet."
    harness.detailsQuery = {
      data: null,
      error: null,
      isPending: true,
      refresh: vi.fn(),
    };
    {
      using rendered = renderElement(
        <SettingsProjectInstructionsRouteScreen
          route={
            {
              params: { environmentId: String(environmentId), projectId: String(projectId) },
            } as never
          }
        />,
      );
      expect(rendered.container.textContent).toContain("This environment connection is read-only.");
      expect(rendered.container.textContent).toContain("Loading…");
      expect(rendered.container.textContent).not.toContain("No pinned context entries yet.");
    }

    // Error state: hides empty state and surfaces the error alert.
    harness.detailsQuery = {
      data: null,
      error: "Failed to load details",
      isPending: false,
      refresh: vi.fn(),
    };
    {
      using rendered = renderElement(
        <SettingsProjectInstructionsRouteScreen
          route={
            {
              params: { environmentId: String(environmentId), projectId: String(projectId) },
            } as never
          }
        />,
      );
      expect(rendered.container.textContent).toContain("Failed to load details");
      expect(rendered.container.textContent).not.toContain("No pinned context entries yet.");
    }
  });
});
