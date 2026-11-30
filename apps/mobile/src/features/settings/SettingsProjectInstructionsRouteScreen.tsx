import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  PROJECT_INSTRUCTIONS_MAX_LENGTH,
  PROJECT_PINNED_CONTEXT_MAX,
  ProjectId,
  type ProjectPinnedContextEntry,
  type ProjectPinnedContextKind,
} from "@t3tools/contracts";
import type { StaticScreenProps } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { uuidv4 } from "../../lib/uuid";
import { useProject } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

type ProjectInstructionsRouteParams =
  | {
      readonly environmentId?: string;
      readonly projectId?: string;
    }
  | undefined;

const PINNED_CONTEXT_KINDS: ReadonlyArray<ProjectPinnedContextKind> = ["note", "file", "url"];

function pinnedContextIcon(kind: ProjectPinnedContextKind): AppSymbolName {
  switch (kind) {
    case "file":
      return "doc.text";
    case "url":
      return "globe";
    case "note":
      return "text.alignleft";
  }
}

export function SettingsProjectInstructionsRouteScreen({
  route,
}: StaticScreenProps<ProjectInstructionsRouteParams>) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const paramEnvId = route.params?.environmentId;
  const paramProjectId = route.params?.projectId;
  const routeProject = useProject(
    paramEnvId && paramProjectId
      ? {
          environmentId: EnvironmentId.make(paramEnvId),
          projectId: ProjectId.make(paramProjectId),
        }
      : null,
  );
  const { selectedTargets, projectGroups, selectedProjectKey } = useSettingsEnvironmentFilter();
  const fallbackProject = (() => {
    if (routeProject !== null) return routeProject;
    const group = projectGroups.find((entry) => entry.key === selectedProjectKey);
    const selectedEnvironmentIds = new Set(selectedTargets.map((entry) => entry.environmentId));
    return (
      group?.members
        .map((entry) => entry.project)
        .find((project) => selectedEnvironmentIds.has(project.environmentId)) ?? null
    );
  })();

  return (
    <SettingsScreen title={gt("Instructions")}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {fallbackProject === null ? (
          <Text className="px-2 text-base text-foreground-muted">
            <T>Choose a project to view and edit its instructions and pinned context.</T>
          </Text>
        ) : (
          <ProjectInstructionsContent
            key={`${fallbackProject.environmentId}:${fallbackProject.id}`}
            project={fallbackProject}
          />
        )}
      </ScrollView>
    </SettingsScreen>
  );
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

function ProjectInstructionsContent(props: { readonly project: EnvironmentProject }) {
  const { project } = props;
  const gt = useGT();
  const canEdit = useEnvironmentScope(project.environmentId, AuthOrchestrationOperateScope);
  const detailsQuery = useEnvironmentQuery(
    projectEnvironment.details({
      environmentId: project.environmentId,
      input: { projectId: project.id },
    }),
  );
  const updateProject = useAtomCommand(projectEnvironment.update, { reportFailure: false });
  const pinnedContext: ReadonlyArray<ProjectPinnedContextEntry> =
    detailsQuery.data?.pinnedContext ?? [];

  const [draftInstructions, setDraftInstructions] = useState<ProjectInstructionsDraft | null>(null);
  const [savingInstructions, setSavingInstructions] = useState(false);
  const [savingContext, setSavingContext] = useState(false);
  const [newKind, setNewKind] = useState<ProjectPinnedContextKind>("note");
  const [newLabel, setNewLabel] = useState("");
  const [newValue, setNewValue] = useState("");

  const {
    detailsLoaded,
    serverInstructions,
    activeDraft,
    displayedInstructions,
    instructionsDirty,
  } = resolveProjectInstructionsEditorState({
    data: detailsQuery.data,
    isPending: detailsQuery.isPending,
    error: detailsQuery.error,
    draft: draftInstructions,
  });
  if (draftInstructions !== null && activeDraft === null) {
    setDraftInstructions(null);
  }

  const kindLabel = (kind: ProjectPinnedContextKind): string => {
    switch (kind) {
      case "file":
        return gt("File", { $context: "pinned context entry kind" });
      case "url":
        return gt("URL", { $context: "pinned context entry kind" });
      case "note":
        return gt("Note", { $context: "pinned context entry kind" });
    }
  };

  const valuePlaceholder = (kind: ProjectPinnedContextKind): string => {
    switch (kind) {
      case "file":
        return gt("Relative path, e.g. docs/architecture.md");
      case "url":
        return gt("https://example.com/spec");
      case "note":
        return gt("Context note shared with agents…");
    }
  };

  const handleSaveInstructions = async () => {
    if (!canEdit || !detailsLoaded || savingInstructions || !instructionsDirty) return;
    setSavingInstructions(true);
    const trimmed = displayedInstructions.trim();
    const savedValue = trimmed.length === 0 ? "" : trimmed;
    const result = await updateProject({
      environmentId: project.environmentId,
      input: {
        projectId: project.id,
        instructions: trimmed.length === 0 ? null : trimmed,
      },
    });
    setSavingInstructions(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          gt("Failed to save instructions"),
          error instanceof Error
            ? (errorDisplayMessage(error, m) ?? error.message)
            : gt("An error occurred."),
        );
      }
      return;
    }
    setDraftInstructions({ serverValue: serverInstructions, value: savedValue, saved: true });
    detailsQuery.refresh();
  };

  const savePinnedContext = async (
    nextEntries: ReadonlyArray<ProjectPinnedContextEntry>,
    failureTitle: string,
  ): Promise<boolean> => {
    setSavingContext(true);
    const result = await updateProject({
      environmentId: project.environmentId,
      input: {
        projectId: project.id,
        pinnedContext: nextEntries,
      },
    });
    setSavingContext(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          failureTitle,
          error instanceof Error
            ? (errorDisplayMessage(error, m) ?? error.message)
            : gt("An error occurred."),
        );
      }
      return false;
    }
    detailsQuery.refresh();
    return true;
  };

  const handleAddPinnedContext = async () => {
    if (!canEdit || !detailsLoaded || savingContext) return;
    const label = newLabel.trim();
    const value = newValue.trim();
    if (label.length === 0 || value.length === 0) return;
    if (pinnedContext.length >= PROJECT_PINNED_CONTEXT_MAX) {
      Dialog.alert(
        gt("Too many pinned items"),
        gt("A project can have up to {max} pinned context entries.", {
          max: PROJECT_PINNED_CONTEXT_MAX,
        }),
      );
      return;
    }
    const entry: ProjectPinnedContextEntry = {
      id: uuidv4(),
      kind: newKind,
      label,
      value,
      addedAt: new Date().toISOString(),
    };
    const ok = await savePinnedContext(
      [...pinnedContext, entry],
      gt("Failed to add pinned context"),
    );
    if (ok) {
      setNewLabel("");
      setNewValue("");
    }
  };

  const handleRemovePinnedContext = (entry: ProjectPinnedContextEntry) => {
    if (!canEdit || !detailsLoaded || savingContext) return;
    Dialog.confirm({
      title: gt("Remove pinned context?"),
      message: gt("Remove “{label}” from this project's pinned context?", { label: entry.label }),
      confirmText: gt("Remove", { $context: "verb, removes pinned context entry" }),
      destructive: true,
      onConfirm: () => {
        void savePinnedContext(
          pinnedContext.filter((candidate) => candidate.id !== entry.id),
          gt("Failed to remove pinned context"),
        );
      },
    });
  };

  const canAddContext =
    canEdit &&
    detailsLoaded &&
    !savingContext &&
    newLabel.trim().length > 0 &&
    newValue.trim().length > 0 &&
    pinnedContext.length < PROJECT_PINNED_CONTEXT_MAX;

  return (
    <>
      <View className="flex-row items-center justify-between px-2">
        <Text className="text-lg font-t3-semibold text-foreground" numberOfLines={1}>
          {project.title}
        </Text>
        {detailsQuery.isPending ? (
          <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
        ) : null}
      </View>

      {detailsQuery.error !== null ? (
        <View className="gap-3 rounded-2xl border border-danger-border bg-danger p-4">
          <Text accessibilityRole="alert" className="text-sm text-danger-foreground">
            {detailsQuery.error}
          </Text>
          <View className="self-start">
            <Button
              label={gt("Retry")}
              tone="secondary"
              size="compact"
              disabled={detailsQuery.isPending}
              onPress={detailsQuery.refresh}
            />
          </View>
        </View>
      ) : null}

      <SettingsSection
        title={gt("Project instructions")}
        footer={gt(
          "Shared with the Project Orchestrator and workers in this project. Up to {max} characters.",
          { max: PROJECT_INSTRUCTIONS_MAX_LENGTH },
        )}
      >
        <View className="gap-3 p-4">
          <AppTextInput
            accessibilityLabel={gt("Project instructions")}
            multiline
            textAlignVertical="top"
            maxLength={PROJECT_INSTRUCTIONS_MAX_LENGTH}
            editable={canEdit && detailsLoaded && !savingInstructions}
            placeholder={gt("Describe architecture conventions, goals, or constraints…")}
            value={displayedInstructions}
            onChangeText={(value) =>
              setDraftInstructions({ serverValue: serverInstructions, value })
            }
            className="min-h-36 rounded-xl border border-border bg-input p-3 text-base text-foreground"
          />
          <View className="flex-row items-center justify-between gap-3">
            <Text className="text-xs tabular-nums text-foreground-muted">
              <T>
                <Var>{displayedInstructions.length}</Var> /{" "}
                <Var>{PROJECT_INSTRUCTIONS_MAX_LENGTH}</Var>
              </T>
            </Text>
            <Button
              label={savingInstructions ? gt("Saving…") : gt("Save")}
              tone={instructionsDirty ? "primary" : "secondary"}
              disabled={!canEdit || !detailsLoaded || savingInstructions || !instructionsDirty}
              onPress={() => void handleSaveInstructions()}
            />
          </View>
        </View>
      </SettingsSection>

      <SettingsSection
        title={gt("Pinned context")}
        footer={gt("{count} of {max} entries pinned.", {
          count: pinnedContext.length,
          max: PROJECT_PINNED_CONTEXT_MAX,
        })}
      >
        {pinnedContext.length === 0 ? (
          <View className="p-4">
            <Text className="text-sm text-foreground-muted">
              <T>No pinned context entries yet.</T>
            </Text>
          </View>
        ) : (
          pinnedContext.map((entry) => (
            <ListRowLayout
              key={entry.id}
              icon={pinnedContextIcon(entry.kind)}
              label={entry.label}
              description={entry.value}
              meta={
                <Text textRole="footnote" className="text-foreground-tertiary">
                  {kindLabel(entry.kind)}
                </Text>
              }
              accessory={
                canEdit ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt("Remove {label}", { label: entry.label })}
                    disabled={!detailsLoaded || savingContext}
                    onPress={() => handleRemovePinnedContext(entry)}
                    className="rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70 disabled:opacity-40"
                  >
                    <Text className="font-t3-medium text-xs text-danger-foreground">
                      <T context="verb, removes pinned context entry">Remove</T>
                    </Text>
                  </Pressable>
                ) : undefined
              }
            />
          ))
        )}

        {canEdit ? (
          <View className="gap-3 border-t border-border-subtle p-4">
            <Text className="text-sm font-t3-medium text-foreground-muted">
              <T>Add pinned context</T>
            </Text>
            <View className="flex-row gap-2">
              {PINNED_CONTEXT_KINDS.map((kind) => {
                const selected = newKind === kind;
                return (
                  <Pressable
                    key={kind}
                    accessibilityRole="radio"
                    accessibilityState={{
                      checked: selected,
                      disabled: !detailsLoaded || savingContext,
                    }}
                    disabled={!detailsLoaded || savingContext}
                    onPress={() => setNewKind(kind)}
                    className={cn(
                      "flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 disabled:opacity-40",
                      selected ? "border-primary bg-primary/10" : "border-border bg-card",
                    )}
                  >
                    <SymbolView
                      name={pinnedContextIcon(kind)}
                      size={12}
                      tintColorClassName={
                        selected ? "accent-foreground" : "accent-foreground-muted"
                      }
                      type="monochrome"
                    />
                    <Text
                      className={cn(
                        "text-xs font-t3-medium",
                        selected ? "text-foreground" : "text-foreground-muted",
                      )}
                    >
                      {kindLabel(kind)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <AppTextInput
              accessibilityLabel={gt("Pinned context label")}
              placeholder={gt("Label")}
              value={newLabel}
              onChangeText={setNewLabel}
              editable={detailsLoaded && !savingContext}
              className="min-h-11 rounded-xl border border-border bg-input px-3 text-base text-foreground"
            />
            <AppTextInput
              accessibilityLabel={gt("Pinned context value")}
              placeholder={valuePlaceholder(newKind)}
              multiline={newKind === "note"}
              textAlignVertical={newKind === "note" ? "top" : "center"}
              value={newValue}
              onChangeText={setNewValue}
              editable={detailsLoaded && !savingContext}
              className={cn(
                "rounded-xl border border-border bg-input px-3 py-2.5 text-base text-foreground",
                newKind === "note" ? "min-h-24" : "min-h-11",
              )}
            />
            <Button
              label={savingContext ? gt("Adding…") : gt("Add pinned context")}
              tone={canAddContext ? "primary" : "secondary"}
              disabled={!canAddContext}
              onPress={() => void handleAddPinnedContext()}
            />
          </View>
        ) : null}
      </SettingsSection>
    </>
  );
}
