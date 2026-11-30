import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { getProjectOrchestratorThread } from "@t3tools/client-runtime/project-orchestrator";
import {
  buildProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { msg } from "gt-react";

import { resolveOrchestratorProjectTarget } from "../components/CommandPalette.logic";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { useComposerDraftStore } from "../composerDraftStore";
import { readLastUsedProjectKey, resolveDefaultProjectRef } from "../hooks/useHandleNewThread";
import { getClientSettings } from "../hooks/useSettings";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects, readThreadShell, readThreadShells } from "../state/entities";
import { readEnvironment } from "../state/environments";
import { defaultProjectFallbackReadyAtom, projectEnvironment } from "../state/projects";
import { serverEnvironment } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";
import { useUiStateStore } from "../uiStateStore";

export async function openProjectOrchestratorThread(
  router: AnyRouter,
  project: {
    readonly environmentId: EnvironmentId;
    readonly id: ProjectId;
    readonly orchestratorThreadId?: ThreadId | null | undefined;
  },
): Promise<boolean> {
  const existing = getProjectOrchestratorThread(readThreadShells(), project);
  if (existing !== null) {
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(existing.environmentId, existing.id)),
    });
    return true;
  }

  if (!readEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope)) {
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Cannot open Orchestrator")),
        description: m(msg("This connection cannot create threads in this environment.")),
      }),
    );
    return false;
  }

  const command = projectEnvironment.ensureOrchestrator;
  const result = await runAtomCommand(
    appAtomRegistry,
    command,
    { environmentId: project.environmentId, input: { projectId: project.id } },
    { label: command.label, reportFailure: false, reportDefect: true },
  );
  if (result._tag === "Success") {
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(scopeThreadRef(project.environmentId, result.value.threadId)),
    });
    return true;
  }
  if (!isAtomCommandInterrupted(result)) {
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: m(msg("Could not open Orchestrator")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      }),
    );
  }
  return false;
}

export async function openContextualProjectOrchestrator(router: AnyRouter): Promise<boolean> {
  const projects = readProjects();
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const drafts = useComposerDraftStore.getState();
  const activeThread = target?.kind === "server" ? readThreadShell(target.threadRef) : null;
  const activeDraft = target
    ? target.kind === "server"
      ? drafts.getDraftThread(target.threadRef)
      : drafts.getDraftSession(target.draftId)
    : null;
  const lastUsedProjectKey = readLastUsedProjectKey();
  const threads = readThreadShells();
  const groupingSettings = selectProjectGroupingSettings(getClientSettings());
  const defaultProjectRef = resolveDefaultProjectRef(
    projects,
    useUiStateStore.getState().projectOrder,
    lastUsedProjectKey,
    appAtomRegistry.get(defaultProjectFallbackReadyAtom(lastUsedProjectKey)),
    groupingSettings,
  );
  const contextualProjectRef = activeThread
    ? { environmentId: activeThread.environmentId, projectId: activeThread.projectId }
    : activeDraft?.projectId
      ? { environmentId: activeDraft.environmentId, projectId: activeDraft.projectId }
      : defaultProjectRef;

  const projectGroups = buildProjectGroups({
    projects,
    settings: groupingSettings,
  });
  const project = resolveOrchestratorProjectTarget({
    projects,
    projectGroups,
    contextualProjectRef,
    supportsOrchestration: (environmentId) =>
      appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment
        .capabilities.projectOrchestration === true,
    hasActiveOrchestrator: (candidate) => getProjectOrchestratorThread(threads, candidate) !== null,
    isEnvironmentConnected: (environmentId) =>
      readEnvironment(environmentId)?.connection.phase === "connected",
  });
  if (project === null) return false;
  return openProjectOrchestratorThread(router, project);
}
