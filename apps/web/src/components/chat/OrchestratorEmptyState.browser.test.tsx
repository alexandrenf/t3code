import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  buildOrchestratorInitPrompt,
  ORCHESTRATOR_PLAYBOOKS,
} from "@t3tools/client-runtime/project-orchestrator";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useOrchestratorWorkers, useQuietThreadShells } from "../../state/entities";
import { makeThreadFixture } from "../../test-fixtures";
import { OrchestratorEmptyState } from "./OrchestratorEmptyState";

vi.mock("../../state/entities", { spy: true });

describe("OrchestratorEmptyState", () => {
  const envId = EnvironmentId.make("local");
  const projectId = ProjectId.make("proj-1");
  const orchId = ThreadId.make("orch-1");
  const orchestratorRef = scopeThreadRef(envId, orchId);

  it("renders Initialize orchestrator when no workers exist and sends the init prompt on click", async () => {
    vi.mocked(useQuietThreadShells).mockClear();
    vi.mocked(useOrchestratorWorkers).mockReturnValue([]);
    const onSendPrompt = vi.fn();
    const onPrefillPrompt = vi.fn();
    const onOpenProjectInstructions = vi.fn();

    await using screen = await render(
      <OrchestratorEmptyState
        orchestratorRef={orchestratorRef}
        projectTitle="T3 Code"
        canOperate={true}
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
        onOpenProjectInstructions={onOpenProjectInstructions}
      />,
    );

    expect(useOrchestratorWorkers).toHaveBeenCalledWith(orchestratorRef);
    expect(useQuietThreadShells).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole("heading", { name: "T3 Code Orchestrator" }))
      .toBeVisible();

    const initButton = screen.getByRole("button", { name: "Initialize orchestrator" });
    await expect.element(initButton).toBeVisible();
    await expect.element(initButton).not.toHaveAttribute("aria-disabled");

    await userEvent.click(initButton);
    expect(onSendPrompt).toHaveBeenCalledExactlyOnceWith(
      buildOrchestratorInitPrompt({ projectTitle: "T3 Code", activeWorkerCount: 0 }),
    );
    expect(onPrefillPrompt).not.toHaveBeenCalled();

    const instructionsButton = screen.getByRole("button", { name: "Project instructions" });
    await userEvent.click(instructionsButton);
    expect(onOpenProjectInstructions).toHaveBeenCalledTimes(1);
  });

  it("renders Brief on 2 active workers after rollover and sends the active-board briefing prompt", async () => {
    const workerOne = makeThreadFixture({
      id: ThreadId.make("worker-1"),
      environmentId: envId,
      projectId,
      title: "Worker One",
      managedByThreadId: orchId,
    });
    const workerTwo = makeThreadFixture({
      id: ThreadId.make("worker-2"),
      environmentId: envId,
      projectId,
      title: "Worker Two",
      managedByThreadId: orchId,
    });
    vi.mocked(useOrchestratorWorkers).mockReturnValue([workerOne, workerTwo]);
    const onSendPrompt = vi.fn();
    const onPrefillPrompt = vi.fn();

    await using screen = await render(
      <OrchestratorEmptyState
        orchestratorRef={orchestratorRef}
        canOperate={true}
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
      />,
    );

    await expect
      .element(screen.getByRole("heading", { name: "Project Orchestrator" }))
      .toBeVisible();

    const briefButton = screen.getByRole("button", { name: "Brief on 2 active workers" });
    await expect.element(briefButton).toBeVisible();
    await userEvent.click(briefButton);

    expect(onSendPrompt).toHaveBeenCalledExactlyOnceWith(
      buildOrchestratorInitPrompt({ projectTitle: undefined, activeWorkerCount: 2 }),
    );
    expect(onPrefillPrompt).not.toHaveBeenCalled();

    vi.mocked(useOrchestratorWorkers).mockReturnValue([workerOne]);
    await screen.rerender(
      <OrchestratorEmptyState
        key="single-worker"
        orchestratorRef={orchestratorRef}
        canOperate={true}
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
      />,
    );
    await expect
      .element(screen.getByRole("button", { name: "Brief on 1 active worker" }))
      .toBeVisible();
  });

  it("routes prefill playbooks to onPrefillPrompt and send playbooks to onSendPrompt", async () => {
    vi.mocked(useOrchestratorWorkers).mockReturnValue([]);
    const onSendPrompt = vi.fn();
    const onPrefillPrompt = vi.fn();

    await using screen = await render(
      <OrchestratorEmptyState
        orchestratorRef={orchestratorRef}
        projectTitle="T3 Code"
        canOperate={true}
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
      />,
    );

    const planPlaybook = ORCHESTRATOR_PLAYBOOKS.find((p) => p.id === "plan-and-delegate")!;
    const triagePlaybook = ORCHESTRATOR_PLAYBOOKS.find((p) => p.id === "triage-prs-ci")!;
    const auditPlaybook = ORCHESTRATOR_PLAYBOOKS.find((p) => p.id === "audit-board")!;
    const draftPlaybook = ORCHESTRATOR_PLAYBOOKS.find((p) => p.id === "draft-instructions")!;

    await userEvent.click(screen.getByRole("button", { name: /Plan & delegate a feature/ }));
    expect(onPrefillPrompt).toHaveBeenCalledExactlyOnceWith(planPlaybook.prompt);
    expect(onSendPrompt).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: /Triage open PRs & CI/ }));
    expect(onSendPrompt).toHaveBeenLastCalledWith(triagePlaybook.prompt);

    await userEvent.click(screen.getByRole("button", { name: /Board briefing & unblock/ }));
    expect(onSendPrompt).toHaveBeenLastCalledWith(auditPlaybook.prompt);

    await userEvent.click(screen.getByRole("button", { name: /Draft project instructions/ }));
    expect(onSendPrompt).toHaveBeenLastCalledWith(draftPlaybook.prompt);

    expect(onSendPrompt).toHaveBeenCalledTimes(3);
    expect(onPrefillPrompt).toHaveBeenCalledTimes(1);
  });

  it("blocks send and prefill clicks with aria-disabled when read-only or sending", async () => {
    vi.mocked(useOrchestratorWorkers).mockReturnValue([]);
    const onSendPrompt = vi.fn();
    const onPrefillPrompt = vi.fn();

    await using screen = await render(
      <OrchestratorEmptyState
        orchestratorRef={orchestratorRef}
        projectTitle="T3 Code"
        canOperate={false}
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
      />,
    );

    const initButton = screen.getByRole("button", { name: "Initialize orchestrator" });
    const planButton = screen.getByTestId("orchestrator-playbook-plan-and-delegate");
    const triageButton = screen.getByTestId("orchestrator-playbook-triage-prs-ci");

    await expect.element(initButton).toHaveAttribute("aria-disabled", "true");
    await expect.element(initButton).not.toHaveAttribute("disabled");
    await expect.element(planButton).toHaveAttribute("aria-disabled", "true");
    await expect.element(triageButton).toHaveAttribute("aria-disabled", "true");

    await userEvent.click(initButton, { force: true });
    await userEvent.click(planButton, { force: true });
    await userEvent.click(triageButton, { force: true });
    expect(onSendPrompt).not.toHaveBeenCalled();
    expect(onPrefillPrompt).not.toHaveBeenCalled();

    await screen.rerender(
      <OrchestratorEmptyState
        orchestratorRef={orchestratorRef}
        projectTitle="T3 Code"
        canOperate={true}
        isSending={true}
        onSendPrompt={onSendPrompt}
        onPrefillPrompt={onPrefillPrompt}
      />,
    );

    await expect.element(initButton).toHaveAttribute("aria-disabled", "true");
    await expect.element(planButton).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(initButton, { force: true });
    await userEvent.click(planButton, { force: true });
    expect(onSendPrompt).not.toHaveBeenCalled();
    expect(onPrefillPrompt).not.toHaveBeenCalled();
  });
});
