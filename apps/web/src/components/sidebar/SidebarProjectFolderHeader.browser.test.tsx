import { RegistryContext } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProjectId,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

type SessionResult = AsyncResult.AsyncResult<AuthSessionState, Error>;
const sessionAtoms = vi.hoisted(() => new Map<EnvironmentId, Atom.Writable<SessionResult>>());

vi.mock(import("@t3tools/client-runtime/state/session"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    createEnvironmentSessionAtoms: ((
      ...args: Parameters<typeof actual.createEnvironmentSessionAtoms>
    ) => ({
      ...actual.createEnvironmentSessionAtoms(...args),
      sessionStateAtom: (id: EnvironmentId) => sessionAtoms.get(id)!,
    })) as typeof actual.createEnvironmentSessionAtoms,
  };
});

import { act, render } from "../../../test/render";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import { SidebarProjectOrchestratorRow } from "./SidebarProjectFolderHeader";

function makeSession(scopes: ReadonlyArray<AuthEnvironmentScope>): SessionResult {
  return AsyncResult.success({
    authenticated: true,
    auth: { policy: "loopback-browser" },
    role: "owner",
    scopes: [...scopes],
  } as unknown as AuthSessionState);
}

function makeGroup(environmentId: EnvironmentId): SidebarProjectSnapshot {
  return {
    environmentId,
    id: ProjectId.make("proj-1"),
    title: "Demo Project",
    displayName: "Demo Project",
    projectKey: `${environmentId}:proj-1`,
    workspaceRoot: "/projects/demo",
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    groupedProjectCount: 1,
    environmentPresence: "local-only",
    allRemoteMembersAreDesktopLocal: true,
    allRemoteMembersAreWsl: false,
    memberProjects: [],
    memberProjectRefs: [{ environmentId, projectId: ProjectId.make("proj-1") }],
    remoteEnvironmentLabels: [],
    pinned: false,
    archived: false,
  };
}

describe("SidebarProjectOrchestratorRow", () => {
  it("reactively updates disabled when AuthOrchestrationOperateScope changes", async () => {
    const envId = EnvironmentId.make("env-reactive-scope");
    const sessionAtom = Atom.make<SessionResult>(makeSession([]));
    sessionAtoms.set(envId, sessionAtom);
    appAtomRegistry.set(sessionAtom, makeSession([]));

    const onOpen = vi.fn();
    const group = makeGroup(envId);

    await using screen = await render(
      <RegistryContext value={appAtomRegistry}>
        <ul>
          <SidebarProjectOrchestratorRow
            group={group}
            navigationParent="folder:proj-1"
            isActive={false}
            hasExistingOrchestrator={false}
            targetEnvironmentId={envId}
            onOpen={onOpen}
          />
        </ul>
      </RegistryContext>,
    );

    const button = screen.getByRole("button", { name: "Open Orchestrator for Demo Project" });
    await expect.element(button).toHaveAttribute("aria-disabled", "true");
    await expect.element(button).not.toHaveAttribute("disabled");
    await userEvent.click(button, { force: true });
    expect(onOpen).not.toHaveBeenCalled();

    await act(() => {
      appAtomRegistry.set(sessionAtom, makeSession([AuthOrchestrationOperateScope]));
    });
    await expect.element(button).not.toHaveAttribute("aria-disabled");
    await userEvent.click(button);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(group);

    await act(() => {
      appAtomRegistry.set(sessionAtom, makeSession([]));
    });
    await expect.element(button).toHaveAttribute("aria-disabled", "true");
  });
});
