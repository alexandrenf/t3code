import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { getOrchestratorWorkers } from "@t3tools/client-runtime/project-orchestrator";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { m } from "../../i18n/messages";
import { cn } from "../../lib/cn";
import { useThreadShell, useThreadShells } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  deriveOrchestratorWorkerStripModel,
  type OrchestratorWorkerPillStatus,
} from "./orchestratorWorkerStrip.logic";
import { workerStatusDotClassName } from "./OrchestratorWorkerStrip";
import { useOpenThreadInspector } from "./thread-inspector-navigation";

type WorkersTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

function workerStatusLabel(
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

export function ProjectWorkersSheet({ route }: StaticScreenProps<WorkersTarget>) {
  const target = route.params;
  const navigation = useNavigation();
  const openInspector = useOpenThreadInspector();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const orchestrator = useThreadShell(target);
  const threads = useThreadShells();
  const workers = getOrchestratorWorkers(threads, target);
  const model = deriveOrchestratorWorkerStripModel(workers);
  const canOperate = useEnvironmentScope(target.environmentId, AuthOrchestrationOperateScope);
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [busyWorkerId, setBusyWorkerId] = useState<ThreadId | null>(null);

  const openWorker = (worker: EnvironmentThreadShell) => {
    void Haptics.selectionAsync();
    if (
      openInspector(target, {
        type: "thread",
        environmentId: String(worker.environmentId),
        threadId: String(worker.id),
      })
    ) {
      return;
    }
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: String(worker.environmentId),
        threadId: String(worker.id),
      }),
    );
  };

  const openInstructions = () => {
    if (!orchestrator) return;
    void Haptics.selectionAsync();
    navigation.dispatch(
      StackActions.replace("SettingsProjectInstructions", {
        environmentId: String(orchestrator.environmentId),
        projectId: String(orchestrator.projectId),
      }),
    );
  };

  const toggleMute = (worker: EnvironmentThreadShell) => {
    if (!canOperate || busyWorkerId !== null) return;
    void Haptics.selectionAsync();
    setBusyWorkerId(worker.id);
    const nextMuted = worker.orchestratorMuted !== true;
    void updateMetadata({
      environmentId: worker.environmentId,
      input: { threadId: worker.id, orchestratorMuted: nextMuted },
    }).then((result) => {
      setBusyWorkerId((current) => (current === worker.id ? null : current));
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          nextMuted
            ? gt("Could not mute orchestrator updates")
            : gt("Could not unmute orchestrator updates"),
          error instanceof Error
            ? (errorDisplayMessage(error, m) ?? error.message)
            : gt("Try again."),
        );
      }
    });
  };

  const detachWorker = (worker: EnvironmentThreadShell) => {
    if (!canOperate || busyWorkerId !== null) return;
    void Haptics.selectionAsync();
    setBusyWorkerId(worker.id);
    void updateMetadata({
      environmentId: worker.environmentId,
      input: { threadId: worker.id, managedByThreadId: null },
    }).then((result) => {
      setBusyWorkerId((current) => (current === worker.id ? null : current));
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
  };

  const content = (
    <ScrollView
      nestedScrollEnabled
      className="flex-1"
      contentInsetAdjustmentBehavior="automatic"
      contentContainerClassName="px-5 pb-6"
      contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
    >
      {model.workers.length === 0 ? (
        <Text className="pt-6 text-center text-sm text-foreground-muted">
          <T>No managed workers attached to this orchestrator yet.</T>
        </Text>
      ) : (
        model.workers.map(({ worker, status, muted }) => {
          const isBusy = busyWorkerId === worker.id;
          return (
            <View key={worker.id} className="gap-2.5 border-b border-border py-3.5">
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={gt("Inspect worker {title}", { title: worker.title })}
                onPress={() => openWorker(worker)}
                className="flex-row items-start gap-2.5 active:opacity-70"
              >
                <View
                  className={cn(
                    "mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full",
                    workerStatusDotClassName(status),
                  )}
                />
                <View className="min-w-0 flex-1 gap-0.5">
                  <View className="flex-row items-center gap-1.5">
                    <Text
                      className="min-w-0 shrink text-base font-t3-medium text-foreground"
                      numberOfLines={1}
                    >
                      {worker.title}
                    </Text>
                    {muted ? (
                      <View className="shrink-0 flex-row items-center gap-1 rounded-full bg-subtle px-1.5 py-0.5">
                        <SymbolView
                          name="eye.slash"
                          size={10}
                          tintColorClassName="accent-foreground-muted"
                          type="monochrome"
                        />
                        <Text className="shrink-0 text-2xs text-foreground-muted" numberOfLines={1}>
                          <T context="worker updates muted">Muted</T>
                        </Text>
                      </View>
                    ) : null}
                  </View>
                  <View className="flex-row items-center gap-2">
                    <Text className="shrink-0 text-xs text-foreground-muted" numberOfLines={1}>
                      {workerStatusLabel(status, gt)}
                    </Text>
                    {worker.branch ? (
                      <Text
                        className="min-w-0 shrink text-xs text-foreground-tertiary"
                        numberOfLines={1}
                        style={{ fontFamily: "Menlo" }}
                      >
                        {worker.branch}
                      </Text>
                    ) : null}
                  </View>
                </View>
              </Pressable>
              {canOperate ? (
                <View className="flex-row items-center gap-1.5 pl-5">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      muted
                        ? gt("Unmute {title}", { title: worker.title })
                        : gt("Mute {title}", { title: worker.title })
                    }
                    disabled={isBusy}
                    onPress={() => toggleMute(worker)}
                    className="shrink-0 rounded-full border border-border bg-card px-2.5 py-1.5 active:opacity-70 disabled:opacity-50"
                  >
                    <Text
                      className="text-xs font-t3-medium text-foreground-secondary"
                      numberOfLines={1}
                    >
                      {muted ? <T>Unmute</T> : <T>Mute</T>}
                    </Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt("Detach {title} from Orchestrator", {
                      title: worker.title,
                    })}
                    disabled={isBusy}
                    onPress={() => detachWorker(worker)}
                    className="shrink-0 rounded-full border border-border bg-card px-2.5 py-1.5 active:opacity-70 disabled:opacity-50"
                  >
                    <Text
                      className="text-xs font-t3-medium text-danger-foreground"
                      numberOfLines={1}
                    >
                      <T>Detach</T>
                    </Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          );
        })
      )}
    </ScrollView>
  );

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={gt("Workers")}
        onClose={() => navigation.goBack()}
        actions={
          orchestrator
            ? [
                {
                  icon: "doc.text",
                  accessibilityLabel: gt("Instructions"),
                  onPress: openInstructions,
                },
              ]
            : undefined
        }
      />
      <ScreenContent>{content}</ScreenContent>
    </View>
  );
}
