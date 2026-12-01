import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

type Children = { readonly children?: ReactNode };

vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  useWindowDimensions: () => ({ width: 390, height: 844, scale: 3, fontScale: 1 }),
  View: ({ children }: Children) => <div>{children}</div>,
  Text: ({ children }: Children) => <span>{children}</span>,
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    accessibilityState,
  }: Children & {
    readonly onPress?: () => void;
    readonly disabled?: boolean;
    readonly accessibilityLabel?: string;
    readonly accessibilityState?: { readonly disabled?: boolean; readonly busy?: boolean };
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      aria-busy={accessibilityState?.busy ? "true" : undefined}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: () => {}, dispatch: () => {} }),
}));
vi.mock("../../components/ui/Dialog", () => ({ alert: () => {}, confirm: () => {} }));
vi.mock("../../components/ui/RowPressable", () => ({
  RowPressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    accessibilityState,
  }: Children & {
    readonly onPress?: () => void;
    readonly disabled?: boolean;
    readonly accessibilityLabel?: string;
    readonly accessibilityState?: { readonly disabled?: boolean; readonly busy?: boolean };
  }) => (
    <button
      type="button"
      aria-label={accessibilityLabel}
      aria-busy={accessibilityState?.busy ? "true" : undefined}
      disabled={disabled}
      onClick={onPress}
    >
      {children}
    </button>
  ),
}));
vi.mock("./CustomSnoozeSheet", () => ({ CustomSnoozeSheet: () => null }));
vi.mock("../../state/atom-registry", () => ({ appAtomRegistry: { get: () => {}, set: () => {} } }));
vi.mock("../../state/thread-order", () => ({ threadArrangementOpenAtom: {} }));
vi.mock("../../state/threads", () => ({ threadEnvironment: {} }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => async () => ({}) }));
vi.mock("./use-visible-second-clock", () => ({ useVisibleSecondClock: () => 0 }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppActivityIndicator", () => ({
  AppActivityIndicator: () => <span data-rn="ActivityIndicator" />,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: Children) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Menu", () => ({ Menu: ({ children }: Children) => <>{children}</> }));
vi.mock("../../components/EnvironmentMachineSymbol", () => ({
  EnvironmentMachineSymbol: () => null,
}));
vi.mock("../../components/ProjectFavicon", () => ({ ProjectFavicon: () => null }));
vi.mock("../../components/ProviderIcon", () => ({
  ProviderIcon: () => null,
  ProviderInstanceIcon: () => null,
  providerInstanceNameLabel: () => "",
}));
vi.mock("../../lib/clock", () => ({ useNowAfter: () => false }));
vi.mock("../../lib/copyTextWithHaptic", () => ({ copyTextWithHaptic: async () => true }));
vi.mock("../../lib/copyThreadReference", () => ({ copyThreadReference: async () => true }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => "light" }));
vi.mock("../../state/session", () => ({
  useEnvironmentScope: () => true,
  useEnvironmentScopeDenied: () => false,
}));
vi.mock("../../state/queries", () => ({ useBranches: () => [] }));
vi.mock("./use-new-task-project-defaults", () => ({
  useNewTaskProjectDefaults: () => ({}),
}));
vi.mock("../../state/use-thread-pr", () => ({ useThreadPr: () => null }));
vi.mock("../home/swipe-row-activation", () => ({ useSwipeRowDormant: () => false }));
vi.mock("../home/thread-swipe-actions", () => ({
  ThreadSwipeable: ({ children }: Children) => <>{children}</>,
}));
vi.mock("./turnThreadIntoProject", () => ({
  canTurnThreadIntoProject: () => false,
  turnThreadIntoProject: async () => {},
}));
vi.mock("./useCanShareWithGuest", () => ({ useCanShareWithGuest: () => false }));
vi.mock("./queued-message-icon", () => ({ QueuedMessageIcon: () => null }));
vi.mock("./thread-search-match", () => ({ ThreadSearchMatchExcerpt: () => null }));
vi.mock("../settings/appearance/useScaledTextRole", () => ({ useScaledTextRole: () => ({}) }));
vi.mock("../pull-requests/pullRequestGlyphs", () => ({ PullRequestGlyph: () => null }));

import { ThreadListV2OrchestratorInitRow } from "./thread-list-v2-items";

const environmentId = EnvironmentId.make("env-1");

const makeProject = (id: string, title: string): EnvironmentProject => ({
  environmentId,
  id: ProjectId.make(id),
  title,
  workspaceRoot: `/repo/${id}`,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-06-02T00:00:00.000Z",
  updatedAt: "2026-06-02T00:00:00.000Z",
});

describe("ThreadListV2OrchestratorInitRow", () => {
  it("isolates busy state by project key across LegendList cell recycling", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const projectA = makeProject("proj-a", "Project Alpha");
    const projectB = makeProject("proj-b", "Project Beta");
    const resolvers = new Map<string, () => void>();
    const onEnsureOrchestrator = vi.fn(
      (project: EnvironmentProject) =>
        new Promise<void>((resolve) => {
          resolvers.set(String(project.id), resolve);
        }),
    );

    const container = document.createElement("div");
    const root = createRoot(container);
    try {
      act(() =>
        root.render(
          <ThreadListV2OrchestratorInitRow
            project={projectA}
            onEnsureOrchestrator={onEnsureOrchestrator}
          />,
        ),
      );

      const buttonA = () =>
        container.querySelector(
          'button[aria-label="Initialize Project Orchestrator for Project Alpha"]',
        ) as HTMLButtonElement | null;
      const buttonB = () =>
        container.querySelector(
          'button[aria-label="Initialize Project Orchestrator for Project Beta"]',
        ) as HTMLButtonElement | null;

      expect(buttonA()?.disabled).toBe(false);
      expect(buttonA()?.getAttribute("aria-busy")).toBeNull();

      // Start initializing Project Alpha.
      await act(async () => buttonA()!.click());
      expect(onEnsureOrchestrator).toHaveBeenCalledWith(projectA);
      expect(buttonA()?.disabled).toBe(true);
      expect(buttonA()?.getAttribute("aria-busy")).toBe("true");
      expect(container.querySelector('[data-rn="ActivityIndicator"]')).not.toBeNull();

      // Recycle the same mounted cell for Project Beta while Alpha is still pending.
      act(() =>
        root.render(
          <ThreadListV2OrchestratorInitRow
            project={projectB}
            onEnsureOrchestrator={onEnsureOrchestrator}
          />,
        ),
      );

      expect(buttonB()?.disabled).toBe(false);
      expect(buttonB()?.getAttribute("aria-busy")).toBeNull();
      expect(container.querySelector('[data-rn="ActivityIndicator"]')).toBeNull();

      // Start initializing Project Beta too.
      await act(async () => buttonB()!.click());
      expect(onEnsureOrchestrator).toHaveBeenCalledWith(projectB);
      expect(buttonB()?.disabled).toBe(true);
      expect(buttonB()?.getAttribute("aria-busy")).toBe("true");

      // Settling Alpha's earlier promise must NOT clear Beta's busy state.
      await act(async () => {
        resolvers.get("proj-a")?.();
      });
      expect(buttonB()?.disabled).toBe(true);
      expect(buttonB()?.getAttribute("aria-busy")).toBe("true");

      // Settling Beta's promise clears Beta's busy state.
      await act(async () => {
        resolvers.get("proj-b")?.();
      });
      expect(buttonB()?.disabled).toBe(false);
      expect(buttonB()?.getAttribute("aria-busy")).toBeNull();
    } finally {
      act(() => root.unmount());
    }
  });
});
