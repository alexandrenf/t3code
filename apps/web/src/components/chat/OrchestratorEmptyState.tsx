import {
  buildOrchestratorInitPrompt,
  ORCHESTRATOR_PLAYBOOKS,
  type OrchestratorPlaybookDefinition,
  type OrchestratorPlaybookId,
} from "@t3tools/client-runtime/project-orchestrator";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import {
  CompassIcon,
  FileTextIcon,
  GitBranchIcon,
  LayersIcon,
  ListChecksIcon,
  type LucideIcon,
} from "lucide-react";
import { memo } from "react";

import { cn } from "../../lib/utils";
import { useOrchestratorWorkers } from "../../state/entities";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const PLAYBOOK_ICONS: Record<OrchestratorPlaybookId, LucideIcon> = {
  "orient-project": CompassIcon,
  "plan-and-delegate": GitBranchIcon,
  "triage-prs-ci": PullRequestGlyph.pullRequest,
  "audit-board": ListChecksIcon,
  "draft-instructions": FileTextIcon,
};

export interface OrchestratorEmptyStateProps {
  readonly orchestratorRef: ScopedThreadRef;
  readonly projectTitle?: string | null | undefined;
  readonly canOperate: boolean;
  readonly isSending?: boolean | undefined;
  readonly onSendPrompt: (prompt: string) => void;
  readonly onPrefillPrompt: (prompt: string) => void;
  readonly onOpenProjectInstructions?: (() => void) | undefined;
}

export const OrchestratorEmptyState = memo(function OrchestratorEmptyState({
  orchestratorRef,
  projectTitle,
  canOperate,
  isSending = false,
  onSendPrompt,
  onPrefillPrompt,
  onOpenProjectInstructions,
}: OrchestratorEmptyStateProps) {
  const gt = useGT();
  const activeWorkerCount = useOrchestratorWorkers(orchestratorRef).length;
  const trimmedProjectTitle = projectTitle?.trim();
  const heading = trimmedProjectTitle
    ? gt("{projectTitle} Orchestrator", { projectTitle: trimmedProjectTitle })
    : gt("Project Orchestrator");
  const isActionDisabled = !canOperate || isSending;
  const readOnlyTooltip = gt("Read-only session: cannot send prompts to the orchestrator.");
  const primaryActionLabel =
    activeWorkerCount > 0
      ? gt(
          "{count, plural, one {Brief on {count} active worker} other {Brief on {count} active workers}}",
          { count: activeWorkerCount },
        )
      : gt("Initialize orchestrator");

  const playbookCopy = (id: OrchestratorPlaybookId) => {
    switch (id) {
      case "orient-project":
        return {
          title: gt("Orient on this project"),
          description: gt("Inspect repository layout, open PRs, and active threads"),
        };
      case "plan-and-delegate":
        return {
          title: gt("Plan & delegate a feature"),
          description: gt("Split a goal into parallel worktree workers with review"),
        };
      case "triage-prs-ci":
        return {
          title: gt("Triage open PRs & CI"),
          description: gt("Inspect failing checks and map fixes to workers"),
        };
      case "audit-board":
        return {
          title: gt("Board briefing & unblock"),
          description: gt("Audit worker status, answer questions, flag blockers"),
        };
      case "draft-instructions":
        return {
          title: gt("Draft project instructions"),
          description: gt("Scan repo conventions and propose shared guidelines"),
        };
    }
  };

  const handleInitialize = () => {
    if (isActionDisabled) return;
    onSendPrompt(
      buildOrchestratorInitPrompt({
        projectTitle: trimmedProjectTitle,
        activeWorkerCount,
      }),
    );
  };

  const handlePlaybookClick = (playbook: OrchestratorPlaybookDefinition) => {
    if (isActionDisabled) return;
    if (playbook.mode === "prefill") {
      onPrefillPrompt(playbook.prompt);
      return;
    }
    onSendPrompt(playbook.prompt);
  };

  return (
    <section
      aria-label={heading}
      data-testid="orchestrator-empty-state"
      className="flex w-full max-w-xl flex-col gap-5 px-4"
    >
      <div className="flex items-start gap-3">
        <div
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-lg border border-border/80 bg-card text-muted-foreground shadow-xs/5 dark:bg-input/24"
        >
          <LayersIcon className="size-4" />
        </div>
        <div className="min-w-0 space-y-1">
          <h2 className="text-sm font-semibold tracking-tight text-foreground">{heading}</h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            <T>
              Coordinates parallel worktree workers, tracks PRs and CI, and keeps project context
              synced.
            </T>
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <SharedTooltipTrigger
          disabled={canOperate}
          render={
            <Button
              type="button"
              variant="default"
              size="sm"
              aria-disabled={isActionDisabled || undefined}
              onClick={handleInitialize}
            >
              <CompassIcon aria-hidden />
              {primaryActionLabel}
            </Button>
          }
          label={readOnlyTooltip}
        />
        {onOpenProjectInstructions ? (
          <Button type="button" variant="outline" size="sm" onClick={onOpenProjectInstructions}>
            <FileTextIcon aria-hidden />
            <T>Project instructions</T>
          </Button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {ORCHESTRATOR_PLAYBOOKS.map((playbook) => {
          const copy = playbookCopy(playbook.id);
          const Icon = PLAYBOOK_ICONS[playbook.id];
          return (
            <SharedTooltipTrigger
              key={playbook.id}
              disabled={canOperate}
              render={
                <button
                  type="button"
                  data-testid={`orchestrator-playbook-${playbook.id}`}
                  aria-disabled={isActionDisabled || undefined}
                  onClick={() => handlePlaybookClick(playbook)}
                  className={cn(
                    "flex flex-col gap-1 rounded-lg border border-border/80 bg-card p-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring dark:bg-input/24",
                    isActionDisabled
                      ? "cursor-not-allowed opacity-64"
                      : "cursor-pointer hover:bg-accent/50 dark:hover:bg-input/48",
                  )}
                />
              }
              label={readOnlyTooltip}
            >
              <span className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 truncate">{copy.title}</span>
              </span>
              <span className="text-xs leading-relaxed text-muted-foreground">
                {copy.description}
              </span>
            </SharedTooltipTrigger>
          );
        })}
      </div>
    </section>
  );
});
