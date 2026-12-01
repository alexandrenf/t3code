import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ChildThreadApproval } from "@t3tools/client-runtime/state/thread-requests";
import { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useRightPanelStore } from "../../rightPanelStore";
import { makeThreadFixture } from "../../test-fixtures";

const state = vi.hoisted(() => ({
  respond: vi.fn(),
  approvalsAtom: null as unknown,
  shellsByKey: new Map<string, ReturnType<typeof makeThreadFixture>>(),
}));

vi.mock("../../state/entities", () => ({
  useQuietThreadShell: (ref: { environmentId: EnvironmentId; threadId: ThreadId } | null) =>
    ref ? (state.shellsByKey.get(`${ref.environmentId}:${ref.threadId}`) ?? null) : null,
}));
vi.mock("../../state/session", () => ({ useEnvironmentScope: () => true }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.respond }));
vi.mock("../../state/threads", () => ({
  childThreadApprovalsAtom: () => state.approvalsAtom,
  threadEnvironment: { respondToApproval: {} },
}));

import { ChildThreadApprovals } from "./ChildThreadApprovals";

function setup() {
  state.respond.mockReset();
  state.shellsByKey.clear();
  state.respond
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail(new Error("Child environment offline"))))
    .mockResolvedValueOnce(AsyncResult.success(undefined));
  const thread = {
    environmentId: EnvironmentId.make("child-env"),
    threadId: ThreadId.make("child"),
  };
  state.approvalsAtom = Atom.make<ReadonlyArray<ChildThreadApproval>>([
    {
      thread,
      title: "Compile task",
      approval: {
        requestId: RuntimeRequestId.make("approval"),
        requestKind: "command",
        detail: "Run compiler",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
      },
    },
  ]);
  return thread;
}

it("shows a failed decision and clears the error when the user retries", async () => {
  const thread = setup();
  await using screen = await render(<ChildThreadApprovals threadRef={thread} />);
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Child environment offline");
  await screen.getByRole("button", { name: "Approve", exact: true }).click();
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
});

it("renders kind-specific Open buttons and opens same-env in right panel or navigates cross-env", async () => {
  setup();
  const localEnv = EnvironmentId.make("local");
  const remoteEnv = EnvironmentId.make("remote");
  const parentRef = scopeThreadRef(localEnv, ThreadId.make("orch-1"));
  const workerRef = scopeThreadRef(localEnv, ThreadId.make("worker-1"));
  const sideChatRef = scopeThreadRef(localEnv, ThreadId.make("side-1"));
  const subagentRef = scopeThreadRef(remoteEnv, ThreadId.make("sub-1"));

  state.shellsByKey.set(
    `${localEnv}:worker-1`,
    makeThreadFixture({
      id: workerRef.threadId,
      environmentId: localEnv,
      managedByThreadId: parentRef.threadId,
    }),
  );
  state.shellsByKey.set(
    `${localEnv}:side-1`,
    makeThreadFixture({
      id: sideChatRef.threadId,
      environmentId: localEnv,
      lineage: {
        parentThreadId: parentRef.threadId,
        relationshipToParent: "fork",
        rootThreadId: parentRef.threadId,
        sideChat: true,
      },
    }),
  );
  state.shellsByKey.set(
    `${remoteEnv}:sub-1`,
    makeThreadFixture({
      id: subagentRef.threadId,
      environmentId: remoteEnv,
      lineage: {
        parentThreadId: parentRef.threadId,
        relationshipToParent: "subagent",
        rootThreadId: parentRef.threadId,
      },
    }),
  );

  state.approvalsAtom = Atom.make<ReadonlyArray<ChildThreadApproval>>([
    {
      thread: workerRef,
      title: "Worker task",
      approval: {
        requestId: RuntimeRequestId.make("req-worker"),
        requestKind: "command",
        detail: "Run tests",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "not_resumable",
      },
    },
    {
      thread: sideChatRef,
      title: "Side chat",
      approval: {
        requestId: RuntimeRequestId.make("req-side"),
        requestKind: "command",
        detail: "Check diff",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
      },
    },
    {
      thread: subagentRef,
      title: "Remote subagent",
      approval: {
        requestId: RuntimeRequestId.make("req-sub"),
        requestKind: "command",
        detail: "Deploy",
        createdAt: "2026-11-01T00:00:00.000Z",
        responseCapability: "live",
      },
    },
  ]);

  using openThreadSpy = vi
    .spyOn(useRightPanelStore.getState(), "openThread")
    .mockImplementation(() => {});

  await using screen = await render(<ChildThreadApprovals threadRef={parentRef} />);

  const openWorker = screen.getByRole("button", { name: "Open worker" });
  const openSideChat = screen.getByRole("button", { name: "Open side chat" });
  const openSubagent = screen.getByRole("button", { name: "Open subagent" });
  await expect.element(openWorker).toBeInTheDocument();
  await expect.element(openSideChat).toBeInTheDocument();
  await expect.element(openSubagent).toBeInTheDocument();

  await userEvent.click(openWorker);
  expect(openThreadSpy).toHaveBeenCalledWith(parentRef, workerRef.threadId);

  await userEvent.click(openSubagent);
  await vi.waitFor(() =>
    expect(screen.router!.state.location.pathname).toBe(`/${remoteEnv}/sub-1`),
  );
});
