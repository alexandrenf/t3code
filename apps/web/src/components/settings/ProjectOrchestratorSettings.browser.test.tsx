import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  EnvironmentId,
  PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH,
  PROJECT_PINNED_CONTEXT_MAX,
  PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH,
  ProjectId,
  type ProjectPinnedContextEntry,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { checkProjectAccess, reportProjectFailure } from "../../hooks/useProjectGroupUpdate";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useServerConfigs } from "../../state/entities";
import { useEnvironment, useEnvironments } from "../../state/environments";
import { useEnvironmentQuery, type EnvironmentQueryView } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ProjectOrchestratorSettings } from "./ProjectOrchestratorSettings";

vi.mock("../../hooks/useProjectGroupUpdate", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/environments", { spy: true });
vi.mock("../../state/projects", () => ({
  projectEnvironment: {
    details: (request: {
      readonly environmentId: EnvironmentId;
      readonly input: { readonly projectId: ProjectId };
    }) => request,
    update: "projectEnvironment.update",
  },
}));
vi.mock("../../state/query", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/use-orchestration-command", { spy: true });

interface DetailsData {
  readonly instructions: string | null;
  readonly pinnedContext: ReadonlyArray<ProjectPinnedContextEntry>;
}

function makeMember(
  environmentId: EnvironmentId,
  id: string,
  label: string = environmentId,
): SidebarProjectGroupMember {
  return {
    environmentId,
    environmentLabel: label,
    id: ProjectId.make(id),
    title: id,
    workspaceRoot: `/projects/${id}`,
    physicalProjectKey: `${environmentId}:${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

function makeConfig(projectOrchestration: boolean): EnvironmentServerConfig {
  return {
    environment: {
      capabilities: { projectOrchestration },
    },
  } as unknown as EnvironmentServerConfig;
}

function mockEnvironments(
  entries: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly phase: "connected" | "offline";
    readonly projectOrchestration?: boolean;
  }>,
) {
  const byId = new Map(
    entries.map(({ environmentId, phase, projectOrchestration = true }) => [
      environmentId,
      {
        environmentId,
        label: environmentId,
        connection: { phase },
        serverConfig: makeConfig(projectOrchestration),
      },
    ]),
  );
  vi.mocked(useEnvironment).mockImplementation(
    (environmentId) =>
      (environmentId ? (byId.get(environmentId) ?? null) : null) as ReturnType<
        typeof useEnvironment
      >,
  );
}

function makeQuery(
  overrides: Partial<EnvironmentQueryView<DetailsData>> = {},
): EnvironmentQueryView<DetailsData> {
  return {
    data: { instructions: null, pinnedContext: [] },
    dataUpdatedAt: 1,
    error: null,
    failure: null,
    isPending: false,
    isSuccess: true,
    refresh: vi.fn(),
    ...overrides,
  };
}

describe("ProjectOrchestratorSettings", () => {
  const capableEnv = EnvironmentId.make("capable-env");
  const secondCapableEnv = EnvironmentId.make("second-env");
  const legacyEnv = EnvironmentId.make("legacy-env");

  function setupDefaults() {
    vi.mocked(checkProjectAccess).mockReturnValue(null);
    vi.mocked(reportProjectFailure).mockReset();
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useEnvironments).mockClear();
    mockEnvironments([
      { environmentId: capableEnv, phase: "connected", projectOrchestration: true },
      { environmentId: secondCapableEnv, phase: "connected", projectOrchestration: true },
      { environmentId: legacyEnv, phase: "connected", projectOrchestration: false },
    ]);
  }

  it("hides fake empty inputs on query failure and loading, and shows an error alert with Retry", async () => {
    setupDefaults();
    const refresh = vi.fn();
    const updateProject = vi.fn();
    vi.mocked(useOrchestrationCommand).mockReturnValue(updateProject as never);
    vi.mocked(useServerConfigs).mockReturnValue(new Map([[capableEnv, makeConfig(true)]]));
    vi.mocked(useEnvironmentQuery).mockReturnValue(
      makeQuery({
        data: null,
        dataUpdatedAt: 0,
        error: "Connection dropped",
        isSuccess: false,
        refresh,
      }),
    );

    const member = makeMember(capableEnv, "proj-1");
    await using screen = await render(<ProjectOrchestratorSettings members={[member]} />);

    const alert = screen.getByRole("alert");
    expect(useEnvironment).toHaveBeenCalledWith(capableEnv);
    expect(useEnvironments).not.toHaveBeenCalled();
    await expect.element(alert).toBeInTheDocument();
    await expect.element(alert.getByText("Connection dropped")).toBeInTheDocument();
    await expect.element(screen.getByLabelText("Project instructions")).not.toBeInTheDocument();
    await expect.element(screen.getByLabelText("Pinned context label")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(updateProject).not.toHaveBeenCalled();

    // Loading state renders a status placeholder instead of fake empty 0 / 32,000 inputs.
    vi.mocked(useEnvironmentQuery).mockReturnValue(
      makeQuery({
        data: null,
        dataUpdatedAt: 0,
        error: null,
        isPending: true,
        isSuccess: false,
        refresh,
      }),
    );
    await screen.rerender(<ProjectOrchestratorSettings members={[member]} />);
    await expect
      .element(screen.getByRole("status"))
      .toHaveTextContent("Loading project instructions and pinned context…");
    await expect.element(screen.getByLabelText("Project instructions")).not.toBeInTheDocument();
  });

  it("filters legacy members, preserves saved instructions until refresh settles, and refreshes on failure", async () => {
    setupDefaults();
    const refresh = vi.fn();
    const updateProject = vi
      .fn()
      .mockResolvedValueOnce(AsyncResult.success(undefined))
      .mockResolvedValueOnce(AsyncResult.success(undefined))
      .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Save failed"))));
    vi.mocked(useOrchestrationCommand).mockReturnValue(updateProject as never);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [capableEnv, makeConfig(true)],
        [legacyEnv, makeConfig(false)],
      ]),
    );
    vi.mocked(useEnvironmentQuery).mockReturnValue(
      makeQuery({ data: { instructions: null, pinnedContext: [] }, dataUpdatedAt: 1, refresh }),
    );

    const capableMember = makeMember(capableEnv, "proj-capable");
    const legacyMember = makeMember(legacyEnv, "proj-legacy");

    await using screen = await render(
      <ProjectOrchestratorSettings members={[capableMember, legacyMember]} />,
    );

    // Single capable checkout renders without extra multi-checkout wrapper chrome.
    await expect
      .element(
        screen.getByTestId(`project-orchestrator-checkout-${capableMember.physicalProjectKey}`),
      )
      .not.toBeInTheDocument();

    const textarea = screen.getByLabelText("Project instructions");
    await userEvent.type(textarea, "   ");
    const saveButton = screen.getByRole("button", { name: "Save instructions" });
    await expect.element(saveButton).toBeEnabled();

    await userEvent.click(saveButton);

    expect(updateProject).toHaveBeenCalledWith({
      environmentId: capableEnv,
      input: { projectId: capableMember.id, instructions: null },
    });
    await expect.element(textarea).toHaveValue("");
    await expect.element(saveButton).toBeDisabled();
    expect(refresh).toHaveBeenCalledTimes(1);

    // Non-empty save keeps the saved text visible while detailsQuery has not yet settled.
    await userEvent.type(textarea, "Follow strict Effect conventions");
    await userEvent.click(saveButton);
    await expect.element(textarea).toHaveValue("Follow strict Effect conventions");
    await expect.element(saveButton).toBeDisabled();
    expect(refresh).toHaveBeenCalledTimes(2);

    // Failed save still triggers refresh so stale UI converges with server state.
    await userEvent.type(textarea, "!");
    await userEvent.click(saveButton);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(reportProjectFailure).toHaveBeenCalledTimes(1);
  });

  it("renders independent checkout editors for a 2-checkout group with diverged pinnedContext", async () => {
    setupDefaults();
    const refreshA = vi.fn();
    const refreshB = vi.fn();
    const updateProject = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useOrchestrationCommand).mockReturnValue(updateProject as never);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [capableEnv, makeConfig(true)],
        [secondCapableEnv, makeConfig(true)],
      ]),
    );

    const memberA = makeMember(capableEnv, "proj-a", "MacBook");
    const memberB = makeMember(secondCapableEnv, "proj-b", "Linux Box");

    const pinnedA: ProjectPinnedContextEntry = {
      id: "pin-a",
      kind: "note",
      label: "Mac note",
      value: "Only on MacBook",
      addedAt: "2026-01-01T00:00:00.000Z",
    };
    const pinnedB: ProjectPinnedContextEntry = {
      id: "pin-b",
      kind: "file",
      label: "Linux file",
      value: "docs/linux.md",
      addedAt: "2026-01-01T00:00:00.000Z",
    };

    vi.mocked(useEnvironmentQuery).mockImplementation((atom) => {
      const request = atom as unknown as {
        readonly environmentId: EnvironmentId;
      } | null;
      if (!request) {
        return makeQuery({ data: null, dataUpdatedAt: 0, isSuccess: false });
      }
      if (request.environmentId === capableEnv) {
        return makeQuery({
          data: { instructions: "Mac instructions", pinnedContext: [pinnedA] },
          refresh: refreshA,
        });
      }
      return makeQuery({
        data: { instructions: "Linux instructions", pinnedContext: [pinnedB] },
        refresh: refreshB,
      });
    });

    await using screen = await render(<ProjectOrchestratorSettings members={[memberA, memberB]} />);

    const checkoutA = screen.getByTestId(
      `project-orchestrator-checkout-${memberA.physicalProjectKey}`,
    );
    const checkoutB = screen.getByTestId(
      `project-orchestrator-checkout-${memberB.physicalProjectKey}`,
    );

    await expect.element(checkoutA.getByText("MacBook")).toBeInTheDocument();
    await expect.element(checkoutA.getByText("Mac note")).toBeInTheDocument();
    await expect.element(checkoutB.getByText("Linux Box")).toBeInTheDocument();
    await expect.element(checkoutB.getByText("Linux file")).toBeInTheDocument();

    // Adding pinned context on checkout B writes ONLY to member B with member B's existing entries.
    await userEvent.type(checkoutB.getByLabelText("Pinned context label"), "Deploy note");
    await userEvent.type(checkoutB.getByLabelText("Pinned context value"), "Run smoke tests");
    await userEvent.click(checkoutB.getByRole("button", { name: "Add" }));

    expect(updateProject).toHaveBeenCalledTimes(1);
    expect(updateProject).toHaveBeenCalledWith({
      environmentId: secondCapableEnv,
      input: {
        projectId: memberB.id,
        pinnedContext: [
          pinnedB,
          expect.objectContaining({
            kind: "note",
            label: "Deploy note",
            value: "Run smoke tests",
          }),
        ],
      },
    });
    expect(refreshB).toHaveBeenCalledTimes(1);
    expect(refreshA).not.toHaveBeenCalled();
  });

  it("keeps online checkout 1 editable when checkout 0 is offline", async () => {
    setupDefaults();
    mockEnvironments([
      { environmentId: capableEnv, phase: "offline", projectOrchestration: true },
      { environmentId: secondCapableEnv, phase: "connected", projectOrchestration: true },
    ]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [capableEnv, makeConfig(true)],
        [secondCapableEnv, makeConfig(true)],
      ]),
    );
    const updateProject = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useOrchestrationCommand).mockReturnValue(updateProject as never);
    const refreshB = vi.fn();

    vi.mocked(useEnvironmentQuery).mockImplementation((atom) => {
      if (atom === null) {
        return makeQuery({ data: null, dataUpdatedAt: 0, isSuccess: false });
      }
      return makeQuery({
        data: { instructions: "Initial", pinnedContext: [] },
        refresh: refreshB,
      });
    });

    const offlineMember = makeMember(capableEnv, "proj-offline", "Offline Laptop");
    const onlineMember = makeMember(secondCapableEnv, "proj-online", "Online Server");

    await using screen = await render(
      <ProjectOrchestratorSettings members={[offlineMember, onlineMember]} />,
    );

    const offlineSection = screen.getByTestId(
      `project-orchestrator-checkout-${offlineMember.physicalProjectKey}`,
    );
    const onlineSection = screen.getByTestId(
      `project-orchestrator-checkout-${onlineMember.physicalProjectKey}`,
    );

    await expect.element(offlineSection.getByText("Offline")).toBeInTheDocument();
    await expect
      .element(offlineSection.getByLabelText("Project instructions"))
      .not.toBeInTheDocument();

    const onlineTextarea = onlineSection.getByLabelText("Project instructions");
    await expect.element(onlineTextarea).toBeEnabled();
    await userEvent.fill(onlineTextarea, "Initial updated");
    await userEvent.click(onlineSection.getByRole("button", { name: "Save instructions" }));

    expect(updateProject).toHaveBeenCalledExactlyOnceWith({
      environmentId: secondCapableEnv,
      input: { projectId: onlineMember.id, instructions: "Initial updated" },
    });
    expect(refreshB).toHaveBeenCalledTimes(1);
  });

  it("caps and blocks pinned context values exceeding PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH", async () => {
    setupDefaults();
    const updateProject = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useOrchestrationCommand).mockReturnValue(updateProject as never);
    vi.mocked(useServerConfigs).mockReturnValue(new Map([[capableEnv, makeConfig(true)]]));
    vi.mocked(useEnvironmentQuery).mockReturnValue(makeQuery());

    await using screen = await render(
      <ProjectOrchestratorSettings members={[makeMember(capableEnv, "proj-limit")]} />,
    );

    const labelInput = screen.getByLabelText("Pinned context label");
    const valueInput = screen.getByLabelText("Pinned context value");
    const addButton = screen.getByRole("button", { name: "Add" });

    expect(labelInput.element().getAttribute("maxlength")).toBe(
      String(PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH),
    );
    expect(valueInput.element().getAttribute("maxlength")).toBe(
      String(PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH),
    );

    await userEvent.type(labelInput, "Oversized note");

    // Simulate a programmatic/paste value that bypasses HTML maxLength (8,001 chars).
    const textareaEl = valueInput.element() as HTMLTextAreaElement;
    const nativeSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    nativeSetter?.call(textareaEl, "x".repeat(PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH + 1));
    textareaEl.dispatchEvent(new Event("input", { bubbles: true }));

    await expect.element(addButton).toBeDisabled();
    expect(updateProject).not.toHaveBeenCalled();

    // At the exact limit (8,000 chars), Add becomes enabled.
    nativeSetter?.call(textareaEl, "x".repeat(PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH));
    textareaEl.dispatchEvent(new Event("input", { bubbles: true }));
    await expect.element(addButton).toBeEnabled();
  });

  it("shows a limit notice at 32 pinned entries, auto-saves instructions on blur, and supports keyboard submit", async () => {
    setupDefaults();
    const refresh = vi.fn();
    const updateProject = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useOrchestrationCommand).mockReturnValue(updateProject as never);
    vi.mocked(useServerConfigs).mockReturnValue(new Map([[capableEnv, makeConfig(true)]]));

    const fullPinned: ProjectPinnedContextEntry[] = Array.from(
      { length: PROJECT_PINNED_CONTEXT_MAX },
      (_, index) => ({
        id: `pin-${index}`,
        kind: "note" as const,
        label: `Note ${index}`,
        value: `Body ${index}`,
        addedAt: "2026-01-01T00:00:00.000Z",
      }),
    );
    vi.mocked(useEnvironmentQuery).mockReturnValue(
      makeQuery({ data: { instructions: null, pinnedContext: fullPinned }, refresh }),
    );

    const member = makeMember(capableEnv, "proj-kb");
    await using screen = await render(
      <>
        <ProjectOrchestratorSettings members={[member]} />
        <button type="button">Outside focus target</button>
      </>,
    );

    // Search anchor id is wired from useSearchableSetting().
    expect(screen.container.querySelector("#project-orchestrator")).not.toBeNull();

    // At 32/32 pinned entries, a clear limit notice replaces the composer form.
    await expect.element(screen.getByTestId("pinned-context-limit-notice")).toBeInTheDocument();
    await expect.element(screen.getByLabelText("Pinned context label")).not.toBeInTheDocument();

    // Dirty instructions auto-save on blur (e.g. Escape closing modal).
    const textarea = screen.getByLabelText("Project instructions");
    await userEvent.type(textarea, "Auto-saved on blur");
    await userEvent.click(screen.getByRole("button", { name: "Outside focus target" }));
    expect(updateProject).toHaveBeenCalledExactlyOnceWith({
      environmentId: capableEnv,
      input: { projectId: member.id, instructions: "Auto-saved on blur" },
    });

    // Mod+Enter submits pinned Note textarea when below the limit.
    vi.mocked(useEnvironmentQuery).mockReturnValue(
      makeQuery({ data: { instructions: "Auto-saved on blur", pinnedContext: [] }, refresh }),
    );
    await screen.rerender(
      <>
        <ProjectOrchestratorSettings members={[member]} />
        <button type="button">Outside focus target</button>
      </>,
    );
    await userEvent.type(screen.getByLabelText("Pinned context label"), "Quick note");
    await userEvent.type(screen.getByLabelText("Pinned context value"), "Ship cleanly");
    await userEvent.keyboard("{Control>}{Enter}{/Control}");
    expect(updateProject).toHaveBeenCalledTimes(2);
    expect(updateProject).toHaveBeenLastCalledWith({
      environmentId: capableEnv,
      input: {
        projectId: member.id,
        pinnedContext: [
          expect.objectContaining({
            kind: "note",
            label: "Quick note",
            value: "Ship cleanly",
          }),
        ],
      },
    });
  });
});
