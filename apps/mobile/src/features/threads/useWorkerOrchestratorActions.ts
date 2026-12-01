import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { m } from "../../i18n/messages";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

export type WorkerOrchestratorAction = "mute" | "detach";

export interface WorkerOrchestratorTarget {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly muted: boolean;
  readonly title?: string;
}

export function useMountedRef() {
  const mountedRef = useRef(true);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime so post-await UI updates skip unmounted components
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  return mountedRef;
}

export function useWorkerOrchestratorActions(canOperate: boolean) {
  const gt = useGT();
  const updateMetadata = useAtomCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [busyActions, setBusyActions] = useState<
    Readonly<Record<string, WorkerOrchestratorAction>>
  >({});
  const mountedRef = useMountedRef();

  const clearBusyWorker = (threadId: ThreadId) => {
    setBusyActions((current) => {
      if (!(threadId in current)) return current;
      const next: Record<string, WorkerOrchestratorAction> = { ...current };
      delete next[threadId];
      return next;
    });
  };

  const toggleMute = (target: WorkerOrchestratorTarget) => {
    if (!canOperate || !mountedRef.current || busyActions[target.threadId] !== undefined) {
      return;
    }
    const nextMuted = !target.muted;
    void Haptics.selectionAsync();
    setBusyActions((current) => ({ ...current, [target.threadId]: "mute" }));
    void updateMetadata({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, orchestratorMuted: nextMuted },
    }).then((result) => {
      if (mountedRef.current) {
        clearBusyWorker(target.threadId);
      }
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

  const detach = (target: WorkerOrchestratorTarget) => {
    if (!canOperate || !mountedRef.current || busyActions[target.threadId] !== undefined) {
      return;
    }
    Dialog.confirm({
      title: gt("Detach from Orchestrator?"),
      message:
        target.title !== undefined
          ? gt(
              "“{title}” will become a standalone thread and stop reporting status to the orchestrator.",
              { title: target.title },
            )
          : gt(
              "This thread will become a standalone thread and stop reporting status to the orchestrator.",
            ),
      confirmText: gt("Detach"),
      destructive: true,
      onConfirm: () => {
        void Haptics.selectionAsync();
        if (mountedRef.current) {
          setBusyActions((current) => ({ ...current, [target.threadId]: "detach" }));
        }
        void updateMetadata({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, managedByThreadId: null },
        }).then((result) => {
          if (mountedRef.current) {
            clearBusyWorker(target.threadId);
          }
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

  return { busyActions, toggleMute, detach };
}
