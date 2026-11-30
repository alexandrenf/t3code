import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  getOrchestratorWorkers,
  summarizeOrchestratorWorkers,
} from "@t3tools/client-runtime/project-orchestrator";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { FileTextIcon, RotateCcwIcon, VolumeXIcon } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { m } from "../../i18n/messages";
import { cn } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useRightPanelStore } from "../../rightPanelStore";
import { useQuietThreadShells } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import {
  buildOrchestratorSummaryItems,
  resolveOrchestratorWorkerChipStatus,
  sortOrchestratorWorkersForBoard,
  type OrchestratorWorkerChipStatus,
} from "./OrchestratorWorkerBoard.logic";

const STATUS_DOT_CLASS: Record<OrchestratorWorkerChipStatus, string> = {
  approval: "bg-warning",
  input: "bg-indigo-500 dark:bg-indigo-400",
  failed: "bg-error",
  working: "bg-info",
  ready: "bg-success",
};

export const OrchestratorWorkerBoard = memo(function OrchestratorWorkerBoard(props: {
  readonly orchestratorRef: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly onNavigateToThread: (threadRef: ScopedThreadRef) => void;
  readonly onOpenProjectInstructions?: (() => void) | undefined;
}) {
  const { orchestratorRef, projectId, onNavigateToThread, onOpenProjectInstructions } = props;
  const gt = useGT();
  const threads = useQuietThreadShells();
  const canOperate = useEnvironmentScope(
    orchestratorRef.environmentId,
    AuthOrchestrationOperateScope,
  );
  const ensureOrchestrator = useOrchestrationCommand(projectEnvironment.ensureOrchestrator, {
    reportFailure: false,
  });
  const orchestratorKey = scopedThreadKey(orchestratorRef);
  const [startingFreshKey, setStartingFreshKey] = useState<string | null>(null);
  const isStartingFresh = startingFreshKey === orchestratorKey;
  const confirmingFreshKeyRef = useRef<string | null>(null);
  const activeKeyRef = useRef<string | null>(orchestratorKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount and active orchestrator thread so settled rollovers cannot navigate or mutate after switching away
  useEffect(() => {
    activeKeyRef.current = orchestratorKey;
    return () => {
      activeKeyRef.current = null;
    };
  }, [orchestratorKey]);

  const workers = sortOrchestratorWorkersForBoard(getOrchestratorWorkers(threads, orchestratorRef));
  const counts = summarizeOrchestratorWorkers(workers);
  const summaryItems = buildOrchestratorSummaryItems(counts);

  const summaryLabel = (status: OrchestratorWorkerChipStatus, count: number): string => {
    switch (status) {
      case "working":
        return gt("{count} working", { count });
      case "input":
        return gt("{count} needs input", { count });
      case "approval":
        return gt("{count} needs approval", { count });
      case "failed":
        return gt("{count} failed", { count });
      case "ready":
        return gt("{count} ready", { count });
    }
  };

  const handleOpenWorker = (workerId: ThreadId) => {
    useRightPanelStore.getState().openThread(orchestratorRef, workerId);
  };

  const handleFreshSession = async () => {
    if (!canOperate || isStartingFresh || confirmingFreshKeyRef.current === orchestratorKey) return;
    const startedKey = orchestratorKey;
    confirmingFreshKeyRef.current = startedKey;
    const confirmMessage = [
      gt("Start a fresh Orchestrator session?"),
      gt(
        "This starts a new conversation with a clean context. Active managed workers remain attached to the Orchestrator.",
      ),
    ].join("\n");
    const api = readLocalApi();
    const confirmed = api
      ? await settlePromise(() => api.dialogs.confirm(confirmMessage))
      : { _tag: "Success" as const, value: window.confirm(confirmMessage) };
    if (confirmingFreshKeyRef.current === startedKey) {
      confirmingFreshKeyRef.current = null;
    }
    if (activeKeyRef.current !== startedKey) return;
    if (confirmed._tag === "Failure" || !confirmed.value) return;
    setStartingFreshKey(startedKey);
    const result = await ensureOrchestrator({
      environmentId: orchestratorRef.environmentId,
      input: { projectId, freshSession: true },
    });
    if (activeKeyRef.current !== startedKey) return;
    setStartingFreshKey(null);
    if (result._tag === "Success") {
      onNavigateToThread(scopeThreadRef(orchestratorRef.environmentId, result.value.threadId));
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt("Could not start a fresh Orchestrator session"),
          description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
        }),
      );
    }
  };

  return (
    <section
      aria-label={gt("Orchestrator workers")}
      data-testid="orchestrator-worker-board"
      className="flex shrink-0 flex-col gap-2 border-b border-border/70 bg-muted/20 px-4 py-2 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
          {summaryItems.length > 0 ? (
            summaryItems.map((item) => (
              <span key={item.status} className="inline-flex items-center gap-1.5 tabular-nums">
                <span
                  aria-hidden
                  className={cn("size-2 shrink-0 rounded-full", STATUS_DOT_CLASS[item.status])}
                />
                <span>{summaryLabel(item.status, item.count)}</span>
              </span>
            ))
          ) : (
            <span>
              <T>No managed workers yet</T>
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onOpenProjectInstructions ? (
            <Button type="button" size="xs" variant="ghost" onClick={onOpenProjectInstructions}>
              <FileTextIcon aria-hidden />
              <T>Project instructions</T>
            </Button>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={!canOperate || isStartingFresh}
            onClick={() => void handleFreshSession()}
          >
            <RotateCcwIcon aria-hidden />
            {isStartingFresh ? <T>Starting…</T> : <T>Fresh session</T>}
          </Button>
        </div>
      </div>
      {workers.length > 0 ? (
        <div className="flex max-h-24 flex-wrap items-center gap-1.5 overflow-y-auto">
          {workers.map((worker) => {
            const chipStatus = resolveOrchestratorWorkerChipStatus(worker);
            const muted = worker.orchestratorMuted === true;
            return (
              <SharedTooltipTrigger
                key={worker.id}
                render={
                  <button
                    type="button"
                    data-testid={`orchestrator-worker-chip-${worker.id}`}
                    onClick={() => handleOpenWorker(worker.id)}
                    className="inline-flex max-w-52 cursor-pointer items-center gap-1.5 rounded-md border border-border/80 bg-background px-2 py-1 text-left text-xs text-foreground transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
                label={
                  muted
                    ? gt("{title} (muted from orchestrator)", { title: worker.title })
                    : worker.title
                }
              >
                <span
                  aria-hidden
                  className={cn("size-1.5 shrink-0 rounded-full", STATUS_DOT_CLASS[chipStatus])}
                />
                <span className="min-w-0 truncate">{worker.title}</span>
                {muted ? (
                  <VolumeXIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/80" />
                ) : null}
              </SharedTooltipTrigger>
            );
          })}
        </div>
      ) : null}
    </section>
  );
});
