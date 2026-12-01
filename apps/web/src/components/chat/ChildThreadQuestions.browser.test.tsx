import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ChildThreadUserInput } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { childThreadUserInputsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { makeThreadFixture } from "../../test-fixtures";
import { ChildThreadQuestions } from "./ChildThreadQuestions";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/session", { spy: true });
vi.mock("../../state/use-atom-command", { spy: true });
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    childThreadUserInputsAtom: vi.fn(actual.childThreadUserInputsAtom),
  };
});

describe("ChildThreadQuestions", () => {
  const localEnv = EnvironmentId.make("local");
  const remoteEnv = EnvironmentId.make("remote");
  const parentRef = scopeThreadRef(localEnv, ThreadId.make("parent-1"));

  function makeEntry(
    env: EnvironmentId,
    threadId: string,
    overrides: Partial<ChildThreadUserInput["userInput"]> = {},
  ): ChildThreadUserInput {
    return {
      thread: scopeThreadRef(env, ThreadId.make(threadId)),
      title: `Child ${threadId}`,
      userInput: {
        requestId: RuntimeRequestId.make(`req-${threadId}`),
        createdAt: "2026-08-07T15:00:00Z",
        questions: [
          {
            id: "q1",
            header: "Decision",
            question: "Proceed?",
            options: [{ label: "Yes", description: "Proceed" }],
            multiSelect: false,
          },
        ],
        responseCapability: "live",
        dismissible: false,
        ...overrides,
      },
    };
  }

  it("renders Dismiss when dismissible and varies open button labels by child kind", async () => {
    const dismissSpy = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    const respondSpy = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useEnvironmentScope).mockReturnValue(true);
    vi.mocked(useAtomCommand).mockImplementation((command) => {
      if (command === threadEnvironment.dismissUserInput) return dismissSpy as never;
      return respondSpy as never;
    });

    const workerEntry = makeEntry(localEnv, "worker-1", { dismissible: true });
    const sideChatEntry = makeEntry(localEnv, "side-1", { dismissible: false });
    const subagentEntry = makeEntry(remoteEnv, "sub-1", { dismissible: false });

    const shellsByKey = new Map([
      [
        `${localEnv}:worker-1`,
        makeThreadFixture({
          id: ThreadId.make("worker-1"),
          environmentId: localEnv,
          managedByThreadId: parentRef.threadId,
        }),
      ],
      [
        `${localEnv}:side-1`,
        makeThreadFixture({
          id: ThreadId.make("side-1"),
          environmentId: localEnv,
          lineage: {
            parentThreadId: parentRef.threadId,
            relationshipToParent: "fork",
            rootThreadId: parentRef.threadId,
            sideChat: true,
          },
        }),
      ],
      [
        `${remoteEnv}:sub-1`,
        makeThreadFixture({
          id: ThreadId.make("sub-1"),
          environmentId: remoteEnv,
          lineage: {
            parentThreadId: parentRef.threadId,
            relationshipToParent: "subagent",
            rootThreadId: parentRef.threadId,
          },
        }),
      ],
    ]);

    vi.mocked(useQuietThreadShell).mockImplementation((ref) =>
      ref ? (shellsByKey.get(`${ref.environmentId}:${ref.threadId}`) ?? null) : null,
    );
    const inputsAtom = Atom.make<ReadonlyArray<ChildThreadUserInput>>([
      workerEntry,
      sideChatEntry,
      subagentEntry,
    ]);
    vi.mocked(childThreadUserInputsAtom).mockReturnValue(inputsAtom);

    const openThreadSpy = vi
      .spyOn(useRightPanelStore.getState(), "openThread")
      .mockImplementation(() => {});

    await using screen = await render(<ChildThreadQuestions threadRef={parentRef} />);

    // Option buttons expose aria-pressed and render option.description cleanly.
    const workerCard = screen.getByTestId(
      `child-thread-question-${workerEntry.userInput.requestId}`,
    );
    const optionButton = workerCard.getByRole("button", { name: /Yes/ });
    await expect.element(optionButton).toHaveAttribute("aria-pressed", "false");
    await expect.element(optionButton.getByText("Proceed")).toBeVisible();
    await userEvent.click(optionButton);
    await expect.element(optionButton).toHaveAttribute("aria-pressed", "true");

    // Open labels match each child kind.
    const openWorker = screen.getByRole("button", { name: "Open worker" });
    const openSideChat = screen.getByRole("button", { name: "Open side chat" });
    const openSubagent = screen.getByRole("button", { name: "Open subagent" });
    await expect.element(openWorker).toBeInTheDocument();
    await expect.element(openSideChat).toBeInTheDocument();
    await expect.element(openSubagent).toBeInTheDocument();

    // Dismiss appears only on dismissible requests and calls dismissUserInput.
    const dismissButtons = screen.container.querySelectorAll("button");
    const dismissBtn = [...dismissButtons].find((b) => b.textContent?.trim() === "Dismiss");
    expect(dismissBtn).toBeDefined();
    await userEvent.click(dismissBtn!);
    expect(dismissSpy).toHaveBeenCalledExactlyOnceWith({
      environmentId: localEnv,
      input: {
        threadId: workerEntry.thread.threadId,
        requestId: workerEntry.userInput.requestId,
      },
    });

    // Same-environment child opens in the right panel.
    await userEvent.click(openWorker);
    expect(openThreadSpy).toHaveBeenCalledWith(parentRef, workerEntry.thread.threadId);

    // Cross-environment delegated child navigates cleanly instead of hiding the button.
    await userEvent.click(openSubagent);
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe(`/${remoteEnv}/sub-1`),
    );
    openThreadSpy.mockRestore();
  });
});
