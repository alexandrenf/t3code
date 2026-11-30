import { CommandId, MessageId, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { MessageToolkit } from "./tools.ts";

let fallbackReportSequence = 0;

const nextReportId = Effect.fn("mcp.nextWorkerReportId")(function* () {
  const random = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  if (Option.isSome(random)) {
    return yield* random.value.uuidV4();
  }
  const now = yield* Clock.currentTimeMillis;
  fallbackReportSequence += 1;
  return `${now}-${fallbackReportSequence}`;
});

const handlers = {
  send_to_user: McpToolAccess.actsAsCaller((input) =>
    Effect.succeed({
      sentMessage: input.message,
      message: "Shown to the user. Don't repeat it.",
    }),
  ),
  t3_report_to_orchestrator: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads, caller } = yield* loadCaller();
      if (caller === undefined || caller.managedByThreadId == null) {
        return { delivered: false, reason: "unattached" as const };
      }
      if (caller.orchestratorMuted === true) {
        return { delivered: false, reason: "muted" as const };
      }
      const orchestrator = yield* threads
        .getThreadShell(caller.managedByThreadId)
        .pipe(Effect.mapError(unavailable));
      if (orchestrator === null || orchestrator.deletedAt !== null) {
        return { delivered: false, reason: "unattached" as const };
      }
      if (orchestrator.archivedAt !== null) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Orchestrator thread ${orchestrator.id} is archived and cannot receive reports.`,
        });
      }
      const urgency = input.urgency ?? "info";
      const workerLink = McpInvocationContext.threadLinkFor(scope, caller.id, caller.title);
      const text = `[project_worker:worker_report urgency=${urgency} from=${workerLink}]\n\n${input.message}`;
      const id = yield* nextReportId();
      const sent = yield* threads
        .sendToThread({
          projectId: orchestrator.projectId,
          commandId: CommandId.make(`mcp:worker-report:${caller.id}:${id}`),
          threadId: orchestrator.id,
          messageId: MessageId.make(`mcp:worker-report:${caller.id}:${id}`),
          senderThreadId: caller.id,
          text,
          attachments: [],
          mode: "auto",
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadManagementThreadArchivedError" ||
            error._tag === "ThreadManagementThreadNotFoundError"
              ? new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: error.message,
                })
              : unavailable(),
          ),
        );
      return {
        delivered: true,
        orchestratorThreadId: orchestrator.id,
        runId: sent.run.id,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MessageToolkit.tools>;

export const layer = McpToolAccess.toLayer(MessageToolkit, handlers);
