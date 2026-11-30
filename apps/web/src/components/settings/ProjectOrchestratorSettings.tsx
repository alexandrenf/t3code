import {
  AuthOrchestrationOperateScope,
  PROJECT_INSTRUCTIONS_MAX_LENGTH,
  PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH,
  PROJECT_PINNED_CONTEXT_MAX,
  PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH,
  type ProjectPinnedContextEntry,
  type ProjectPinnedContextKind,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  CircleAlertIcon,
  FileTextIcon,
  GlobeIcon,
  PlusIcon,
  StickyNoteIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { checkProjectAccess, reportProjectFailure } from "../../hooks/useProjectGroupUpdate";
import { randomUUID } from "../../lib/utils";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useServerConfigs } from "../../state/entities";
import { useEnvironments } from "../../state/environments";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const PINNED_CONTEXT_KIND_LABELS: Record<ProjectPinnedContextKind, string> = {
  file: msg("File", { $context: "pinned project context kind" }),
  note: msg("Note", { $context: "pinned project context kind" }),
  url: msg("URL", { $context: "pinned project context kind" }),
};

function isPinnedContextKind(value: unknown): value is ProjectPinnedContextKind {
  return value === "file" || value === "note" || value === "url";
}

function PinnedContextKindIcon({ kind }: { readonly kind: ProjectPinnedContextKind }) {
  switch (kind) {
    case "file":
      return <FileTextIcon aria-hidden className="size-3 shrink-0" />;
    case "url":
      return <GlobeIcon aria-hidden className="size-3 shrink-0" />;
    case "note":
      return <StickyNoteIcon aria-hidden className="size-3 shrink-0" />;
  }
}

export function ProjectOrchestratorSettings({
  members,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const gt = useGT();
  const serverConfigs = useServerConfigs();

  const orchestrationMembers = members.filter((member) => {
    if (member.isScratch) return false;
    const config = serverConfigs.get(member.environmentId);
    return (
      config === undefined ||
      config.environment.capabilities.projectOrchestration === true ||
      member.orchestratorThreadId != null
    );
  });

  if (orchestrationMembers.length === 0) return null;

  const showCheckoutHeader = orchestrationMembers.length > 1;
  return (
    <SettingsSection id="project-orchestrator" title={gt("Project Orchestrator & Instructions")}>
      {orchestrationMembers.map((member) => (
        <CheckoutOrchestratorSettings
          key={member.physicalProjectKey}
          member={member}
          showCheckoutHeader={showCheckoutHeader}
        />
      ))}
    </SettingsSection>
  );
}

function CheckoutOrchestratorSettings({
  member,
  showCheckoutHeader,
}: {
  readonly member: SidebarProjectGroupMember;
  readonly showCheckoutHeader: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const environmentId = member.environmentId;
  const { environments } = useEnvironments();
  const serverConfigs = useServerConfigs();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const isConnected = environment?.connection.phase === "connected";
  const hasOperateScope = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const supportsOrchestration =
    serverConfigs.get(environmentId)?.environment.capabilities.projectOrchestration === true;

  const detailsQuery = useEnvironmentQuery(
    isConnected
      ? projectEnvironment.details({
          environmentId,
          input: { projectId: member.id },
        })
      : null,
  );
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });

  const detailsLoaded =
    detailsQuery.data !== null && !detailsQuery.isPending && detailsQuery.error === null;
  const canEdit = hasOperateScope && isConnected && supportsOrchestration && detailsLoaded;
  const serverInstructions = detailsQuery.data?.instructions ?? "";
  const pinnedContext = detailsQuery.data?.pinnedContext ?? [];

  const [instructionsDraft, setInstructionsDraft] = useState<{
    readonly serverValue: string;
    readonly serverUpdatedAt: number;
    readonly value: string;
    readonly savedValue?: string | undefined;
  } | null>(null);
  if (
    instructionsDraft !== null &&
    (instructionsDraft.serverValue !== serverInstructions ||
      (instructionsDraft.savedValue !== undefined &&
        instructionsDraft.serverUpdatedAt !== detailsQuery.dataUpdatedAt))
  ) {
    setInstructionsDraft(null);
  }
  const instructionsValue = instructionsDraft?.value ?? serverInstructions;
  const baselineInstructions = instructionsDraft?.savedValue ?? serverInstructions;
  const isInstructionsDirty = instructionsValue !== baselineInstructions;
  const isInstructionsOverLimit = instructionsValue.length > PROJECT_INSTRUCTIONS_MAX_LENGTH;

  const [isSavingInstructions, setIsSavingInstructions] = useState(false);
  const [isSavingPinned, setIsSavingPinned] = useState(false);
  const [newKind, setNewKind] = useState<ProjectPinnedContextKind>("note");
  const [newLabel, setNewLabel] = useState("");
  const [newValue, setNewValue] = useState("");

  const handleSaveInstructions = async () => {
    if (!canEdit || isSavingInstructions || !isInstructionsDirty || isInstructionsOverLimit) {
      return;
    }
    const failureTitle = gt("Failed to save project instructions");
    if (checkProjectAccess([member], failureTitle)) return;
    setIsSavingInstructions(true);
    const normalized = instructionsValue.trim().length === 0 ? null : instructionsValue;
    const savedValue = normalized ?? "";
    const result = await updateProject({
      environmentId,
      input: { projectId: member.id, instructions: normalized },
    });
    setIsSavingInstructions(false);
    if (result._tag === "Failure") {
      reportProjectFailure(failureTitle, result);
      detailsQuery.refresh();
      return;
    }
    // Hold the saved value until the refresh settles so the textarea never flashes stale text.
    if (savedValue === serverInstructions) {
      setInstructionsDraft(null);
    } else {
      setInstructionsDraft({
        serverValue: serverInstructions,
        serverUpdatedAt: detailsQuery.dataUpdatedAt,
        value: savedValue,
        savedValue,
      });
    }
    detailsQuery.refresh();
    toastManager.add({
      type: "success",
      title: gt("Project instructions saved"),
    });
  };

  const trimmedLabel = newLabel.trim();
  const trimmedValue = newValue.trim();
  const canAddPinned =
    canEdit &&
    !isSavingPinned &&
    pinnedContext.length < PROJECT_PINNED_CONTEXT_MAX &&
    trimmedLabel.length > 0 &&
    trimmedLabel.length <= PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH &&
    trimmedValue.length > 0 &&
    trimmedValue.length <= PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH;

  const handleAddPinnedContext = async () => {
    if (!canAddPinned) return;
    const failureTitle = gt("Failed to add pinned context");
    if (checkProjectAccess([member], failureTitle)) return;
    const entry: ProjectPinnedContextEntry = {
      id: randomUUID(),
      kind: newKind,
      label: trimmedLabel,
      value: trimmedValue,
      addedAt: new Date().toISOString(),
    };
    setIsSavingPinned(true);
    const result = await updateProject({
      environmentId,
      input: { projectId: member.id, pinnedContext: [...pinnedContext, entry] },
    });
    setIsSavingPinned(false);
    if (result._tag === "Failure") {
      reportProjectFailure(failureTitle, result);
      detailsQuery.refresh();
      return;
    }
    setNewLabel("");
    setNewValue("");
    detailsQuery.refresh();
  };

  const handleRemovePinnedContext = async (entryId: string) => {
    if (!canEdit || isSavingPinned) return;
    const failureTitle = gt("Failed to remove pinned context");
    if (checkProjectAccess([member], failureTitle)) return;
    setIsSavingPinned(true);
    const result = await updateProject({
      environmentId,
      input: {
        projectId: member.id,
        pinnedContext: pinnedContext.filter((entry) => entry.id !== entryId),
      },
    });
    setIsSavingPinned(false);
    if (result._tag === "Failure") {
      reportProjectFailure(failureTitle, result);
    }
    detailsQuery.refresh();
  };

  const content = (
    <>
      {!isConnected ? (
        <p className="px-3 py-2 text-xs text-muted-foreground sm:px-4">
          <T>Connect this environment to view or edit its instructions and pinned context.</T>
        </p>
      ) : detailsQuery.error !== null ? (
        <div className="px-3 py-3 sm:px-4">
          <Alert variant="error">
            <CircleAlertIcon aria-hidden />
            <AlertTitle>
              <T>Could not load project instructions and pinned context</T>
            </AlertTitle>
            <AlertDescription>{detailsQuery.error}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={detailsQuery.isPending}
                onClick={() => detailsQuery.refresh()}
              >
                <T>Retry</T>
              </Button>
            </AlertAction>
          </Alert>
        </div>
      ) : null}
      <SettingsRow
        title={gt("Instructions")}
        description={gt(
          "Shared guidance injected into the Project Orchestrator and its managed workers.",
        )}
      >
        <div className="flex flex-col gap-2 pt-1 pb-2">
          <Textarea
            size="sm"
            rows={5}
            aria-label={gt("Project instructions")}
            placeholder={gt("Add architecture notes, conventions, or coordination rules…")}
            disabled={!canEdit || isSavingInstructions}
            maxLength={PROJECT_INSTRUCTIONS_MAX_LENGTH}
            value={instructionsValue}
            onChange={(event) =>
              setInstructionsDraft({
                serverValue: serverInstructions,
                serverUpdatedAt: detailsQuery.dataUpdatedAt,
                value: event.target.value,
              })
            }
          />
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {gt("{count} / {max} characters", {
                count: instructionsValue.length,
                max: PROJECT_INSTRUCTIONS_MAX_LENGTH,
              })}
            </span>
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={
                !canEdit || isSavingInstructions || !isInstructionsDirty || isInstructionsOverLimit
              }
              onClick={() => void handleSaveInstructions()}
            >
              {isSavingInstructions ? <T>Saving…</T> : <T>Save instructions</T>}
            </Button>
          </div>
        </div>
      </SettingsRow>
      <SettingsRow
        title={gt("Pinned context")}
        description={gt(
          "Files, notes, or URLs always surfaced to the Project Orchestrator ({count} / {max}).",
          {
            count: pinnedContext.length,
            max: PROJECT_PINNED_CONTEXT_MAX,
          },
        )}
      >
        <div className="flex flex-col gap-3 pt-1 pb-2">
          {pinnedContext.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {pinnedContext.map((entry) => (
                <li
                  key={entry.id}
                  className="flex items-start justify-between gap-2 rounded-md border border-border/70 bg-background/60 px-3 py-2 text-xs"
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Badge variant="secondary" size="sm">
                        <PinnedContextKindIcon kind={entry.kind} />
                        {messages(PINNED_CONTEXT_KIND_LABELS[entry.kind])}
                      </Badge>
                      <span className="min-w-0 truncate font-medium text-foreground">
                        {entry.label}
                      </span>
                    </div>
                    <p className="break-words text-muted-foreground">{entry.value}</p>
                  </div>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    disabled={!canEdit || isSavingPinned}
                    aria-label={gt("Remove pinned context {label}", { label: entry.label })}
                    onClick={() => void handleRemovePinnedContext(entry.id)}
                  >
                    <Trash2Icon aria-hidden />
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>No pinned context entries yet.</T>
            </p>
          )}
          <div className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/20 p-2.5">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="w-full shrink-0 sm:w-36">
                <Select
                  value={newKind}
                  disabled={!canEdit || isSavingPinned}
                  onValueChange={(value) => {
                    if (isPinnedContextKind(value)) setNewKind(value);
                  }}
                >
                  <SelectTrigger size="sm" aria-label={gt("Pinned context kind")}>
                    <SelectValue>{messages(PINNED_CONTEXT_KIND_LABELS[newKind])}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    <SelectItem hideIndicator value="note">
                      {messages(PINNED_CONTEXT_KIND_LABELS.note)}
                    </SelectItem>
                    <SelectItem hideIndicator value="file">
                      {messages(PINNED_CONTEXT_KIND_LABELS.file)}
                    </SelectItem>
                    <SelectItem hideIndicator value="url">
                      {messages(PINNED_CONTEXT_KIND_LABELS.url)}
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
              <Input
                size="sm"
                className="flex-1"
                aria-label={gt("Pinned context label")}
                placeholder={gt("Label (e.g. Architecture doc)")}
                disabled={!canEdit || isSavingPinned}
                maxLength={PROJECT_PINNED_CONTEXT_LABEL_MAX_LENGTH}
                value={newLabel}
                onChange={(event) => setNewLabel(event.target.value)}
              />
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-start">
              {newKind === "note" ? (
                <Textarea
                  size="sm"
                  rows={2}
                  className="flex-1"
                  aria-label={gt("Pinned context value")}
                  placeholder={gt("Note content…")}
                  disabled={!canEdit || isSavingPinned}
                  maxLength={PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH}
                  value={newValue}
                  onChange={(event) => setNewValue(event.target.value)}
                />
              ) : (
                <Input
                  size="sm"
                  className="flex-1"
                  aria-label={gt("Pinned context value")}
                  placeholder={
                    newKind === "file"
                      ? gt("Relative or absolute file path…")
                      : gt("https://example.com/spec")
                  }
                  disabled={!canEdit || isSavingPinned}
                  maxLength={PROJECT_PINNED_CONTEXT_VALUE_MAX_LENGTH}
                  value={newValue}
                  onChange={(event) => setNewValue(event.target.value)}
                />
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!canAddPinned}
                onClick={() => void handleAddPinnedContext()}
              >
                <PlusIcon aria-hidden />
                <T>Add</T>
              </Button>
            </div>
          </div>
        </div>
      </SettingsRow>
    </>
  );

  if (!showCheckoutHeader) return content;

  return (
    <div
      data-testid={`project-orchestrator-checkout-${member.physicalProjectKey}`}
      className="*:not-first:border-t *:not-first:border-border/50 [&>[data-slot=settings-row]]:rounded-none"
    >
      <SettingsRow
        title={
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 truncate">{member.environmentLabel ?? gt("Environment")}</span>
            {!isConnected ? (
              <Badge size="sm" variant="outline">
                <T>Offline</T>
              </Badge>
            ) : null}
          </span>
        }
        description={member.workspaceRoot}
      />
      {content}
    </div>
  );
}
