import { RegistryContext } from "@effect/atom-react";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type {
  ChildThreadApproval,
  ChildThreadUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ProjectPinnedContextEntry,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import type { ConfirmDialogRequest } from "../../components/ui/Dialog.types";
import type { ComposerAttachmentUploadState } from "../../lib/composerAttachmentUploadQueue";
import { makeThreadShellFixture } from "../../test-fixtures";

type Children = { readonly children?: ReactNode };

const harness = vi.hoisted(() => ({
  openLinkedThread: vi.fn(),
  selectDetail: vi.fn(),
  dispatch: vi.fn(),
  navigate: vi.fn(),
  dialogAlert: vi.fn(),
  dialogConfirm: vi.fn<(request: ConfirmDialogRequest) => void>(),
  dismissUserInput: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
  updateMetadata: vi.fn(
    async (_args?: unknown, _call?: { readonly signal?: AbortSignal }): Promise<unknown> => ({
      _tag: "Success" as const,
      value: undefined,
    }),
  ),
  ensureOrchestrator: vi.fn(
    async (_args?: unknown, _call?: { readonly signal?: AbortSignal }): Promise<unknown> => ({
      _tag: "Success" as const,
      value: { threadId: ThreadId.make("orch-1") },
    }),
  ),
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
  quietShellByThreadId: new Map<string, EnvironmentThreadShell>(),
  childApprovals: [] as ChildThreadApproval[],
  childUserInputs: [] as ChildThreadUserInput[],
  pendingUserInputRenderCount: 0,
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
  useSelectWorkspaceDetail: () => harness.selectDetail,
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
    harness.pendingUserInputRenderCount += 1;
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
  composerAttachmentUploadsAtom: Atom.make<Readonly<Record<string, ComposerAttachmentUploadState>>>(
    {},
  ),
  composerAttachmentsStillUploading: () => false,
}));
vi.mock("../../state/entities", () => ({
  useEnvironmentServerConfig: () => null,
  useOrchestratorWorkers: (ref: ScopedThreadRef | null | undefined) =>
    ref == null
      ? []
      : harness.threads.filter(
          (thread) =>
            thread.environmentId === ref.environmentId &&
            thread.managedByThreadId === ref.threadId &&
            thread.deletedAt === null &&
            thread.archivedAt === null,
        ),
  useProject: () => harness.routeProject,
  useQuietThreadShell: (ref: ScopedThreadRef | null) =>
    (ref ? harness.quietShellByThreadId.get(String(ref.threadId)) : null) ??
    harness.orchestratorShell,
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
  questionAttachmentDraftPrefix: (...parts: string[]) => `${parts.join(":")}:`,
  questionAttachmentPreparationAtom: Atom.make<Record<string, number>>({}),
}));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => harness.canOperate,
}));
vi.mock("../../state/threads", () => ({
  childThreadApprovalsAtom: () => Atom.make(harness.childApprovals),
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
vi.mock("../../state/use-composer-drafts", () => {
  const questionDrafts = Atom.make<
    Readonly<Record<string, { readonly attachments: ReadonlyArray<{ readonly id: string }> }>>
  >({});
  return {
    clearComposerDraft: () => {},
    composerDraftsAtom: Atom.make({}),
    questionAttachmentDraftsAtom: () => questionDrafts,
  };
});

import {
  buildOrchestratorInitPrompt,
  ORCHESTRATOR_PLAYBOOKS,
} from "@t3tools/client-runtime/project-orchestrator";
import { composerAttachmentUploadsAtom } from "../../state/composer-attachment-uploads";
import { questionAttachmentPreparationAtom } from "../../state/question-attachments";
import { questionAttachmentDraftsAtom } from "../../state/use-composer-drafts";
import { SettingsProjectInstructionsRouteScreen } from "../settings/SettingsProjectInstructionsRouteScreen";
import { ChildThreadApprovals } from "./ChildThreadApprovals";
import { OrchestratorEmptyState } from "./OrchestratorEmptyState";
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

  it("keeps Fresh Session RPC alive on unmount without signal, skips selectDetail, and still surfaces real failures via Dialog.alert", async () => {
    harness.selectDetail.mockClear();
    harness.dialogAlert.mockClear();
    harness.dialogConfirm.mockClear();
    harness.ensureOrchestrator.mockReset();

    let capturedCall: { readonly signal?: AbortSignal } | undefined;
    let resolveFreshSession: ((value: unknown) => void) | null = null;
    harness.ensureOrchestrator.mockImplementation((_args, call) => {
      capturedCall = call;
      return new Promise((resolve) => {
        resolveFreshSession = resolve;
      });
    });

    harness.threads = [];
    const rendered = renderElement(
      <OrchestratorWorkerStrip
        environmentId={environmentId}
        projectId={projectId}
        orchestratorThreadId={orchestratorId}
        canOperateThread
      />,
    );

    const freshSessionButton = rendered.container.querySelector(
      'button[aria-label="Start fresh orchestrator session"]',
    ) as HTMLButtonElement | null;
    expect(freshSessionButton).not.toBeNull();

    await act(async () => freshSessionButton!.click());
    expect(harness.dialogConfirm).toHaveBeenCalledTimes(1);

    await act(async () => {
      harness.dialogConfirm.mock.calls[0]?.[0].onConfirm();
    });
    expect(harness.ensureOrchestrator).toHaveBeenCalledTimes(1);
    expect(capturedCall?.signal).toBeUndefined();

    // Unmount while Fresh Session RPC is still in-flight.
    rendered[Symbol.dispose]();

    // Settling with success after unmount must not navigate or alert.
    await act(async () => {
      resolveFreshSession?.({
        _tag: "Success",
        value: { threadId: ThreadId.make("orch-fresh") },
      });
    });
    expect(harness.selectDetail).not.toHaveBeenCalled();
    expect(harness.dialogAlert).not.toHaveBeenCalled();

    // Real server failures after unmount must still surface via root-hosted Dialog.alert.
    harness.dialogConfirm.mockClear();
    let resolveFailedFreshSession: ((value: unknown) => void) | null = null;
    harness.ensureOrchestrator.mockImplementation((_args, call) => {
      capturedCall = call;
      return new Promise((resolve) => {
        resolveFailedFreshSession = resolve;
      });
    });

    const failingRender = renderElement(
      <OrchestratorWorkerStrip
        environmentId={environmentId}
        projectId={projectId}
        orchestratorThreadId={orchestratorId}
        canOperateThread
      />,
    );
    const failingButton = failingRender.container.querySelector(
      'button[aria-label="Start fresh orchestrator session"]',
    ) as HTMLButtonElement | null;
    await act(async () => failingButton!.click());
    await act(async () => {
      harness.dialogConfirm.mock.calls[0]?.[0].onConfirm();
    });
    expect(capturedCall?.signal).toBeUndefined();

    failingRender[Symbol.dispose]();
    await act(async () => {
      resolveFailedFreshSession?.({
        _tag: "Failure",
        cause: Cause.fail(new Error("fresh session rejected")),
      });
    });
    expect(harness.selectDetail).not.toHaveBeenCalled();
    expect(harness.dialogAlert).toHaveBeenCalledWith(
      "Could not start fresh session",
      "fresh session rejected",
    );
  });

  it("keeps Mute and Detach RPCs alive on unmount without signal and still surfaces real failures via Dialog.alert", async () => {
    harness.dialogAlert.mockClear();
    harness.dialogConfirm.mockClear();
    harness.updateMetadata.mockReset();

    let capturedMuteCall: { readonly signal?: AbortSignal } | undefined;
    let resolveMute: ((value: unknown) => void) | null = null;
    harness.updateMetadata.mockImplementation((_args, call) => {
      capturedMuteCall = call;
      return new Promise((resolve) => {
        resolveMute = resolve;
      });
    });

    const rendered = renderElement(
      <ManagedByOrchestratorBar
        environmentId={environmentId}
        threadId={workerId}
        orchestratorThreadId={orchestratorId}
        muted={false}
        canOperateThread
      />,
    );

    const muteButton = rendered.container.querySelector(
      'button[aria-label="Mute orchestrator updates"]',
    ) as HTMLButtonElement | null;
    expect(muteButton).not.toBeNull();

    await act(async () => muteButton!.click());
    expect(harness.updateMetadata).toHaveBeenCalledTimes(1);
    expect(capturedMuteCall?.signal).toBeUndefined();

    rendered[Symbol.dispose]();

    await act(async () => {
      resolveMute?.({ _tag: "Failure", cause: Cause.fail(new Error("boom")) });
    });
    expect(harness.dialogAlert).toHaveBeenCalledWith("Could not mute orchestrator updates", "boom");

    // Dismissing ProjectWorkersSheet after confirming Detach must also leave the RPC uncancelled and surface failures.
    harness.dialogAlert.mockClear();
    harness.dialogConfirm.mockClear();
    harness.updateMetadata.mockReset();

    let capturedDetachCall: { readonly signal?: AbortSignal } | undefined;
    let resolveDetach: ((value: unknown) => void) | null = null;
    harness.updateMetadata.mockImplementation((_args, call) => {
      capturedDetachCall = call;
      return new Promise((resolve) => {
        resolveDetach = resolve;
      });
    });

    harness.canOperate = true;
    harness.threads = [
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: workerId,
        title: "Worker Alpha",
        managedByThreadId: orchestratorId,
      }),
    ];

    const sheetRendered = renderElement(
      <ProjectWorkersSheet
        route={{ params: { environmentId, threadId: orchestratorId } } as never}
      />,
    );
    const detachButton = sheetRendered.container.querySelector(
      'button[aria-label="Detach Worker Alpha from Orchestrator"]',
    ) as HTMLButtonElement | null;
    expect(detachButton).not.toBeNull();

    await act(async () => detachButton!.click());
    expect(harness.dialogConfirm).toHaveBeenCalledTimes(1);
    await act(async () => {
      harness.dialogConfirm.mock.calls[0]?.[0].onConfirm();
    });
    expect(harness.updateMetadata).toHaveBeenCalledTimes(1);
    expect(capturedDetachCall?.signal).toBeUndefined();

    sheetRendered[Symbol.dispose]();

    await act(async () => {
      resolveDetach?.({ _tag: "Failure", cause: Cause.fail(new Error("detach failed")) });
    });
    expect(harness.dialogAlert).toHaveBeenCalledWith(
      "Could not detach from Orchestrator",
      "detach failed",
    );
  });
});

describe("ChildThreadApprovals", () => {
  it("forwards onInputFocusChange and blocks dismiss when entry.userInput.dismissible is false", async () => {
    harness.dismissUserInput.mockClear();
    harness.lastPendingUserInputProps = null;
    harness.childApprovals = [];
    harness.quietShellByThreadId.clear();
    harness.quietShellByThreadId.set(
      String(workerId),
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: workerId,
        title: "Worker Alpha",
        managedByThreadId: orchestratorId,
      }),
    );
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
      expect(openWorkerButton?.textContent).toContain("Open worker");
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

  it("classifies child thread buttons as Open worker, Open side chat, and Open subagent", () => {
    const sideChatId = ThreadId.make("side-1");
    const subagentId = ThreadId.make("sub-1");
    harness.quietShellByThreadId.clear();
    harness.quietShellByThreadId.set(
      String(workerId),
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: workerId,
        title: "Worker One",
        managedByThreadId: orchestratorId,
      }),
    );
    harness.quietShellByThreadId.set(
      String(sideChatId),
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: sideChatId,
        title: "Side Chat One",
        lineage: {
          parentThreadId: orchestratorId,
          rootThreadId: orchestratorId,
          relationshipToParent: null,
          sideChat: true,
        },
      }),
    );
    harness.quietShellByThreadId.set(
      String(subagentId),
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: subagentId,
        title: "Subagent One",
        lineage: {
          parentThreadId: orchestratorId,
          rootThreadId: orchestratorId,
          relationshipToParent: "subagent",
        },
      }),
    );
    harness.childApprovals = [
      {
        thread: { environmentId, threadId: workerId },
        title: "Worker One",
        approval: { requestId: RuntimeRequestId.make("app-1") } as never,
      },
      {
        thread: { environmentId, threadId: sideChatId },
        title: "Side Chat One",
        approval: { requestId: RuntimeRequestId.make("app-2") } as never,
      },
      {
        thread: { environmentId, threadId: subagentId },
        title: "Subagent One",
        approval: { requestId: RuntimeRequestId.make("app-3") } as never,
      },
    ];
    harness.childUserInputs = [];

    using rendered = renderElement(
      <ChildThreadApprovals
        threadRef={{ environmentId, threadId: orchestratorId }}
        maxHeight={{ value: 600 } as never}
      />,
    );

    const workerBtn = rendered.container.querySelector(
      'button[aria-label="Open worker Worker One"]',
    );
    const sideChatBtn = rendered.container.querySelector(
      'button[aria-label="Open side chat Side Chat One"]',
    );
    const subagentBtn = rendered.container.querySelector(
      'button[aria-label="Open subagent Subagent One"]',
    );
    expect(workerBtn?.textContent).toContain("Open worker");
    expect(sideChatBtn?.textContent).toContain("Open side chat");
    expect(subagentBtn?.textContent).toContain("Open subagent");
  });

  it("does not re-render ChildUserInput on unrelated attachment uploads or preparation ticks", () => {
    const registry = AtomRegistry.make();
    const draftKey = `${environmentId}:${workerId}:req-upload:q1`;
    const draftsAtom = questionAttachmentDraftsAtom(
      `${environmentId}:${workerId}:`,
    ) as unknown as Atom.Writable<
      Readonly<Record<string, { readonly attachments: ReadonlyArray<{ readonly id: string }> }>>,
      Readonly<Record<string, { readonly attachments: ReadonlyArray<{ readonly id: string }> }>>
    >;
    registry.set(draftsAtom, {
      [draftKey]: { attachments: [{ id: "att-own" }] },
    });
    registry.set(composerAttachmentUploadsAtom, {});
    registry.set(questionAttachmentPreparationAtom, {});

    harness.childApprovals = [];
    harness.childUserInputs = [
      {
        thread: { environmentId, threadId: workerId },
        title: "Worker Alpha",
        userInput: {
          requestId: RuntimeRequestId.make("req-upload"),
          responseCapability: "resumable",
          dismissible: true,
          questions: [{ id: "q1", header: "Q1", question: "Q1", options: [] }],
        } as never,
      },
    ];
    harness.pendingUserInputRenderCount = 0;

    using _rendered = renderElement(
      <RegistryContext.Provider value={registry}>
        <ChildThreadApprovals
          threadRef={{ environmentId, threadId: orchestratorId }}
          maxHeight={{ value: 600 } as never}
        />
      </RegistryContext.Provider>,
    );

    expect(harness.pendingUserInputRenderCount).toBe(1);

    // Unrelated upload and unrelated preparation key must not re-render ChildUserInput.
    act(() => {
      registry.set(composerAttachmentUploadsAtom, {
        [`${environmentId}:att-unrelated`]: { status: "uploading", progress: 0.4 },
      });
      registry.set(questionAttachmentPreparationAtom, {
        [`${environmentId}:other-thread:req-other:q1`]: 1,
      });
    });
    expect(harness.pendingUserInputRenderCount).toBe(1);

    // Updating this child question's own attachment upload DOES re-render ChildUserInput.
    act(() => {
      registry.set(composerAttachmentUploadsAtom, {
        [`${environmentId}:att-unrelated`]: { status: "uploading", progress: 0.4 },
        [`${environmentId}:att-own`]: { status: "uploading", progress: 0.5 },
      });
    });
    expect(harness.pendingUserInputRenderCount).toBe(2);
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

describe("OrchestratorEmptyState", () => {
  it("renders Initialize orchestrator on an empty board and fires onSendPrompt with the init prompt", async () => {
    harness.threads = [];
    harness.keyboardHeight = 0;
    const onSendPrompt = vi.fn();
    const onPrefillPrompt = vi.fn();

    using rendered = renderElement(
      <OrchestratorEmptyState
        orchestratorRef={{ environmentId, threadId: orchestratorId }}
        projectId={projectId}
        projectTitle="T3 Code"
        canOperate
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
      />,
    );

    expect(rendered.container.textContent).toContain("T3 Code Orchestrator");
    expect(rendered.container.textContent).toContain(
      "Coordinates parallel worktree workers, tracks PRs and CI, and keeps project context synced.",
    );

    const scrollView = rendered.container.querySelector('[data-rn="ScrollView"]');
    expect(scrollView?.getAttribute("data-keyboard-persist-taps")).toBe("handled");

    const initButton = rendered.container.querySelector(
      'button[aria-label="Initialize orchestrator"]',
    ) as HTMLButtonElement | null;
    expect(initButton).not.toBeNull();
    expect(initButton?.textContent).toContain("Initialize orchestrator");
    expect(initButton?.getAttribute("data-classname")).toContain("min-h-11");
    expect(initButton?.disabled).toBe(false);

    await act(async () => initButton!.click());

    expect(onSendPrompt).toHaveBeenCalledTimes(1);
    expect(onSendPrompt).toHaveBeenCalledWith(
      buildOrchestratorInitPrompt({ projectTitle: "T3 Code", activeWorkerCount: 0 }),
    );
    expect(onPrefillPrompt).not.toHaveBeenCalled();
  });

  it("renders Brief on 2 active workers when managed workers exist and sends the active-board prompt", async () => {
    harness.threads = [
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: workerId,
        title: "Worker One",
        managedByThreadId: orchestratorId,
      }),
      makeThreadShellFixture({
        environmentId,
        projectId,
        id: ThreadId.make("worker-2"),
        title: "Worker Two",
        managedByThreadId: orchestratorId,
      }),
    ];
    const onSendPrompt = vi.fn();
    const onPrefillPrompt = vi.fn();

    using rendered = renderElement(
      <OrchestratorEmptyState
        orchestratorRef={{ environmentId, threadId: orchestratorId }}
        projectId={projectId}
        projectTitle={null}
        canOperate
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
      />,
    );

    expect(rendered.container.textContent).toContain("Project Orchestrator");

    const briefButton = rendered.container.querySelector(
      'button[aria-label="Brief on 2 active workers"]',
    ) as HTMLButtonElement | null;
    expect(briefButton).not.toBeNull();
    expect(briefButton?.textContent).toContain("Brief on 2 active workers");

    await act(async () => briefButton!.click());

    expect(onSendPrompt).toHaveBeenCalledTimes(1);
    expect(onSendPrompt).toHaveBeenCalledWith(
      buildOrchestratorInitPrompt({ projectTitle: null, activeWorkerCount: 2 }),
    );
  });

  it("prefills Plan & delegate a feature and sends Triage open PRs & CI, Board briefing & unblock, and Draft project instructions", async () => {
    harness.threads = [];
    const onSendPrompt = vi.fn();
    const onPrefillPrompt = vi.fn();

    using rendered = renderElement(
      <OrchestratorEmptyState
        orchestratorRef={{ environmentId, threadId: orchestratorId }}
        projectId={projectId}
        projectTitle="T3 Code"
        canOperate
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
      />,
    );

    const planButton = rendered.container.querySelector(
      'button[aria-label="Plan & delegate a feature"]',
    ) as HTMLButtonElement | null;
    const triageButton = rendered.container.querySelector(
      'button[aria-label="Triage open PRs & CI"]',
    ) as HTMLButtonElement | null;
    const auditButton = rendered.container.querySelector(
      'button[aria-label="Board briefing & unblock"]',
    ) as HTMLButtonElement | null;
    const draftButton = rendered.container.querySelector(
      'button[aria-label="Draft project instructions"]',
    ) as HTMLButtonElement | null;

    expect(planButton).not.toBeNull();
    expect(triageButton).not.toBeNull();
    expect(auditButton).not.toBeNull();
    expect(draftButton).not.toBeNull();

    for (const button of [planButton!, triageButton!, auditButton!, draftButton!]) {
      expect(button.getAttribute("data-classname")).toContain("min-h-11");
      expect(button.getAttribute("data-classname")).toContain("border-border-subtle");
      expect(button.getAttribute("data-classname")).toContain("bg-subtle");
    }

    await act(async () => planButton!.click());
    expect(onPrefillPrompt).toHaveBeenCalledTimes(1);
    expect(onPrefillPrompt).toHaveBeenCalledWith(
      ORCHESTRATOR_PLAYBOOKS.find((playbook) => playbook.id === "plan-and-delegate")?.prompt,
    );
    expect(onSendPrompt).not.toHaveBeenCalled();

    await act(async () => triageButton!.click());
    expect(onSendPrompt).toHaveBeenCalledTimes(1);
    expect(onSendPrompt).toHaveBeenCalledWith(
      ORCHESTRATOR_PLAYBOOKS.find((playbook) => playbook.id === "triage-prs-ci")?.prompt,
    );

    await act(async () => auditButton!.click());
    expect(onSendPrompt).toHaveBeenCalledTimes(2);
    expect(onSendPrompt).toHaveBeenLastCalledWith(
      ORCHESTRATOR_PLAYBOOKS.find((playbook) => playbook.id === "audit-board")?.prompt,
    );

    await act(async () => draftButton!.click());
    expect(onSendPrompt).toHaveBeenCalledTimes(3);
    expect(onSendPrompt).toHaveBeenLastCalledWith(
      ORCHESTRATOR_PLAYBOOKS.find((playbook) => playbook.id === "draft-instructions")?.prompt,
    );
  });

  it("disables all buttons and blocks callbacks when canOperate is false or isSending is true", async () => {
    harness.threads = [];
    const onSendPrompt = vi.fn();
    const onPrefillPrompt = vi.fn();

    {
      using rendered = renderElement(
        <OrchestratorEmptyState
          orchestratorRef={{ environmentId, threadId: orchestratorId }}
          projectId={projectId}
          projectTitle="T3 Code"
          canOperate={false}
          onSendPrompt={onSendPrompt}
          onPrefillPrompt={onPrefillPrompt}
        />,
      );

      const buttons = [
        ...rendered.container.querySelectorAll('button[data-rn="Pressable"]'),
      ] as HTMLButtonElement[];
      expect(buttons.length).toBe(5);
      for (const button of buttons) {
        expect(button.disabled).toBe(true);
        await act(async () => button.click());
      }
      expect(onSendPrompt).not.toHaveBeenCalled();
      expect(onPrefillPrompt).not.toHaveBeenCalled();
    }

    {
      using rendered = renderElement(
        <OrchestratorEmptyState
          orchestratorRef={{ environmentId, threadId: orchestratorId }}
          projectId={projectId}
          projectTitle="T3 Code"
          canOperate
          isSending
          onSendPrompt={onSendPrompt}
          onPrefillPrompt={onPrefillPrompt}
        />,
      );

      const initButton = rendered.container.querySelector(
        'button[aria-label="Initialize orchestrator"]',
      ) as HTMLButtonElement | null;
      expect(initButton?.disabled).toBe(true);
      expect(initButton?.getAttribute("aria-busy")).toBe("true");
      expect(initButton?.querySelector('[data-rn="ActivityIndicator"]')).not.toBeNull();
    }
  });
});
