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
  PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH,
  PROJECT_PINNED_CONTEXT_MAX,
  PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH,
  ProjectId,
  type ProjectPinnedContextEntry,
  type ProjectPinnedContextKind,
} from "@t3tools/contracts";
import { useNavigation, usePreventRemove, type StaticScreenProps } from "@react-navigation/native";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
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
import { useEnvironmentPresentation } from "../../state/presentation";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import {
  canAddProjectPinnedContext,
  hasProjectInstructionsUnsavedChanges,
  resolvePinnedContextListState,
  resolveProjectInstructionsEditorState,
  resolveSettingsProjectInstructionsTarget,
  type ProjectInstructionsDraft,
  type ProjectInstructionsRouteParams,
} from "./projectInstructions.logic";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";

export { resolveProjectInstructionsEditorState };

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
  const target = resolveSettingsProjectInstructionsTarget({
    routeParams: route.params,
    routeProject,
    projectGroups,
    selectedProjectKey,
    selectedTargets,
  });

  if (target.kind === "ready") {
    return (
      <ProjectInstructionsScreen
        key={`${target.project.environmentId}:${target.project.id}`}
        project={target.project}
      />
    );
  }

  return (
    <SettingsScreen title={gt("Instructions")}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {target.kind === "missing-route-project" ? (
          <Text className="px-2 text-base text-foreground-muted">
            <T>This project is not currently available.</T>
          </Text>
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            <T>Choose a project to view and edit its instructions and pinned context.</T>
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function ProjectInstructionsScreen(props: { readonly project: EnvironmentProject }) {
  const { project } = props;
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const keyboardHeight = useKeyboardState((state) => state.height);
  const { presentation } = useEnvironmentPresentation(project.environmentId);
  const environmentLabel = presentation?.entry.target.label ?? null;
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

  const isSaving = savingInstructions || savingContext;
  const hasUnsavedChanges = hasProjectInstructionsUnsavedChanges({
    canEdit,
    instructionsDirty,
    newPinnedContextLabel: newLabel,
    newPinnedContextValue: newValue,
  });
  const preventRemove = hasUnsavedChanges || isSaving;

  usePreventRemove(preventRemove, ({ data }) => {
    if (isSaving) {
      Dialog.alert(
        gt("Saving changes"),
        gt("Wait for your changes to finish saving before leaving."),
      );
      return;
    }
    Dialog.confirm({
      title: gt("Discard changes?"),
      message: gt("Your unsaved changes will be lost."),
      cancelText: gt("Keep editing"),
      confirmText: gt("Discard changes"),
      destructive: true,
      onConfirm: () => {
        navigation.dispatch(data.action);
      },
    });
  });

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
    if (
      label.length === 0 ||
      label.length > PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH ||
      value.length === 0 ||
      value.length > PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH
    ) {
      return;
    }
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

  const canAddContext = canAddProjectPinnedContext({
    canEdit,
    detailsLoaded,
    savingContext,
    label: newLabel,
    value: newValue,
    currentCount: pinnedContext.length,
  });

  const pinnedContextState = resolvePinnedContextListState({
    count: pinnedContext.length,
    dataLoaded: detailsQuery.data !== null,
    isPending: detailsQuery.isPending,
    error: detailsQuery.error,
  });
  const showPinnedContextSection = pinnedContextState !== "error" || canEdit;

  return (
    <SettingsScreen
      title={gt("Instructions")}
      // Native Back pops before removal guards; a bar action lets the guard run first.
      guardBack={preventRemove}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="on-drag"
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18 + keyboardHeight,
        }}
      >
        <View className="flex-row items-center justify-between gap-3 px-2">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="min-w-0 text-lg font-t3-semibold text-foreground" numberOfLines={1}>
              {project.title}
            </Text>
            {environmentLabel ? (
              <Text className="text-sm text-foreground-muted" numberOfLines={1}>
                {environmentLabel}
              </Text>
            ) : null}
            <Text
              className="text-xs text-foreground-tertiary"
              numberOfLines={1}
              ellipsizeMode="middle"
            >
              {project.workspaceRoot}
            </Text>
          </View>
          {detailsQuery.isPending ? (
            <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
          ) : null}
        </View>

        {!canEdit ? (
          <Text className="px-2 text-sm text-foreground-muted">
            <T>This environment connection is read-only.</T>
          </Text>
        ) : null}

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

        {showPinnedContextSection ? (
          <SettingsSection
            title={gt("Pinned context")}
            footer={
              detailsQuery.data !== null
                ? gt("{count} of {max} entries pinned.", {
                    count: pinnedContext.length,
                    max: PROJECT_PINNED_CONTEXT_MAX,
                  })
                : undefined
            }
          >
            {pinnedContextState === "loading" ? (
              <View className="flex-row items-center gap-2.5 p-4">
                <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
                <Text className="text-sm text-foreground-muted">
                  <T>Loading…</T>
                </Text>
              </View>
            ) : pinnedContextState === "empty" ? (
              <View className="p-4">
                <Text className="text-sm text-foreground-muted">
                  <T>No pinned context entries yet.</T>
                </Text>
              </View>
            ) : pinnedContextState === "populated" ? (
              pinnedContext.map((entry) => (
                <ListRowLayout
                  key={entry.id}
                  icon={pinnedContextIcon(entry.kind)}
                  label={entry.label}
                  description={entry.value}
                  descriptionNumberOfLines={3}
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
                        accessibilityState={{
                          disabled: !detailsLoaded || savingContext,
                          busy: savingContext,
                        }}
                        disabled={!detailsLoaded || savingContext}
                        onPress={() => handleRemovePinnedContext(entry)}
                        className="min-h-11 justify-center rounded-full border border-border bg-card px-3.5 py-2 active:opacity-70 disabled:opacity-40"
                      >
                        <Text className="font-t3-medium text-xs text-danger-foreground">
                          <T context="verb, removes pinned context entry">Remove</T>
                        </Text>
                      </Pressable>
                    ) : undefined
                  }
                />
              ))
            ) : null}

            {canEdit ? (
              <View
                className={cn(
                  "gap-3 p-4",
                  pinnedContextState !== "error" && "border-t border-border-subtle",
                )}
              >
                <Text className="text-sm font-t3-medium text-foreground-muted">
                  <T>Add pinned context</T>
                </Text>
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel={gt("Pinned context type")}
                  className="flex-row gap-2.5"
                >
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
                          "min-h-11 flex-row items-center gap-1.5 rounded-full border px-3.5 py-2 disabled:opacity-40",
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
                  maxLength={PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH}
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
                  maxLength={PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH}
                  autoCapitalize={newKind === "url" || newKind === "file" ? "none" : undefined}
                  autoCorrect={newKind === "url" || newKind === "file" ? false : undefined}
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
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}
