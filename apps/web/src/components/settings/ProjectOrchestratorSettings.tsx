import {
  PROJECT_INSTRUCTIONS_MAX_LENGTH,
  PROJECT_PINNED_CONTEXT_MAX,
  type ProjectPinnedContextEntry,
  type ProjectPinnedContextKind,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { FileTextIcon, GlobeIcon, PlusIcon, StickyNoteIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useProjectGroupUpdate } from "../../hooks/useProjectGroupUpdate";
import { randomUUID } from "../../lib/utils";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useServerConfigs } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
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
  canEditGroup,
}: {
  readonly members: ReadonlyArray<SidebarProjectGroupMember>;
  readonly canEditGroup: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const serverConfigs = useServerConfigs();
  const { updateProjectGroup } = useProjectGroupUpdate();

  const nonScratchMembers = members.filter((member) => !member.isScratch);
  const capableMember =
    nonScratchMembers.find(
      (member) =>
        serverConfigs.get(member.environmentId)?.environment.capabilities.projectOrchestration ===
        true,
    ) ??
    nonScratchMembers.find((member) => member.orchestratorThreadId != null) ??
    nonScratchMembers[0] ??
    null;

  const primaryConfig = capableMember ? serverConfigs.get(capableMember.environmentId) : undefined;
  const shouldRender =
    capableMember !== null &&
    (primaryConfig === undefined ||
      primaryConfig.environment.capabilities.projectOrchestration === true ||
      capableMember.orchestratorThreadId != null);

  const detailsQuery = useEnvironmentQuery(
    shouldRender
      ? projectEnvironment.details({
          environmentId: capableMember.environmentId,
          input: { projectId: capableMember.id },
        })
      : null,
  );

  const serverInstructions = detailsQuery.data?.instructions ?? "";
  const pinnedContext = detailsQuery.data?.pinnedContext ?? [];

  const [instructionsDraft, setInstructionsDraft] = useState<{
    readonly serverValue: string;
    readonly value: string;
  } | null>(null);
  if (instructionsDraft !== null && instructionsDraft.serverValue !== serverInstructions) {
    setInstructionsDraft(null);
  }
  const instructionsValue = instructionsDraft?.value ?? serverInstructions;
  const isInstructionsDirty = instructionsValue !== serverInstructions;
  const isInstructionsOverLimit = instructionsValue.length > PROJECT_INSTRUCTIONS_MAX_LENGTH;

  const [isSavingInstructions, setIsSavingInstructions] = useState(false);
  const [isSavingPinned, setIsSavingPinned] = useState(false);
  const [newKind, setNewKind] = useState<ProjectPinnedContextKind>("note");
  const [newLabel, setNewLabel] = useState("");
  const [newValue, setNewValue] = useState("");

  if (!shouldRender) return null;

  const handleSaveInstructions = async () => {
    if (!canEditGroup || isSavingInstructions || !isInstructionsDirty || isInstructionsOverLimit) {
      return;
    }
    setIsSavingInstructions(true);
    const normalized = instructionsValue.trim().length === 0 ? null : instructionsValue;
    const result = await updateProjectGroup(
      nonScratchMembers,
      { instructions: normalized },
      gt("Failed to save project instructions"),
    );
    setIsSavingInstructions(false);
    if (result._tag === "Success") {
      detailsQuery.refresh();
      toastManager.add({
        type: "success",
        title: gt("Project instructions saved"),
      });
    }
  };

  const canAddPinned =
    canEditGroup &&
    !isSavingPinned &&
    !detailsQuery.isPending &&
    pinnedContext.length < PROJECT_PINNED_CONTEXT_MAX &&
    newLabel.trim().length > 0 &&
    newValue.trim().length > 0;

  const handleAddPinnedContext = async () => {
    if (!canAddPinned) return;
    const entry: ProjectPinnedContextEntry = {
      id: randomUUID(),
      kind: newKind,
      label: newLabel.trim(),
      value: newValue.trim(),
      addedAt: new Date().toISOString(),
    };
    setIsSavingPinned(true);
    const result = await updateProjectGroup(
      nonScratchMembers,
      { pinnedContext: [...pinnedContext, entry] },
      gt("Failed to add pinned context"),
    );
    setIsSavingPinned(false);
    if (result._tag === "Success") {
      setNewLabel("");
      setNewValue("");
      detailsQuery.refresh();
    }
  };

  const handleRemovePinnedContext = async (entryId: string) => {
    if (!canEditGroup || isSavingPinned) return;
    setIsSavingPinned(true);
    const result = await updateProjectGroup(
      nonScratchMembers,
      { pinnedContext: pinnedContext.filter((entry) => entry.id !== entryId) },
      gt("Failed to remove pinned context"),
    );
    setIsSavingPinned(false);
    if (result._tag === "Success") {
      detailsQuery.refresh();
    }
  };

  return (
    <SettingsSection id="project-orchestrator" title={gt("Project Orchestrator & Instructions")}>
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
            disabled={!canEditGroup || isSavingInstructions || detailsQuery.isPending}
            maxLength={PROJECT_INSTRUCTIONS_MAX_LENGTH}
            value={instructionsValue}
            onChange={(event) =>
              setInstructionsDraft({
                serverValue: serverInstructions,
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
                !canEditGroup ||
                isSavingInstructions ||
                !isInstructionsDirty ||
                isInstructionsOverLimit ||
                detailsQuery.isPending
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
                    disabled={!canEditGroup || isSavingPinned}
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
                  disabled={!canEditGroup || isSavingPinned}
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
                disabled={!canEditGroup || isSavingPinned}
                maxLength={160}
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
                  disabled={!canEditGroup || isSavingPinned}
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
                  disabled={!canEditGroup || isSavingPinned}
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
    </SettingsSection>
  );
}
