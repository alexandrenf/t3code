import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, type LocalApi, ProjectId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { readLocalApi } from "../../localApi";
import { useRightPanelStore } from "../../rightPanelStore";
import { useOrchestratorWorkers, useQuietThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { makeThreadFixture } from "../../test-fixtures";
import { OrchestratorWorkerBoard } from "./OrchestratorWorkerBoard";

vi.mock("../../localApi", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/use-orchestration-command", { spy: true });

describe("OrchestratorWorkerBoard", () => {
  const envId = EnvironmentId.make("local");
  const projectId = ProjectId.make("proj-1");
  const orchId = ThreadId.make("orch-1");
  const orchestratorRef = scopeThreadRef(envId, orchId);

  it("confirms before starting a fresh session, shows Starting… while pending, and caps chip container height", async () => {
    const worker = makeThreadFixture({
      id: ThreadId.make("worker-1"),
      environmentId: envId,
      projectId,
      title: "Worker Alpha",
      managedByThreadId: orchId,
    });
    vi.mocked(useQuietThreadShells).mockClear();
    vi.mocked(useOrchestratorWorkers).mockReturnValue([worker]);
    vi.mocked(useEnvironmentScope).mockReturnValue(true);

    const confirmMock = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    vi.mocked(readLocalApi).mockReturnValue({
      dialogs: { confirm: confirmMock },
    } as unknown as LocalApi);

    let resolveEnsure!: (
      value: AsyncResult.AsyncResult<{ readonly threadId: ThreadId }, never>,
    ) => void;
    const ensureSpy = vi.fn(
      () =>
        new Promise<AsyncResult.AsyncResult<{ readonly threadId: ThreadId }, never>>((resolve) => {
          resolveEnsure = resolve;
        }),
    );
    vi.mocked(useOrchestrationCommand).mockReturnValue(ensureSpy as never);
    const onNavigate = vi.fn();

    await using screen = await render(
      <OrchestratorWorkerBoard
        orchestratorRef={orchestratorRef}
        projectId={projectId}
        onNavigateToThread={onNavigate}
      />,
    );

    const chip = screen.getByTestId("orchestrator-worker-chip-worker-1").element();
    expect(useOrchestratorWorkers).toHaveBeenCalledWith(orchestratorRef);
    expect(useQuietThreadShells).not.toHaveBeenCalled();
    expect(chip.parentElement?.className).toContain("max-h-24");
    expect(chip.parentElement?.className).toContain("overflow-y-auto");

    const freshBtn = screen.getByRole("button", { name: "Fresh session" });

    // Cancelling confirmation does not invoke ensureOrchestrator.
    await userEvent.click(freshBtn);
    expect(confirmMock).toHaveBeenCalledTimes(1);
    expect(confirmMock.mock.calls[0]?.[0]).toContain("remain attached");
    expect(ensureSpy).not.toHaveBeenCalled();

    // Confirming invokes ensureOrchestrator and shows Starting… while pending.
    await userEvent.click(freshBtn);
    expect(confirmMock).toHaveBeenCalledTimes(2);
    await expect.element(screen.getByRole("button", { name: "Starting…" })).toBeDisabled();
    expect(ensureSpy).toHaveBeenCalledExactlyOnceWith({
      environmentId: envId,
      input: { projectId, freshSession: true },
    });

    const nextOrchId = ThreadId.make("orch-2");
    resolveEnsure(AsyncResult.success({ threadId: nextOrchId }));
    await vi.waitFor(() =>
      expect(onNavigate).toHaveBeenCalledWith(scopeThreadRef(envId, nextOrchId)),
    );
  });

  it("does not hijack navigation or leak isStartingFresh when switching away before settlement", async () => {
    vi.mocked(useOrchestratorWorkers).mockReturnValue([]);
    vi.mocked(useEnvironmentScope).mockReturnValue(true);

    let resolveConfirm!: (value: boolean) => void;
    const confirmMock = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveConfirm = resolve;
          }),
      );
    vi.mocked(readLocalApi).mockReturnValue({
      dialogs: { confirm: confirmMock },
    } as unknown as LocalApi);

    let resolveEnsure!: (
      value: AsyncResult.AsyncResult<{ readonly threadId: ThreadId }, never>,
    ) => void;
    const ensureSpy = vi.fn(
      () =>
        new Promise<AsyncResult.AsyncResult<{ readonly threadId: ThreadId }, never>>((resolve) => {
          resolveEnsure = resolve;
        }),
    );
    vi.mocked(useOrchestrationCommand).mockReturnValue(ensureSpy as never);
    const onNavigate = vi.fn();

    const otherOrchRef = scopeThreadRef(envId, ThreadId.make("orch-other"));

    await using screen = await render(
      <OrchestratorWorkerBoard
        orchestratorRef={orchestratorRef}
        projectId={projectId}
        onNavigateToThread={onNavigate}
      />,
    );

    // Start fresh session on orch-1, then switch to orch-other while ensureOrchestrator is in flight.
    await userEvent.click(screen.getByRole("button", { name: "Fresh session" }));
    await expect.element(screen.getByRole("button", { name: "Starting…" })).toBeDisabled();

    await screen.rerender(
      <OrchestratorWorkerBoard
        orchestratorRef={otherOrchRef}
        projectId={ProjectId.make("proj-2")}
        onNavigateToThread={onNavigate}
      />,
    );

    // isStartingFresh does not leak onto orch-other.
    await expect.element(screen.getByRole("button", { name: "Fresh session" })).toBeEnabled();

    // Settling orch-1's ensureOrchestrator does not yank navigation back.
    resolveEnsure(AsyncResult.success({ threadId: ThreadId.make("orch-new") }));
    await Promise.resolve();
    await Promise.resolve();
    expect(onNavigate).not.toHaveBeenCalled();

    // Starting fresh session on orch-other and unmounting before confirm resolves does not invoke ensureOrchestrator.
    await userEvent.click(screen.getByRole("button", { name: "Fresh session" }));
    expect(confirmMock).toHaveBeenCalledTimes(2);
    await screen.unmount();

    resolveConfirm(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(ensureSpy).toHaveBeenCalledTimes(1);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("announces worker status and muted state, reflects active right-panel worker with aria-pressed, and uses aria-disabled when read-only", async () => {
    const workerApproval = makeThreadFixture({
      id: ThreadId.make("worker-approval"),
      environmentId: envId,
      projectId,
      title: "Approval Worker",
      managedByThreadId: orchId,
      hasPendingApprovals: true,
    });
    const workerMuted = makeThreadFixture({
      id: ThreadId.make("worker-muted"),
      environmentId: envId,
      projectId,
      title: "Muted Worker",
      managedByThreadId: orchId,
      orchestratorMuted: true,
    });
    vi.mocked(useOrchestratorWorkers).mockReturnValue([workerApproval, workerMuted]);
    vi.mocked(useEnvironmentScope).mockReturnValue(false);
    const ensureSpy = vi.fn();
    vi.mocked(useOrchestrationCommand).mockReturnValue(ensureSpy as never);
    useRightPanelStore.getState().removeThread(orchestratorRef);
    using _cleanup = {
      [Symbol.dispose]: () => useRightPanelStore.getState().removeThread(orchestratorRef),
    };

    await using screen = await render(
      <OrchestratorWorkerBoard
        orchestratorRef={orchestratorRef}
        projectId={projectId}
        onNavigateToThread={vi.fn()}
      />,
    );

    const approvalChip = screen.getByTestId("orchestrator-worker-chip-worker-approval");
    const mutedChip = screen.getByTestId("orchestrator-worker-chip-worker-muted");
    await expect
      .element(approvalChip)
      .toHaveAttribute("aria-label", "Approval Worker: Needs approval");
    await expect
      .element(mutedChip)
      .toHaveAttribute("aria-label", "Muted Worker: Ready, muted from orchestrator");
    await expect.element(approvalChip).toHaveAttribute("aria-pressed", "false");
    await expect.element(mutedChip).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(approvalChip);
    await expect.element(approvalChip).toHaveAttribute("aria-pressed", "true");
    await expect.element(mutedChip).toHaveAttribute("aria-pressed", "false");

    // Read-only Fresh session button stays focusable via aria-disabled instead of native disabled.
    const freshBtn = screen.getByRole("button", { name: "Fresh session" });
    await expect.element(freshBtn).toHaveAttribute("aria-disabled", "true");
    await expect.element(freshBtn).not.toHaveAttribute("disabled");
    await userEvent.click(freshBtn, { force: true });
    expect(ensureSpy).not.toHaveBeenCalled();
  });
});
