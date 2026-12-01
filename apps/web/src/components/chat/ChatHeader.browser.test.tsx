import "~/index.css";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const persisted = vi.hoisted(() => ({
  title: "",
  canOperate: true,
  metadataUpdates: [] as Array<Record<string, unknown>>,
}));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => persisted.canOperate,
  readEnvironmentScope: () => persisted.canOperate,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title?: string } & Record<string, unknown> }) => {
      persisted.metadataUpdates.push(input);
      if (typeof input.title === "string") {
        persisted.title = input.title;
      }
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({ openMenu, closeMenu: () => {}, readMenu: () => null }),
}));

import { render, stubGlobal } from "../../../test/render";
import { SharedTooltipProvider } from "../ui/shared-tooltip";
import { ChatHeader } from "./ChatHeader";

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await screen.getByText("Outside rename").click();

    await expect.element(input).not.toBeInTheDocument();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    expect(persisted.title).toBe("My edited title");
  },
);

it("opens the thread menu on a desktop title click without waiting", async () => {
  openMenu.mockClear();
  using _bridge = stubGlobal("desktopBridge", {});
  await using screen = await render(header("New thread"));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).click();
  expect(openMenu).toHaveBeenCalledOnce();
});

it("keeps the Escape that cancels a rename from also reaching window shortcuts", async () => {
  persisted.title = "New thread";
  await using screen = await render(header(persisted.title));
  await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
  const input = screen.getByRole("textbox", { name: "Thread title" });
  await input.fill("Unsaved title");

  // The thread find bar closes from a window keydown listener that skips handled events.
  const windowEscapes: boolean[] = [];
  const recordEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") windowEscapes.push(event.defaultPrevented);
  };
  window.addEventListener("keydown", recordEscape);
  using _listener = {
    [Symbol.dispose]: () => window.removeEventListener("keydown", recordEscape),
  };
  await userEvent.keyboard("{Escape}");

  await expect.element(input).not.toBeInTheDocument();
  expect(persisted.title).toBe("New thread");
  expect(windowEscapes).toEqual([true]);
});

it("keeps managed-worker pill compact so it clears floating header controls at 375px and expands by breakpoint", async () => {
  persisted.canOperate = true;
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(375, 667);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previousViewport.width, previousViewport.height),
  };

  const envId = EnvironmentId.make("environment");
  const renderWorkerHeader = (muted = false) => (
    <SharedTooltipProvider>
      <header data-chat-header="" className="flex w-full items-center overflow-hidden px-3">
        <ChatHeader
          activeThreadEnvironmentId={envId}
          activeThreadId={ThreadId.make("worker-1")}
          activeThreadTitle="Implement multi-checkout project orchestrator synchronization"
          activeThreadManagedByThreadId={ThreadId.make("orch-1")}
          activeThreadOrchestratorMuted={muted}
          isServerThread
          activeProject={{
            environmentId: envId,
            id: ProjectId.make("proj-1"),
            title: "t3code-monorepo",
            workspaceRoot: "/projects/t3code-monorepo",
            repositoryIdentity: null,
            defaultModelSelection: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            scripts: [],
          }}
          parentThreadLink={null}
          onOpenThread={() => {}}
          rightPanelOpen={false}
          onNewThreadInProject={() => {}}
        />
      </header>
    </SharedTooltipProvider>
  );

  await using screen = await render(renderWorkerHeader(false));

  const pill = screen.getByTestId("chat-header-managed-worker-pill");
  const muteButton = screen.getByRole("button", { name: "Mute orchestrator updates" });
  const detachButton = screen.getByRole("button", { name: "Detach from Orchestrator" });

  await expect.element(pill).toBeVisible();
  await expect.element(muteButton).toHaveAttribute("aria-pressed", "false");
  await expect.element(detachButton).toBeVisible();

  persisted.metadataUpdates.length = 0;
  await userEvent.click(muteButton);
  await userEvent.click(detachButton);
  expect(persisted.metadataUpdates).toEqual([
    { threadId: ThreadId.make("worker-1"), orchestratorMuted: true },
    { threadId: ThreadId.make("worker-1"), managedByThreadId: null },
  ]);

  // At 375px (< sm), pill compacts to icon-only so it stays left of the ~117px floating right-panel controls.
  const compactLabel = pill.getByText("Orchestrator", { exact: true });
  const fullLabel = pill.getByText("Managed by Orchestrator", { exact: true });
  await expect.element(compactLabel).not.toBeVisible();
  await expect.element(fullLabel).not.toBeVisible();

  const headerRect = screen.getByRole("banner").element().getBoundingClientRect();
  const detachRect = detachButton.element().getBoundingClientRect();
  expect(detachRect.right).toBeLessThanOrEqual(headerRect.right - 117);

  // Under a built-in theme, pill ghost buttons (data-slot="button") remain borderless/transparent.
  expect(muteButton.element().getAttribute("data-slot")).toBe("button");
  document.documentElement.dataset.themeId = "test-theme";
  document.documentElement.style.setProperty("--toolbar-control", "rgb(12, 34, 56)");
  document.documentElement.style.setProperty("--contrast-toolbar-border", "rgb(78, 90, 12)");
  using _themeCleanup = {
    [Symbol.dispose]: () => {
      delete document.documentElement.dataset.themeId;
      document.documentElement.style.removeProperty("--toolbar-control");
      document.documentElement.style.removeProperty("--contrast-toolbar-border");
    },
  };
  const muteStyle = getComputedStyle(muteButton.element());
  expect(muteStyle.backgroundColor).toBe("rgba(0, 0, 0, 0)");
  expect(muteStyle.borderTopColor).toBe("rgba(0, 0, 0, 0)");

  // At sm (640px), compact "Orchestrator" label appears; at md (768px), full label appears.
  await page.viewport(640, 667);
  await expect.element(compactLabel).toBeVisible();
  await expect.element(fullLabel).not.toBeVisible();

  await page.viewport(768, 667);
  await expect.element(fullLabel).toBeVisible();

  // Muted state sets aria-pressed="true", and read-only uses aria-disabled instead of native disabled.
  persisted.canOperate = false;
  await screen.rerender(renderWorkerHeader(true));
  const unmuteButton = screen.getByRole("button", { name: "Unmute orchestrator updates" });
  await expect.element(unmuteButton).toHaveAttribute("aria-pressed", "true");
  await expect.element(unmuteButton).toHaveAttribute("aria-disabled", "true");
  await expect.element(unmuteButton).not.toHaveAttribute("disabled");
  await expect.element(detachButton).toHaveAttribute("aria-disabled", "true");
  await expect.element(detachButton).not.toHaveAttribute("disabled");
  persisted.canOperate = true;
});

it("hides the Orchestrator header badge below sm so narrow viewports keep the title readable", async () => {
  persisted.canOperate = true;
  const previousViewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(390, 667);
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(previousViewport.width, previousViewport.height),
  };

  await using screen = await render(
    <header className="flex w-full items-center overflow-hidden px-3">
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("orch-1")}
        activeThreadTitle="Project Orchestrator"
        activeThreadRole="orchestrator"
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
    </header>,
  );

  const badge = screen.getByTestId("chat-header-orchestrator-badge");
  await expect.element(badge).not.toBeVisible();

  await page.viewport(640, 667);
  await expect.element(badge).toBeVisible();
});
