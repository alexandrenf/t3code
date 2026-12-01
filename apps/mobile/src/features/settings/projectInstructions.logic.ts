import type { ProjectGroup } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH,
  PROJECT_PINNED_CONTEXT_MAX,
  PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH,
  type EnvironmentId,
} from "@t3tools/contracts";

export type ProjectInstructionsRouteParams =
  | {
      readonly environmentId?: string;
      readonly projectId?: string;
    }
  | undefined;

export interface ProjectOrchestrationTarget {
  readonly environmentId: EnvironmentId;
  readonly serverConfig: {
    readonly environment: {
      readonly capabilities: {
        readonly projectOrchestration?: boolean;
      };
    };
  };
}

export function resolveProjectOverviewInstructionsMembers(input: {
  readonly members: readonly EnvironmentProject[];
  readonly connectedTargets: readonly ProjectOrchestrationTarget[];
}): EnvironmentProject[] {
  const capableEnvironmentIds = new Set(
    input.connectedTargets
      .filter((entry) => entry.serverConfig.environment.capabilities.projectOrchestration === true)
      .map((entry) => entry.environmentId),
  );
  return input.members.filter(
    (member) => member.isScratch !== true && capableEnvironmentIds.has(member.environmentId),
  );
}

export function resolveSettingsProjectInstructionsTarget(input: {
  readonly routeParams: ProjectInstructionsRouteParams;
  readonly routeProject: EnvironmentProject | null;
  readonly projectGroups: readonly ProjectGroup[];
  readonly selectedProjectKey: string | null;
  readonly selectedTargets: readonly ProjectOrchestrationTarget[];
}):
  | { readonly kind: "ready"; readonly project: EnvironmentProject }
  | { readonly kind: "missing-route-project" }
  | { readonly kind: "no-project" } {
  const hasExplicitRouteParams =
    input.routeParams?.environmentId !== undefined || input.routeParams?.projectId !== undefined;
  if (hasExplicitRouteParams) {
    return input.routeProject !== null
      ? { kind: "ready", project: input.routeProject }
      : { kind: "missing-route-project" };
  }
  const group = input.projectGroups.find((entry) => entry.key === input.selectedProjectKey);
  const capableEnvironmentIds = new Set(
    input.selectedTargets
      .filter((entry) => entry.serverConfig.environment.capabilities.projectOrchestration === true)
      .map((entry) => entry.environmentId),
  );
  const fallbackProject =
    group?.members
      .map((entry) => entry.project)
      .find(
        (project) => project.isScratch !== true && capableEnvironmentIds.has(project.environmentId),
      ) ?? null;
  return fallbackProject !== null
    ? { kind: "ready", project: fallbackProject }
    : { kind: "no-project" };
}

export function canAddProjectPinnedContext(input: {
  readonly canEdit: boolean;
  readonly detailsLoaded: boolean;
  readonly savingContext: boolean;
  readonly label: string;
  readonly value: string;
  readonly currentCount: number;
}): boolean {
  const label = input.label.trim();
  const value = input.value.trim();
  return (
    input.canEdit &&
    input.detailsLoaded &&
    !input.savingContext &&
    label.length > 0 &&
    label.length <= PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH &&
    value.length > 0 &&
    value.length <= PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH &&
    input.currentCount < PROJECT_PINNED_CONTEXT_MAX
  );
}

export function hasProjectInstructionsUnsavedChanges(input: {
  readonly canEdit: boolean;
  readonly instructionsDirty: boolean;
  readonly newPinnedContextLabel: string;
  readonly newPinnedContextValue: string;
}): boolean {
  if (!input.canEdit) return false;
  return (
    input.instructionsDirty ||
    input.newPinnedContextLabel.trim().length > 0 ||
    input.newPinnedContextValue.trim().length > 0
  );
}

export type PinnedContextListState = "loading" | "error" | "empty" | "populated";

export function resolvePinnedContextListState(input: {
  readonly count: number;
  readonly dataLoaded: boolean;
  readonly isPending: boolean;
  readonly error: string | null;
}): PinnedContextListState {
  if (input.count > 0) return "populated";
  if (input.isPending && !input.dataLoaded) return "loading";
  if (input.error !== null) return "error";
  return input.dataLoaded ? "empty" : "loading";
}

export interface ProjectInstructionsDraft {
  readonly serverValue: string;
  readonly value: string;
  readonly saved?: boolean;
}

export function resolveProjectInstructionsEditorState(input: {
  readonly data: { readonly instructions?: string | null } | null;
  readonly isPending: boolean;
  readonly error: string | null;
  readonly draft: ProjectInstructionsDraft | null;
}) {
  const detailsLoaded = input.data !== null && !input.isPending && input.error === null;
  const serverInstructions = input.data?.instructions ?? "";
  const activeDraft =
    input.draft !== null && input.draft.serverValue === serverInstructions ? input.draft : null;
  const displayedInstructions = activeDraft?.value ?? serverInstructions;
  const instructionsDirty =
    activeDraft !== null &&
    activeDraft.saved !== true &&
    activeDraft.value.trim() !== serverInstructions.trim();
  return {
    detailsLoaded,
    serverInstructions,
    activeDraft,
    displayedInstructions,
    instructionsDirty,
  };
}
