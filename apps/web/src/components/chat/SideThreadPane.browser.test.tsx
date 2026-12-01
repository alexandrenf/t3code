import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useQuietThreadProjection, useQuietThreadShell } from "../../state/entities";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useEnvironmentShellStatus } from "../../state/shell";
import { threadEnvironment, useEnvironmentThread } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { makeThreadFixture } from "../../test-fixtures";
import SideThreadPane from "./SideThreadPane";

vi.mock("../ChatView", () => ({ default: () => <div data-testid="mock-chat-view" /> }));
vi.mock("../ThreadRouteView", () => ({ useOpenThreadFamily: () => {} }));
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/shell", { spy: true });
vi.mock("../../state/threads", { spy: true });
vi.mock("../../state/use-atom-command", { spy: true });

describe("SideThreadPane worker detachment", () => {
  const envId = EnvironmentId.make("local");
  const orchId = ThreadId.make("orch-1");
  const workerId = ThreadId.make("worker-1");
  const parentRef = scopeThreadRef(envId, orchId);

  it("closes the side pane when detaching a managed worker succeeds", async () => {
    const worker = makeThreadFixture({
      id: workerId,
      environmentId: envId,
      title: "Explore: investigate worker",
      managedByThreadId: orchId,
    });
    vi.mocked(useQuietThreadShell).mockReturnValue(worker);
    vi.mocked(useQuietThreadProjection).mockReturnValue(null);
    vi.mocked(useEnvironmentShellStatus).mockReturnValue("live");
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(readEnvironmentScope).mockReturnValue(true);
    vi.mocked(useEnvironmentThread).mockReturnValue({
      status: "empty",
      data: { _tag: "None" },
      error: { _tag: "None" },
    } as never);

    const updateMetadata = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useAtomCommand).mockImplementation((command) => {
      if (command === threadEnvironment.updateMetadata) return updateMetadata as never;
      return vi.fn().mockResolvedValue(AsyncResult.success(undefined)) as never;
    });

    const onClose = vi.fn();
    await using screen = await render(
      <SideThreadPane
        parentRef={parentRef}
        surface={{ id: "thread:worker-1", kind: "thread", threadId: workerId }}
        parentPanel={{ hostRef: parentRef, openToolDiff: vi.fn(), runShellCommand: vi.fn() }}
        onClose={onClose}
      />,
    );

    await expect
      .element(screen.getByRole("heading", { name: "Explore: investigate worker" }))
      .toBeInTheDocument();

    const muteButton = screen.getByRole("button", { name: "Mute orchestrator updates" });
    await expect.element(muteButton).toHaveAttribute("aria-pressed", "false");

    await userEvent.click(screen.getByRole("button", { name: "Detach from Orchestrator" }));

    expect(updateMetadata).toHaveBeenCalledExactlyOnceWith({
      environmentId: envId,
      input: { threadId: workerId, managedByThreadId: null },
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("exposes aria-pressed when muted and uses aria-disabled without blocking focus when read-only", async () => {
    const worker = makeThreadFixture({
      id: workerId,
      environmentId: envId,
      title: "Muted worker",
      managedByThreadId: orchId,
      orchestratorMuted: true,
    });
    vi.mocked(useQuietThreadShell).mockReturnValue(worker);
    vi.mocked(useQuietThreadProjection).mockReturnValue(null);
    vi.mocked(useEnvironmentShellStatus).mockReturnValue("live");
    vi.mocked(useEnvironmentScope).mockReturnValue(false);
    vi.mocked(readEnvironmentScope).mockReturnValue(false);
    vi.mocked(useEnvironmentThread).mockReturnValue({
      status: "empty",
      data: { _tag: "None" },
      error: { _tag: "None" },
    } as never);

    const updateMetadata = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useAtomCommand).mockReturnValue(updateMetadata as never);

    await using screen = await render(
      <SideThreadPane
        parentRef={parentRef}
        surface={{ id: "thread:worker-1", kind: "thread", threadId: workerId }}
        parentPanel={{ hostRef: parentRef, openToolDiff: vi.fn(), runShellCommand: vi.fn() }}
        onClose={vi.fn()}
      />,
    );

    const unmuteButton = screen.getByRole("button", { name: "Unmute orchestrator updates" });
    const detachButton = screen.getByRole("button", { name: "Detach from Orchestrator" });
    await expect.element(unmuteButton).toHaveAttribute("aria-pressed", "true");
    await expect.element(unmuteButton).toHaveAttribute("aria-disabled", "true");
    await expect.element(unmuteButton).not.toHaveAttribute("disabled");
    await expect.element(detachButton).toHaveAttribute("aria-disabled", "true");
    await expect.element(detachButton).not.toHaveAttribute("disabled");

    await userEvent.click(unmuteButton, { force: true });
    await userEvent.click(detachButton, { force: true });
    expect(updateMetadata).not.toHaveBeenCalled();
  });
});
