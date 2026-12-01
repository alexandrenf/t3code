import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { getOrchestratorWorkers } from "@t3tools/client-runtime/project-orchestrator";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Keyboard, Platform, Pressable, ScrollView, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { useThreadShell, useThreadShells } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import {
  deriveOrchestratorWorkerStripModel,
  type OrchestratorWorkerPillStatus,
  type OrchestratorWorkerStripSummaryBadge,
} from "./orchestratorWorkerStrip.logic";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

const PILL_HIT_SLOP = { top: 6, bottom: 6, left: 4, right: 4 } as const;

export function workerStatusLabel(
  status: OrchestratorWorkerPillStatus,
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "approval":
      return gt("Needs approval");
    case "input":
      return gt("Needs input");
    case "failed":
      return gt("Failed", { $context: "worker thread status" });
    case "working":
      return gt("Working", { $context: "worker thread status" });
    case "ready":
      return gt("Ready", { $context: "worker thread status" });
  }
}

export function workerStatusDotClassName(status: OrchestratorWorkerPillStatus): string {
  switch (status) {
    case "approval":
      return "bg-warning-foreground";
    case "input":
      return "bg-adaptive-indigo-600-300";
    case "failed":
      return "bg-danger-foreground";
    case "working":
      return "bg-adaptive-sky-600-400";
    case "ready":
      return "bg-adaptive-emerald-600-400";
  }
}

function summaryBadgeColors(kind: OrchestratorWorkerStripSummaryBadge["kind"]): {
  readonly dotClassName: string;
  readonly textClassName: string;
} {
  switch (kind) {
    case "needsApproval":
      return { dotClassName: "bg-warning-foreground", textClassName: "text-warning-foreground" };
    case "needsInput":
      return {
        dotClassName: "bg-adaptive-indigo-600-300",
        textClassName: "text-adaptive-indigo-600-300",
      };
    case "failed":
      return { dotClassName: "bg-danger-foreground", textClassName: "text-danger-foreground" };
    case "working":
      return {
        dotClassName: "bg-adaptive-sky-600-400",
        textClassName: "text-adaptive-sky-600-400",
      };
    case "ready":
      return {
        dotClassName: "bg-adaptive-emerald-600-400",
        textClassName: "text-foreground-muted",
      };
  }
}

export function OrchestratorWorkerStrip(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly orchestratorThreadId: ThreadId;
  readonly canOperateThread: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const openLinkedThread = useOpenLinkedThread();
  const threads = useThreadShells();
  const workers = getOrchestratorWorkers(threads, {
    environmentId: props.environmentId,
    threadId: props.orchestratorThreadId,
  });
  const model = deriveOrchestratorWorkerStripModel(workers);
  const ensureOrchestrator = useAtomCommand(projectEnvironment.ensureOrchestrator, {
    reportFailure: false,
  });
  const [freshSessionBusy, setFreshSessionBusy] = useState(false);

  const openWorker = (worker: EnvironmentThreadShell) => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    openLinkedThread({
      environmentId: String(worker.environmentId),
      threadId: String(worker.id),
    });
  };

  const openWorkersSheet = () => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    navigation.navigate("ProjectWorkers", {
      environmentId: props.environmentId,
      threadId: props.orchestratorThreadId,
    });
  };

  const openInstructions = () => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    navigation.navigate("SettingsProjectInstructions", {
      environmentId: String(props.environmentId),
      projectId: String(props.projectId),
    });
  };

  const handleFreshSession = () => {
    if (freshSessionBusy || !props.canOperateThread) return;
    Dialog.confirm({
      title: gt("Start fresh orchestrator session?"),
      message: gt(
        "Creates a clean orchestrator session for this project while keeping managed workers attached.",
      ),
      confirmText: gt("Fresh session"),
      onConfirm: () => {
        setFreshSessionBusy(true);
        void ensureOrchestrator({
          environmentId: props.environmentId,
          input: { projectId: props.projectId, freshSession: true },
        }).then((result) => {
          setFreshSessionBusy(false);
          if (result._tag === "Failure") {
            if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              Dialog.alert(
                gt("Could not start fresh session"),
                error instanceof Error
                  ? (errorDisplayMessage(error, m) ?? error.message)
                  : gt("Try again."),
              );
            }
            return;
          }
          if (result.value.threadId !== props.orchestratorThreadId) {
            selectDetail({
              name: "Thread",
              params: {
                environmentId: String(props.environmentId),
                threadId: String(result.value.threadId),
              },
            });
          }
        });
      },
    });
  };

  const badgeLabel = (badge: OrchestratorWorkerStripSummaryBadge): string => {
    switch (badge.kind) {
      case "needsApproval":
        return gt("{count} approval", { count: badge.count });
      case "needsInput":
        return gt("{count} input", { count: badge.count });
      case "failed":
        return gt("{count} failed", { count: badge.count });
      case "working":
        return gt("{count} working", { count: badge.count });
      case "ready":
        return gt("{count} ready", { count: badge.count });
    }
  };

  return (
    <View
      className={cn(
        "gap-0.5 border-b border-border-subtle py-1",
        Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
      )}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ flexGrow: 1, paddingVertical: 6 }}
      >
        <View className="flex-1 flex-row items-center justify-between gap-2.5 px-4">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Manage {count} project workers", { count: model.counts.total })}
            hitSlop={PILL_HIT_SLOP}
            onPress={openWorkersSheet}
            className="min-h-9 shrink-0 flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-subtle px-3 py-1.5 active:opacity-70"
          >
            <SymbolView
              name="flowchart"
              size={12}
              tintColorClassName="accent-adaptive-indigo-600-300"
              type="monochrome"
            />
            <Text className="text-xs font-t3-semibold text-foreground" numberOfLines={1}>
              {model.counts.total === 0 ? (
                <T>No workers</T>
              ) : (
                gt("{count, plural, one {{count} worker} other {{count} workers}}", {
                  count: model.counts.total,
                })
              )}
            </Text>
            <SymbolView
              name="chevron.right"
              size={10}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
          </Pressable>
          <View className="shrink-0 flex-row items-center gap-2.5">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt("Project instructions")}
              hitSlop={PILL_HIT_SLOP}
              onPress={openInstructions}
              className="min-h-9 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70"
            >
              <SymbolView
                name="doc.text"
                size={11}
                tintColorClassName="accent-foreground-muted"
                type="monochrome"
              />
              <Text className="text-xs font-t3-medium text-foreground-secondary" numberOfLines={1}>
                <T>Instructions</T>
              </Text>
            </Pressable>
            {props.canOperateThread ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt("Start fresh orchestrator session")}
                accessibilityState={{ disabled: freshSessionBusy, busy: freshSessionBusy }}
                hitSlop={PILL_HIT_SLOP}
                disabled={freshSessionBusy}
                onPress={handleFreshSession}
                className="min-h-9 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70 disabled:opacity-50"
              >
                {freshSessionBusy ? (
                  <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
                ) : (
                  <SymbolView
                    name="arrow.clockwise"
                    size={11}
                    tintColorClassName="accent-foreground-muted"
                    type="monochrome"
                  />
                )}
                <Text
                  className="text-xs font-t3-medium text-foreground-secondary"
                  numberOfLines={1}
                >
                  <T>Fresh session</T>
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      </ScrollView>
      {model.badges.length > 0 ? (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
        >
          <View className="flex-row items-center gap-2.5 px-4">
            {model.badges.map((badge) => {
              const colors = summaryBadgeColors(badge.kind);
              return (
                <View key={badge.kind} className="shrink-0 flex-row items-center gap-1">
                  <View className={cn("h-1.5 w-1.5 shrink-0 rounded-full", colors.dotClassName)} />
                  <Text
                    className={cn("text-xs tabular-nums", colors.textClassName)}
                    numberOfLines={1}
                  >
                    {badgeLabel(badge)}
                  </Text>
                </View>
              );
            })}
          </View>
        </ScrollView>
      ) : null}
      {model.workers.length > 0 ? (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingVertical: 6 }}
        >
          <View className="flex-row items-center gap-2.5 px-4">
            {model.workers.map(({ worker, status, muted }) => (
              <Pressable
                key={worker.id}
                accessibilityRole="button"
                accessibilityLabel={[
                  gt("Open worker {title}", { title: worker.title }),
                  workerStatusLabel(status, gt),
                  muted ? gt("Muted", { $context: "worker updates muted" }) : null,
                  worker.branch ?? null,
                ]
                  .filter(Boolean)
                  .join(", ")}
                hitSlop={PILL_HIT_SLOP}
                onPress={() => openWorker(worker)}
                className="min-h-9 max-w-48 flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-subtle px-3 py-1.5 active:opacity-70"
              >
                <View
                  className={cn("h-2 w-2 shrink-0 rounded-full", workerStatusDotClassName(status))}
                />
                <Text className="shrink text-xs text-foreground" numberOfLines={1}>
                  {worker.title}
                </Text>
                {muted ? (
                  <SymbolView
                    name="eye.slash"
                    size={10}
                    tintColorClassName="accent-foreground-muted"
                    type="monochrome"
                  />
                ) : null}
              </Pressable>
            ))}
          </View>
        </ScrollView>
      ) : null}
    </View>
  );
}

export function ManagedByOrchestratorBar(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly orchestratorThreadId: ThreadId;
  readonly muted: boolean;
  readonly canOperateThread: boolean;
}) {
  const gt = useGT();
  const openLinkedThread = useOpenLinkedThread();
  const orchestrator = useThreadShell({
    environmentId: props.environmentId,
    threadId: props.orchestratorThreadId,
  });
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [busyAction, setBusyAction] = useState<"mute" | "detach" | null>(null);
  const busy = busyAction !== null;

  const openOrchestrator = () => {
    void Haptics.selectionAsync();
    Keyboard.dismiss();
    openLinkedThread({
      environmentId: String(props.environmentId),
      threadId: String(props.orchestratorThreadId),
    });
  };

  const toggleMute = () => {
    if (busy || !props.canOperateThread) return;
    void Haptics.selectionAsync();
    setBusyAction("mute");
    void updateMetadata({
      environmentId: props.environmentId,
      input: { threadId: props.threadId, orchestratorMuted: !props.muted },
    }).then((result) => {
      setBusyAction(null);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          props.muted
            ? gt("Could not unmute orchestrator updates")
            : gt("Could not mute orchestrator updates"),
          error instanceof Error
            ? (errorDisplayMessage(error, m) ?? error.message)
            : gt("Try again."),
        );
      }
    });
  };

  const detach = () => {
    if (busy || !props.canOperateThread) return;
    Dialog.confirm({
      title: gt("Detach from Orchestrator?"),
      message: gt(
        "This thread will become a standalone thread and stop reporting status to the orchestrator.",
      ),
      confirmText: gt("Detach"),
      destructive: true,
      onConfirm: () => {
        void Haptics.selectionAsync();
        setBusyAction("detach");
        void updateMetadata({
          environmentId: props.environmentId,
          input: { threadId: props.threadId, managedByThreadId: null },
        }).then((result) => {
          setBusyAction(null);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            Dialog.alert(
              gt("Could not detach from Orchestrator"),
              error instanceof Error
                ? (errorDisplayMessage(error, m) ?? error.message)
                : gt("Try again."),
            );
          }
        });
      },
    });
  };

  return (
    <View
      className={cn(
        "flex-row items-center gap-2.5 border-b border-border-subtle px-4 py-2",
        Platform.OS === "android" ? "bg-thread-canvas" : "bg-screen",
      )}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          orchestrator
            ? gt("Managed by Orchestrator, open {title}", { title: orchestrator.title })
            : gt("Managed by Orchestrator, open orchestrator thread")
        }
        hitSlop={PILL_HIT_SLOP}
        onPress={openOrchestrator}
        className="min-h-9 min-w-0 flex-1 flex-row items-center gap-1.5 rounded-full border border-border-subtle bg-subtle px-3 py-1.5 active:opacity-70"
      >
        <SymbolView
          name="flowchart"
          size={12}
          tintColorClassName="accent-adaptive-indigo-600-300"
          type="monochrome"
        />
        <Text className="shrink text-xs font-t3-medium text-foreground" numberOfLines={1}>
          {orchestrator ? (
            <T>
              Managed by <Var>{orchestrator.title}</Var>
            </T>
          ) : (
            <T>Managed by Orchestrator</T>
          )}
        </Text>
        {props.muted ? (
          <SymbolView
            name="eye.slash"
            size={11}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        ) : null}
      </Pressable>
      {props.canOperateThread ? (
        <View className="shrink-0 flex-row items-center gap-2.5">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              props.muted ? gt("Unmute orchestrator updates") : gt("Mute orchestrator updates")
            }
            accessibilityState={{ disabled: busy, busy: busyAction === "mute" }}
            hitSlop={PILL_HIT_SLOP}
            disabled={busy}
            onPress={toggleMute}
            className="min-h-9 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70 disabled:opacity-50"
          >
            {busyAction === "mute" ? (
              <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
            ) : null}
            <Text className="text-xs font-t3-medium text-foreground-secondary" numberOfLines={1}>
              {props.muted ? <T>Unmute</T> : <T>Mute</T>}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt("Detach from Orchestrator")}
            accessibilityState={{ disabled: busy, busy: busyAction === "detach" }}
            hitSlop={PILL_HIT_SLOP}
            disabled={busy}
            onPress={detach}
            className="min-h-9 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70 disabled:opacity-50"
          >
            {busyAction === "detach" ? (
              <AppActivityIndicator size="small" colorClassName="accent-danger-foreground" />
            ) : null}
            <Text className="text-xs font-t3-medium text-danger-foreground" numberOfLines={1}>
              <T>Detach</T>
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
