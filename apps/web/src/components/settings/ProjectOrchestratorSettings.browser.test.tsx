import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { useProjectGroupUpdate } from "../../hooks/useProjectGroupUpdate";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useServerConfigs } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { ProjectOrchestratorSettings } from "./ProjectOrchestratorSettings";

vi.mock("../../hooks/useProjectGroupUpdate", { spy: true });
vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/query", { spy: true });

function makeMember(environmentId: EnvironmentId, id: string): SidebarProjectGroupMember {
  return {
    environmentId,
    environmentLabel: environmentId,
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

describe("ProjectOrchestratorSettings", () => {
  const capableEnv = EnvironmentId.make("capable-env");
  const legacyEnv = EnvironmentId.make("legacy-env");

  it("blocks editing on query failure and shows an error alert with Retry", async () => {
    const refresh = vi.fn();
    const updateProjectGroup = vi.fn();
    vi.mocked(useProjectGroupUpdate).mockReturnValue({
      updateProjectGroup,
      canOrganizeProjectGroup: () => true,
    });
    vi.mocked(useServerConfigs).mockReturnValue(new Map([[capableEnv, makeConfig(true)]]));
    vi.mocked(useEnvironmentQuery).mockReturnValue({
      data: null,
      dataUpdatedAt: 0,
      error: "Connection dropped",
      failure: null,
      isPending: false,
      isSuccess: false,
      refresh,
    });

    await using screen = await render(
      <ProjectOrchestratorSettings members={[makeMember(capableEnv, "proj-1")]} canEditGroup />,
    );

    const alert = screen.getByRole("alert");
    await expect.element(alert).toBeInTheDocument();
    await expect.element(alert.getByText("Connection dropped")).toBeInTheDocument();
    await expect.element(screen.getByLabelText("Project instructions")).toBeDisabled();
    await expect.element(screen.getByLabelText("Pinned context label")).toBeDisabled();
    await expect.element(screen.getByRole("button", { name: "Save instructions" })).toBeDisabled();

    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(updateProjectGroup).not.toHaveBeenCalled();
  });

  it("scopes writes to capableMembers and clears draft after whitespace-only save", async () => {
    const refresh = vi.fn();
    const updateProjectGroup = vi.fn().mockResolvedValue(AsyncResult.success(undefined));
    vi.mocked(useProjectGroupUpdate).mockReturnValue({
      updateProjectGroup,
      canOrganizeProjectGroup: () => true,
    });
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [capableEnv, makeConfig(true)],
        [legacyEnv, makeConfig(false)],
      ]),
    );
    vi.mocked(useEnvironmentQuery).mockReturnValue({
      data: { instructions: null, pinnedContext: [] },
      dataUpdatedAt: 1,
      error: null,
      failure: null,
      isPending: false,
      isSuccess: true,
      refresh,
    });

    const capableMember = makeMember(capableEnv, "proj-capable");
    const legacyMember = makeMember(legacyEnv, "proj-legacy");

    await using screen = await render(
      <ProjectOrchestratorSettings members={[capableMember, legacyMember]} canEditGroup />,
    );

    const textarea = screen.getByLabelText("Project instructions");
    await userEvent.type(textarea, "   ");
    const saveButton = screen.getByRole("button", { name: "Save instructions" });
    await expect.element(saveButton).toBeEnabled();

    await userEvent.click(saveButton);

    expect(updateProjectGroup).toHaveBeenCalledExactlyOnceWith(
      [capableMember],
      { instructions: null },
      "Failed to save project instructions",
    );
    await expect.element(textarea).toHaveValue("");
    await expect.element(saveButton).toBeDisabled();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});
