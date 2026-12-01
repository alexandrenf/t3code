import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

import { toastManager } from "../components/ui/toast";
import { m } from "../i18n/messages";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";

export function useWorkerOrchestratorActions(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly isWorker: boolean;
  readonly isMuted: boolean;
  readonly canOperate: boolean;
  readonly onDetached?: (() => void) | undefined;
}) {
  const { environmentId, threadId, isWorker, isMuted, canOperate, onDetached } = input;
  const gt = useGT();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [updating, setUpdating] = useState(false);
  const updatingRef = useRef(false);

  const toggleMuted = async () => {
    if (!canOperate || !isWorker || updatingRef.current) return;
    updatingRef.current = true;
    setUpdating(true);
    const nextMuted = !isMuted;
    const result = await updateThreadMetadata({
      environmentId,
      input: { threadId, orchestratorMuted: nextMuted },
    });
    updatingRef.current = false;
    setUpdating(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: nextMuted
          ? gt("Failed to mute orchestrator updates")
          : gt("Failed to unmute orchestrator updates"),
        description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
      });
    }
  };

  const detach = async () => {
    if (!canOperate || !isWorker || updatingRef.current) return;
    updatingRef.current = true;
    setUpdating(true);
    const result = await updateThreadMetadata({
      environmentId,
      input: { threadId, managedByThreadId: null },
    });
    updatingRef.current = false;
    setUpdating(false);
    if (result._tag === "Success") {
      onDetached?.();
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt("Failed to detach from Orchestrator"),
        description: thrownErrorMessage(error, m) ?? gt("An error occurred."),
      });
    }
  };

  return { updating, toggleMuted, detach };
}
