import {
  CommandId,
  idleCompactionOf,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Notification,
  type OrchestrationV2RuntimeRequest,
  type ProjectId,
  type RunId,
  type RuntimeRequestId,
  type ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import { reportLabel } from "@t3tools/provider-core/server/notification";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectOrchestratorLedger from "./ProjectOrchestratorLedger.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const DEFAULT_COALESCE_WINDOW_MS = 1_500;

export interface OrchestratorThreadReactorConfig {
  readonly coalesceWindowMs?: number;
  readonly maxConsecutiveAutoTurns?: number;
}

const TERMINAL_RUN_STATUSES = new Set(["completed", "failed", "interrupted"] as const);
const APPROVAL_REQUEST_KINDS = new Set([
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
] as const);

type NotablePullRequestState = "merged" | "closed" | "checks_failing";

interface PendingMilestone {
  readonly key: string;
  readonly projectId: ProjectId;
  readonly workerThreadId: ThreadId;
  readonly workerTitle: string;
  readonly eventKind: "run_terminal" | "pull_request";
  readonly runId: RunId | null;
  readonly sequence: number;
  readonly outcome: OrchestrationV2Notification["outcome"];
  readonly line: string;
  readonly summaryFragment: string;
  readonly prStateKey?: string;
}

function evaluateBreaker(
  existing: ProjectOrchestratorLedger.ProjectOrchestratorLedgerEntry | null,
  maxConsecutiveAutoTurns: number,
): { readonly allowed: boolean; readonly justTripped: boolean } {
  const maxTurns = Math.max(1, maxConsecutiveAutoTurns);
  if (existing !== null && existing.breakerTrippedAt !== null) {
    return { allowed: false, justTripped: false };
  }
  const nextTurns = (existing?.consecutiveAutoTurns ?? 0) + 1;
  if (nextTurns > maxTurns) {
    return { allowed: false, justTripped: true };
  }
  return { allowed: true, justTripped: false };
}

function isTopologyEvent(event: OrchestrationV2DomainEvent): boolean {
  return (
    event.type === "thread.created" ||
    event.type === "thread.metadata-updated" ||
    event.type === "thread.deleted" ||
    event.type === "thread.archived"
  );
}

function hashKey(input: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= BigInt(input.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function eventSequenceOf(event: OrchestrationV2DomainEvent): number {
  const candidate = (event as { readonly sequence?: unknown }).sequence;
  return typeof candidate === "number" && Number.isInteger(candidate) && candidate >= 0
    ? candidate
    : 0;
}

function isActiveManagedWorker(
  thread: OrchestrationV2AppThread | null,
): thread is OrchestrationV2AppThread & { readonly managedByThreadId: ThreadId } {
  return (
    thread !== null &&
    thread.deletedAt === null &&
    thread.archivedAt === null &&
    thread.role !== "orchestrator" &&
    thread.managedByThreadId != null &&
    thread.orchestratorMuted !== true
  );
}

function isActiveOrchestrator(
  thread: OrchestrationV2AppThread | null,
): thread is OrchestrationV2AppThread {
  return thread !== null && thread.deletedAt === null && thread.archivedAt === null;
}

const WORKER_LABEL_LINE_BREAKS = /[\r\u2028\u2029]/g;

function workerLabelOf(thread: Pick<OrchestrationV2AppThread, "id" | "title">): string {
  const firstLine = reportLabel(thread.title.replaceAll(WORKER_LABEL_LINE_BREAKS, "\n"));
  const sanitized = firstLine?.replaceAll('"', "'").trim();
  return sanitized !== undefined && sanitized.length > 0 ? sanitized : thread.id;
}

function notablePullRequestStateOf(link: ThreadPullRequestLink): NotablePullRequestState | null {
  if (link.source === "stack-dismissed") return null;
  const snapshot = link.snapshot;
  if (snapshot === null) return null;
  if (snapshot.state === "merged") return "merged";
  if (snapshot.state === "closed") return "closed";
  if (snapshot.state === "open" && snapshot.checksState === "failing") return "checks_failing";
  return null;
}

function requestWakeKey(orchestratorThreadId: ThreadId, requestId: RuntimeRequestId): string {
  return `${orchestratorThreadId}:${requestId}`;
}

export class OrchestratorThreadReactor extends Context.Service<
  OrchestratorThreadReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent, sequence?: number) => Effect.Effect<void>;
  }
>()("t3/orchestration-v2/OrchestratorThreadReactor") {}

const make = Effect.fn("OrchestratorThreadReactor.make")(function* (
  config: OrchestratorThreadReactorConfig = {},
) {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const ledger = yield* ProjectOrchestratorLedger.ProjectOrchestratorLedger;

  const coalesceWindowMs = Math.max(0, config.coalesceWindowMs ?? DEFAULT_COALESCE_WINDOW_MS);
  const maxConsecutiveAutoTurns =
    config.maxConsecutiveAutoTurns ?? ProjectOrchestratorLedger.DEFAULT_MAX_CONSECUTIVE_AUTO_TURNS;

  const orchestratorLock = yield* KeyedLock.make<ThreadId>();
  const coalesceTimers = yield* FiberMap.make<ThreadId>();
  const pendingByOrchestrator = new Map<ThreadId, Array<PendingMilestone>>();
  const scheduledFlush = new Set<ThreadId>();
  const notablePrStates = new Map<string, NotablePullRequestState>();
  const wokenRequestKeys = new Map<
    string,
    { readonly orchestratorThreadId: ThreadId; readonly workerThreadId: ThreadId }
  >();
  const workerToOrchestrator = new Map<ThreadId, ThreadId>();

  const withLocks = <A, E, R>(
    keys: ReadonlyArray<ThreadId>,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => {
    const uniqueSorted = Array.from(new Set(keys)).toSorted();
    return uniqueSorted.reduceRight((inner, key) => orchestratorLock.withLock(key, inner), effect);
  };

  const hasNotablePrStates = (threadId: ThreadId): boolean => {
    const prefix = `${threadId}:`;
    for (const key of notablePrStates.keys()) {
      if (key.startsWith(prefix)) return true;
    }
    return false;
  };

  const pruneNotablePrStates = (threadId: ThreadId): void => {
    const prefix = `${threadId}:`;
    for (const key of notablePrStates.keys()) {
      if (key.startsWith(prefix)) {
        notablePrStates.delete(key);
      }
    }
  };

  const removePendingMilestonesForWorker = (
    orchestratorThreadId: ThreadId,
    workerThreadId: ThreadId,
  ): void => {
    const existing = pendingByOrchestrator.get(orchestratorThreadId);
    if (existing === undefined) return;
    const kept = existing.filter((item) => item.workerThreadId !== workerThreadId);
    if (kept.length === 0) {
      pendingByOrchestrator.delete(orchestratorThreadId);
    } else {
      pendingByOrchestrator.set(orchestratorThreadId, kept);
    }
  };

  const removeWokenRequests = (
    predicate: (entry: {
      readonly orchestratorThreadId: ThreadId;
      readonly workerThreadId: ThreadId;
    }) => boolean,
  ): void => {
    for (const [key, entry] of wokenRequestKeys.entries()) {
      if (predicate(entry)) {
        wokenRequestKeys.delete(key);
      }
    }
  };

  const findOrchestratorsForWorker = Effect.fnUntraced(function* (workerThreadId: ThreadId) {
    const orchestratorIds = new Set<ThreadId>();
    const tracked = workerToOrchestrator.get(workerThreadId);
    if (tracked !== undefined) {
      orchestratorIds.add(tracked);
    }
    for (const [orchId, items] of pendingByOrchestrator.entries()) {
      if (items.some((item) => item.workerThreadId === workerThreadId)) {
        orchestratorIds.add(orchId);
      }
    }
    for (const entry of wokenRequestKeys.values()) {
      if (entry.workerThreadId === workerThreadId) {
        orchestratorIds.add(entry.orchestratorThreadId);
      }
    }
    const persisted = yield* ledger
      .listOrchestratorsForWorker(workerThreadId)
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ThreadId>));
    for (const orchId of persisted) {
      orchestratorIds.add(orchId);
    }
    return Array.from(orchestratorIds);
  });

  const dispatchBreakerTrippedNotice = Effect.fn("OrchestratorThreadReactor.breakerNotice")(
    function* (
      orchestrator: OrchestrationV2AppThread,
      trippedWorkers: ReadonlyArray<{
        readonly workerThreadId: ThreadId;
        readonly workerLabel: string;
        readonly milestoneKey: string;
      }>,
    ) {
      if (trippedWorkers.length === 0) return;
      const workerThreadIds = Array.from(
        new Set(trippedWorkers.map((worker) => worker.workerThreadId)),
      );
      const key = hashKey(
        `${orchestrator.id}:breaker:${trippedWorkers
          .map((worker) => `${worker.workerThreadId}:${worker.milestoneKey}`)
          .toSorted()
          .join("|")}`,
      );
      const workerList = trippedWorkers
        .map((worker) => `- ${worker.workerLabel} (${worker.workerThreadId})`)
        .join("\n");
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:orchestrator-worker-breaker:${orchestrator.id}:${key}`),
        threadId: orchestrator.id,
        messageId: MessageId.make(`message:orchestrator-worker-breaker:${orchestrator.id}:${key}`),
        text: `Automatic worker wakeups were paused after ${maxConsecutiveAutoTurns} consecutive automated turns without user intervention for:\n${workerList}\n\nWait for the user to send a message on this orchestrator thread or the affected worker thread to reset the circuit breaker and resume automatic wakeups.`,
        notification: {
          source: {
            kind: "project_worker",
            projectId: orchestrator.projectId,
            workerThreadIds,
            eventKind: "user_intervention",
          },
          outcome: "updated",
          summary: `Paused automatic worker wakeups after ${maxConsecutiveAutoTurns} consecutive turns`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
    },
  );

  const flushBatchOnce = Effect.fn("OrchestratorThreadReactor.flushBatch")(function* (
    orchestratorThreadId: ThreadId,
  ) {
    const drained = pendingByOrchestrator.get(orchestratorThreadId);
    if (drained === undefined || drained.length === 0) return;
    pendingByOrchestrator.delete(orchestratorThreadId);

    const orchestrator = yield* projections.findThread(orchestratorThreadId);
    if (!isActiveOrchestrator(orchestrator)) return;

    const activeWorkers = new Map<ThreadId, OrchestrationV2AppThread>();
    const surviving: Array<PendingMilestone> = [];
    for (const milestone of drained) {
      let worker = activeWorkers.get(milestone.workerThreadId);
      if (worker === undefined) {
        const loaded = yield* projections.findThread(milestone.workerThreadId);
        if (!isActiveManagedWorker(loaded) || loaded.managedByThreadId !== orchestratorThreadId) {
          continue;
        }
        worker = loaded;
        activeWorkers.set(milestone.workerThreadId, worker);
      }
      surviving.push(milestone);
    }
    if (surviving.length === 0) return;

    const now = yield* DateTime.now;
    const workerOrder: Array<ThreadId> = [];
    const milestonesByWorker = new Map<ThreadId, Array<PendingMilestone>>();
    for (const milestone of surviving) {
      const list = milestonesByWorker.get(milestone.workerThreadId);
      if (list === undefined) {
        workerOrder.push(milestone.workerThreadId);
        milestonesByWorker.set(milestone.workerThreadId, [milestone]);
      } else {
        list.push(milestone);
      }
    }

    const allowedMilestones: Array<PendingMilestone> = [];
    const allowedCommits: Array<{
      readonly workerThreadId: ThreadId;
      readonly runId: RunId | null;
      readonly sequence: number;
    }> = [];
    const justTrippedWorkers: Array<{
      readonly workerThreadId: ThreadId;
      readonly workerLabel: string;
      readonly milestoneKey: string;
    }> = [];
    const trippedCommits: Array<{
      readonly workerThreadId: ThreadId;
      readonly runId: RunId | null;
      readonly sequence: number;
    }> = [];

    for (const workerThreadId of workerOrder) {
      const existingEntry = yield* ledger.getEntry(orchestratorThreadId, workerThreadId);
      const items = milestonesByWorker
        .get(workerThreadId)!
        .filter(
          (item) =>
            item.eventKind !== "run_terminal" ||
            item.runId === null ||
            existingEntry?.lastWokenRunId !== item.runId,
        );
      if (items.length === 0) continue;
      const latestRunId =
        items.reduce<RunId | null>((latest, item) => item.runId ?? latest, null) ?? null;
      const maxSequence = items.reduce((max, item) => Math.max(max, item.sequence), 0);
      const eligibility = evaluateBreaker(existingEntry, maxConsecutiveAutoTurns);
      if (eligibility.allowed) {
        allowedMilestones.push(...items);
        allowedCommits.push({ workerThreadId, runId: latestRunId, sequence: maxSequence });
      } else if (eligibility.justTripped) {
        const worker = activeWorkers.get(workerThreadId)!;
        justTrippedWorkers.push({
          workerThreadId,
          workerLabel: workerLabelOf(worker),
          milestoneKey: items[items.length - 1]!.key,
        });
        trippedCommits.push({ workerThreadId, runId: latestRunId, sequence: maxSequence });
      }
    }

    if (allowedMilestones.length > 0) {
      const workerThreadIds = Array.from(
        new Set(allowedMilestones.map((item) => item.workerThreadId)),
      );
      const eventKind = allowedMilestones.every((item) => item.eventKind === "pull_request")
        ? ("pull_request" as const)
        : ("run_terminal" as const);
      const outcome: OrchestrationV2Notification["outcome"] = allowedMilestones.some(
        (item) => item.outcome === "failed",
      )
        ? "failed"
        : allowedMilestones.some((item) => item.outcome === "completed")
          ? "completed"
          : allowedMilestones.every((item) => item.outcome === "cancelled")
            ? "cancelled"
            : "updated";
      const batchHash = hashKey(
        `${orchestratorThreadId}:${allowedMilestones
          .map((item) => item.key)
          .toSorted()
          .join("|")}`,
      );
      const summary =
        allowedMilestones.length === 1
          ? allowedMilestones[0]!.summaryFragment
          : `${workerThreadIds.length} managed worker updates`;
      const lines = allowedMilestones.map((item) => `- ${item.line}`).join("\n");
      const header =
        allowedMilestones.length === 1
          ? "Managed worker milestone update:"
          : `Coalesced managed worker milestone updates (${allowedMilestones.length}):`;
      yield* engine
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(
            `server:orchestrator-worker-wake:${orchestratorThreadId}:${batchHash}`,
          ),
          threadId: orchestratorThreadId,
          messageId: MessageId.make(
            `message:orchestrator-worker-wake:${orchestratorThreadId}:${batchHash}`,
          ),
          text: `${header}\n${lines}\n\nInspect the relevant worker thread(s) and decide the next step.`,
          notification: {
            source: {
              kind: "project_worker",
              projectId: orchestrator.projectId,
              workerThreadIds,
              eventKind,
            },
            outcome,
            summary,
          },
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.tapError(() =>
            Effect.sync(() => {
              for (const item of allowedMilestones) {
                if (item.prStateKey !== undefined) {
                  notablePrStates.delete(item.prStateKey);
                }
              }
            }),
          ),
        );
      for (const commit of allowedCommits) {
        yield* ledger.recordAutoWake({
          orchestratorThreadId,
          workerThreadId: commit.workerThreadId,
          runId: commit.runId,
          sequence: commit.sequence,
          now,
          maxConsecutiveAutoTurns,
        });
      }
    }

    if (justTrippedWorkers.length > 0) {
      yield* dispatchBreakerTrippedNotice(orchestrator, justTrippedWorkers);
      for (const commit of trippedCommits) {
        yield* ledger.recordAutoWake({
          orchestratorThreadId,
          workerThreadId: commit.workerThreadId,
          runId: commit.runId,
          sequence: commit.sequence,
          now,
          maxConsecutiveAutoTurns,
        });
      }
    }
  });

  const runCoalescedFlush = Effect.fnUntraced(function* (orchestratorThreadId: ThreadId) {
    while (true) {
      if (coalesceWindowMs > 0) {
        yield* Effect.sleep(Duration.millis(coalesceWindowMs));
      }
      const done = yield* orchestratorLock.withLock(
        orchestratorThreadId,
        Effect.gen(function* () {
          yield* flushBatchOnce(orchestratorThreadId).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("flushing coalesced orchestrator worker wake failed", {
                orchestratorThreadId,
                cause,
              }),
            ),
          );
          const remaining = pendingByOrchestrator.get(orchestratorThreadId);
          if (remaining === undefined || remaining.length === 0) {
            scheduledFlush.delete(orchestratorThreadId);
            return true;
          }
          return false;
        }),
      );
      if (done) {
        return;
      }
    }
  });

  const enqueueCoalescedMilestone = Effect.fn("OrchestratorThreadReactor.enqueueMilestone")(
    function* (orchestratorThreadId: ThreadId, milestone: PendingMilestone) {
      const existing = pendingByOrchestrator.get(orchestratorThreadId) ?? [];
      const idx = existing.findIndex((item) => item.key === milestone.key);
      if (idx >= 0) {
        existing[idx] = milestone;
      } else {
        existing.push(milestone);
      }
      pendingByOrchestrator.set(orchestratorThreadId, existing);
      if (!scheduledFlush.has(orchestratorThreadId)) {
        scheduledFlush.add(orchestratorThreadId);
        yield* FiberMap.run(
          coalesceTimers,
          orchestratorThreadId,
          runCoalescedFlush(orchestratorThreadId),
        );
      }
    },
  );

  const cancelQueuedRequestWake = Effect.fn("OrchestratorThreadReactor.cancelQueuedRequestWake")(
    function* (orchestratorThreadId: ThreadId, requestId: RuntimeRequestId) {
      const key = requestWakeKey(orchestratorThreadId, requestId);
      const messageId = MessageId.make(`message:orchestrator-worker-request:${key}`);
      const parent = yield* projections.getThreadRecords(orchestratorThreadId, ["runs"]);
      const queued = parent.runs.find(
        (run) => run.status === "queued" && run.userMessageId === messageId,
      );
      if (queued === undefined) return;
      yield* engine
        .dispatch({
          type: "queued-run.cancel",
          commandId: CommandId.make(`server:orchestrator-worker-request-cancel:${key}`),
          threadId: orchestratorThreadId,
          runId: queued.id,
        })
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("cancelling queued orchestrator worker request wake failed", {
              orchestratorThreadId,
              requestId,
              cause,
            }),
          ),
        );
    },
  );

  const wakeForRuntimeRequest = Effect.fn("OrchestratorThreadReactor.wakeForRuntimeRequest")(
    function* (
      orchestrator: OrchestrationV2AppThread,
      worker: OrchestrationV2AppThread,
      request: OrchestrationV2RuntimeRequest,
      sequence: number,
      now: DateTime.Utc,
    ) {
      const key = requestWakeKey(orchestrator.id, request.id);
      if (wokenRequestKeys.has(key)) {
        return;
      }
      const messageId = MessageId.make(`message:orchestrator-worker-request:${key}`);
      const existingMessages = yield* projections
        .getMessagesById(orchestrator.id, [messageId])
        .pipe(Effect.orElseSucceed(() => new Map<MessageId, unknown>()));
      if (existingMessages.has(messageId)) {
        wokenRequestKeys.set(key, {
          orchestratorThreadId: orchestrator.id,
          workerThreadId: worker.id,
        });
        return;
      }

      const isQuestion = request.kind === "user_input";
      const label = workerLabelOf(worker);
      const existingEntry = yield* ledger.getEntry(orchestrator.id, worker.id);
      const eligibility = evaluateBreaker(existingEntry, maxConsecutiveAutoTurns);
      if (!eligibility.allowed) {
        if (eligibility.justTripped) {
          yield* dispatchBreakerTrippedNotice(orchestrator, [
            {
              workerThreadId: worker.id,
              workerLabel: label,
              milestoneKey: `request:${request.id}`,
            },
          ]);
          yield* ledger.recordAutoWake({
            orchestratorThreadId: orchestrator.id,
            workerThreadId: worker.id,
            runId: null,
            sequence,
            now,
            maxConsecutiveAutoTurns,
          });
        }
        wokenRequestKeys.set(key, {
          orchestratorThreadId: orchestrator.id,
          workerThreadId: worker.id,
        });
        return;
      }
      const text = isQuestion
        ? `Managed worker "${label}" (${worker.id}) asked a question (requestId ${request.id}). Read it with t3_pending_request action read, threadId ${worker.id}, and requestId ${request.id}. Answer it with action respond when the answer follows from the task or project instructions; otherwise escalate to the user.`
        : `Managed worker "${label}" (${worker.id}) is awaiting human approval (${request.kind}, requestId ${request.id}). Approvals require the user; escalate to the user so they can review and respond in that worker thread.`;
      yield* engine.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make(`server:orchestrator-worker-request:${key}`),
        threadId: orchestrator.id,
        messageId,
        text,
        notification: {
          source: {
            kind: "project_worker",
            projectId: worker.projectId,
            workerThreadIds: [worker.id],
            eventKind: isQuestion ? "question_pending" : "approval_pending",
          },
          outcome: "updated",
          summary: isQuestion
            ? `Worker "${label}" has a pending question`
            : `Worker "${label}" needs user approval (${request.kind})`,
        },
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
        createdBy: "agent",
        creationSource: "server",
      });
      yield* ledger.recordAutoWake({
        orchestratorThreadId: orchestrator.id,
        workerThreadId: worker.id,
        runId: null,
        sequence,
        now,
        maxConsecutiveAutoTurns,
      });
      wokenRequestKeys.set(key, {
        orchestratorThreadId: orchestrator.id,
        workerThreadId: worker.id,
      });
    },
  );

  const recordHumanActivity = Effect.fnUntraced(function* (
    thread: OrchestrationV2AppThread,
    now: DateTime.Utc,
  ) {
    if (thread.role === "orchestrator") {
      yield* ledger.resetOnUserActivity({ orchestratorThreadId: thread.id, now });
      return;
    }
    if (thread.managedByThreadId != null) {
      yield* ledger.resetOnUserActivity({
        orchestratorThreadId: thread.managedByThreadId,
        workerThreadId: thread.id,
        now,
      });
    }
  });

  // Runs for every domain event; non-milestone events return before touching SQLite or timers.
  const handleLocked = Effect.fnUntraced(
    function* (event: OrchestrationV2DomainEvent, sequence: number) {
      switch (event.type) {
        case "thread.created": {
          if (event.payload.managedByThreadId != null && event.payload.role !== "orchestrator") {
            workerToOrchestrator.set(event.threadId, event.payload.managedByThreadId);
          }
          return;
        }
        case "thread.metadata-updated": {
          if (event.payload.managedByThreadId == null) {
            const affected = yield* findOrchestratorsForWorker(event.threadId);
            yield* ledger.clearWorker(event.threadId);
            for (const orchId of affected) {
              removePendingMilestonesForWorker(orchId, event.threadId);
            }
            removeWokenRequests((entry) => entry.workerThreadId === event.threadId);
            workerToOrchestrator.delete(event.threadId);
            pruneNotablePrStates(event.threadId);
            return;
          }
          const nextOrchestratorId = event.payload.managedByThreadId;
          const affected = yield* findOrchestratorsForWorker(event.threadId);
          const stale = affected.filter((id) => id !== nextOrchestratorId);
          if (stale.length > 0) {
            yield* ledger.clearWorker(event.threadId, {
              exceptOrchestratorThreadId: nextOrchestratorId,
            });
            for (const oldOrchId of stale) {
              removePendingMilestonesForWorker(oldOrchId, event.threadId);
            }
            removeWokenRequests(
              (entry) =>
                entry.workerThreadId === event.threadId &&
                entry.orchestratorThreadId !== nextOrchestratorId,
            );
            pruneNotablePrStates(event.threadId);
          }
          workerToOrchestrator.set(event.threadId, nextOrchestratorId);
          return;
        }
        case "thread.archived": {
          const thread = yield* projections.findThread(event.threadId);
          const affected = new Set(yield* findOrchestratorsForWorker(event.threadId));
          if (thread?.managedByThreadId != null) {
            affected.add(thread.managedByThreadId);
          }
          pendingByOrchestrator.delete(event.threadId);
          for (const orchId of affected) {
            removePendingMilestonesForWorker(orchId, event.threadId);
          }
          removeWokenRequests(
            (entry) =>
              entry.orchestratorThreadId === event.threadId ||
              entry.workerThreadId === event.threadId,
          );
          workerToOrchestrator.delete(event.threadId);
          for (const [workerId, orchId] of workerToOrchestrator.entries()) {
            if (orchId === event.threadId) {
              workerToOrchestrator.delete(workerId);
              pruneNotablePrStates(workerId);
            }
          }
          pruneNotablePrStates(event.threadId);
          return;
        }
        case "thread.deleted": {
          const affected = yield* findOrchestratorsForWorker(event.threadId);
          yield* ledger.clearWorker(event.threadId);
          yield* ledger.clearOrchestrator(event.threadId);
          pendingByOrchestrator.delete(event.threadId);
          for (const orchId of affected) {
            removePendingMilestonesForWorker(orchId, event.threadId);
          }
          removeWokenRequests(
            (entry) =>
              entry.orchestratorThreadId === event.threadId ||
              entry.workerThreadId === event.threadId,
          );
          workerToOrchestrator.delete(event.threadId);
          for (const [workerId, orchId] of workerToOrchestrator.entries()) {
            if (orchId === event.threadId) {
              workerToOrchestrator.delete(workerId);
              pruneNotablePrStates(workerId);
            }
          }
          pruneNotablePrStates(event.threadId);
          return;
        }
        case "message.updated": {
          if (event.payload.role !== "user" || event.payload.createdBy !== "user") return;
          const thread = yield* projections.findThread(event.threadId);
          if (thread === null) return;
          yield* recordHumanActivity(thread, event.occurredAt);
          return;
        }
        case "run.created": {
          const runMessage = yield* projections
            .getRunMessage(event.threadId, event.payload.id)
            .pipe(Effect.orElseSucceed(() => undefined));
          if (runMessage?.createdBy !== "user") return;
          const thread = yield* projections.findThread(event.threadId);
          if (thread === null) return;
          yield* recordHumanActivity(thread, event.occurredAt);
          return;
        }
        case "run.updated": {
          const status = event.payload.status;
          if (!TERMINAL_RUN_STATUSES.has(status as "completed" | "failed" | "interrupted")) {
            return;
          }
          const worker = yield* projections.findThread(event.threadId);
          if (!isActiveManagedWorker(worker)) return;

          const runMessage = yield* projections
            .getRunMessage(event.threadId, event.payload.id)
            .pipe(Effect.orElseSucceed(() => undefined));
          if (runMessage !== undefined && idleCompactionOf(runMessage) !== undefined) return;
          if (
            runMessage?.creationSource === "server" &&
            runMessage.notification?.source.kind === "system" &&
            runMessage.text.trim() === ""
          ) {
            return;
          }

          workerToOrchestrator.set(worker.id, worker.managedByThreadId);
          const existingEntry = yield* ledger.getEntry(worker.managedByThreadId, worker.id);
          if (existingEntry?.lastWokenRunId === event.payload.id) {
            return;
          }

          const label = workerLabelOf(worker);
          const outcome: OrchestrationV2Notification["outcome"] =
            status === "completed" ? "completed" : status === "failed" ? "failed" : "cancelled";
          yield* enqueueCoalescedMilestone(worker.managedByThreadId, {
            key: `run:${event.payload.id}`,
            projectId: worker.projectId,
            workerThreadId: worker.id,
            workerTitle: label,
            eventKind: "run_terminal",
            runId: event.payload.id,
            sequence,
            outcome,
            line: `Worker "${label}" (${worker.id}) run ${event.payload.id} ${status}.`,
            summaryFragment: `Worker "${label}" ${status}`,
          });
          return;
        }
        case "runtime-request.updated": {
          const request = event.payload;
          const isQuestion = request.kind === "user_input";
          const isApproval = APPROVAL_REQUEST_KINDS.has(
            request.kind as
              | "command"
              | "file-read"
              | "file-change"
              | "mcp-elicitation"
              | "permission",
          );
          if (!isQuestion && !isApproval) return;

          const worker = yield* projections.findThread(event.threadId);
          if (worker === null || worker.managedByThreadId == null) return;
          const orchestratorThreadId = worker.managedByThreadId;
          workerToOrchestrator.set(worker.id, orchestratorThreadId);

          if (request.status !== "pending") {
            wokenRequestKeys.delete(requestWakeKey(orchestratorThreadId, request.id));
            yield* cancelQueuedRequestWake(orchestratorThreadId, request.id);
            return;
          }
          if (!isActiveManagedWorker(worker)) return;

          const stored = yield* projections.getRuntimeRequest(event.threadId, request.id);
          if (stored !== undefined && stored.status !== "pending") {
            wokenRequestKeys.delete(requestWakeKey(orchestratorThreadId, request.id));
            yield* cancelQueuedRequestWake(orchestratorThreadId, request.id);
            return;
          }

          const orchestrator = yield* projections.findThread(orchestratorThreadId);
          if (!isActiveOrchestrator(orchestrator)) return;

          yield* wakeForRuntimeRequest(
            orchestrator,
            worker,
            stored ?? request,
            sequence,
            event.occurredAt,
          );
          return;
        }
        case "thread.pull-request-link-updated":
        case "thread.pull-request-synced": {
          const worker =
            event.type === "thread.pull-request-synced"
              ? event.payload
              : yield* projections.findThread(event.threadId);
          if (!isActiveManagedWorker(worker)) return;
          workerToOrchestrator.set(worker.id, worker.managedByThreadId);

          const links =
            event.type === "thread.pull-request-link-updated"
              ? [event.payload]
              : (event.payload.pullRequests ?? []);
          const label = workerLabelOf(worker);

          for (const link of links) {
            const stateKey = `${worker.id}:${link.host}:${link.repository}:${link.number}`;
            const notable = notablePullRequestStateOf(link);
            if (notable === null) {
              notablePrStates.delete(stateKey);
              continue;
            }
            if (notablePrStates.get(stateKey) === notable) {
              continue;
            }
            notablePrStates.set(stateKey, notable);
            const detail =
              notable === "merged"
                ? `PR #${link.number} merged`
                : notable === "closed"
                  ? `PR #${link.number} closed`
                  : `PR #${link.number} checks failing`;
            yield* enqueueCoalescedMilestone(worker.managedByThreadId, {
              key: `pr:${stateKey}:${notable}`,
              projectId: worker.projectId,
              workerThreadId: worker.id,
              workerTitle: label,
              eventKind: "pull_request",
              runId: null,
              sequence,
              outcome: notable === "checks_failing" ? "failed" : "completed",
              line: `Worker "${label}" (${worker.id}): ${detail} (${link.url}).`,
              summaryFragment: `Worker "${label}": ${detail}`,
              prStateKey: stateKey,
            });
          }
          return;
        }
        default:
          return;
      }
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestrator thread reactor event handling failed", {
            eventType: event.type,
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const lockKeysOf = Effect.fnUntraced(function* (event: OrchestrationV2DomainEvent) {
    switch (event.type) {
      case "thread.created": {
        return event.payload.managedByThreadId != null && event.payload.role !== "orchestrator"
          ? [event.payload.managedByThreadId]
          : [];
      }
      case "thread.metadata-updated": {
        if (event.payload.managedByThreadId === undefined) {
          if (!workerToOrchestrator.has(event.threadId) && !hasNotablePrStates(event.threadId)) {
            return [];
          }
        }
        const affected = yield* findOrchestratorsForWorker(event.threadId);
        if (event.payload.managedByThreadId == null) {
          if (affected.length === 0 && !hasNotablePrStates(event.threadId)) {
            return [];
          }
          return affected.length > 0 ? affected : [event.threadId];
        }
        const nextOrchestratorId = event.payload.managedByThreadId;
        const stale = affected.filter((id) => id !== nextOrchestratorId);
        if (stale.length === 0) {
          return workerToOrchestrator.get(event.threadId) === nextOrchestratorId
            ? []
            : [nextOrchestratorId];
        }
        return [...stale, nextOrchestratorId];
      }
      case "thread.archived":
      case "thread.deleted": {
        const thread = yield* projections.findThread(event.threadId);
        const affected = yield* findOrchestratorsForWorker(event.threadId);
        const keys: Array<ThreadId> = [event.threadId, ...affected];
        if (thread?.managedByThreadId != null) {
          keys.push(thread.managedByThreadId);
        }
        return keys;
      }
      case "message.updated": {
        if (event.payload.role !== "user" || event.payload.createdBy !== "user") return [];
        const thread = yield* projections.findThread(event.threadId);
        if (thread === null) return [];
        const key = thread.role === "orchestrator" ? thread.id : (thread.managedByThreadId ?? null);
        return key === null ? [] : [key];
      }
      case "run.created": {
        const thread = yield* projections.findThread(event.threadId);
        if (thread === null) return [];
        const key = thread.role === "orchestrator" ? thread.id : (thread.managedByThreadId ?? null);
        return key === null ? [] : [key];
      }
      case "run.updated": {
        if (
          !TERMINAL_RUN_STATUSES.has(event.payload.status as "completed" | "failed" | "interrupted")
        ) {
          return [];
        }
        const thread = yield* projections.findThread(event.threadId);
        const key =
          thread !== null && thread.role !== "orchestrator"
            ? (thread.managedByThreadId ?? null)
            : null;
        return key === null ? [] : [key];
      }
      case "runtime-request.updated": {
        if (
          event.payload.kind !== "user_input" &&
          !APPROVAL_REQUEST_KINDS.has(
            event.payload.kind as
              | "command"
              | "file-read"
              | "file-change"
              | "mcp-elicitation"
              | "permission",
          )
        ) {
          return [];
        }
        const thread = yield* projections.findThread(event.threadId);
        const key =
          thread !== null && thread.role !== "orchestrator"
            ? (thread.managedByThreadId ?? null)
            : null;
        return key === null ? [] : [key];
      }
      case "thread.pull-request-synced": {
        const key =
          event.payload.role !== "orchestrator" ? (event.payload.managedByThreadId ?? null) : null;
        return key === null ? [] : [key];
      }
      case "thread.pull-request-link-updated": {
        const thread = yield* projections.findThread(event.threadId);
        const key =
          thread !== null && thread.role !== "orchestrator"
            ? (thread.managedByThreadId ?? null)
            : null;
        return key === null ? [] : [key];
      }
      default:
        return [];
    }
  });

  const handle: OrchestratorThreadReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event, sequence) {
      const keys = yield* lockKeysOf(event);
      if (keys.length === 0) return;
      yield* withLocks(keys, handleLocked(event, sequence ?? eventSequenceOf(event)));
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("resolving orchestrator lock key failed", {
            eventType: event.type,
            threadId: event.threadId,
            cause,
          }),
        ),
      ),
  );

  const reconcileStartup = Effect.fn("OrchestratorThreadReactor.reconcileStartup")(function* () {
    const workers = yield* projections.listActiveManagedWorkers().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("listing managed workers during orchestrator startup failed", {
          cause,
        }).pipe(Effect.as([] as ReadonlyArray<OrchestrationV2AppThread>)),
      ),
    );
    for (const candidate of workers) {
      if (!isActiveManagedWorker(candidate)) continue;
      const orchestratorThreadId = candidate.managedByThreadId;
      yield* orchestratorLock
        .withLock(
          orchestratorThreadId,
          Effect.gen(function* () {
            const worker = yield* projections.findThread(candidate.id);
            if (
              !isActiveManagedWorker(worker) ||
              worker.managedByThreadId !== orchestratorThreadId
            ) {
              return;
            }
            const orchestrator = yield* projections.findThread(orchestratorThreadId);
            if (!isActiveOrchestrator(orchestrator)) return;

            workerToOrchestrator.set(worker.id, orchestratorThreadId);
            const records = yield* projections.getThreadRecords(worker.id, [
              "runs",
              "runtimeRequests",
            ]);
            const now = yield* DateTime.now;

            for (const request of records.runtimeRequests) {
              if (request.status !== "pending") continue;
              const isQuestion = request.kind === "user_input";
              const isApproval = APPROVAL_REQUEST_KINDS.has(
                request.kind as
                  | "command"
                  | "file-read"
                  | "file-change"
                  | "mcp-elicitation"
                  | "permission",
              );
              if (!isQuestion && !isApproval) continue;
              yield* wakeForRuntimeRequest(orchestrator, worker, request, 0, now).pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("reconciling pending worker runtime request failed", {
                    orchestratorThreadId,
                    workerThreadId: worker.id,
                    requestId: request.id,
                    cause,
                  }),
                ),
              );
            }

            const latestTerminalRun = records.runs
              .filter((run) =>
                TERMINAL_RUN_STATUSES.has(run.status as "completed" | "failed" | "interrupted"),
              )
              .toSorted((a, b) => b.ordinal - a.ordinal)[0];
            if (latestTerminalRun === undefined) return;

            const runAt = latestTerminalRun.completedAt ?? latestTerminalRun.requestedAt;
            if (DateTime.toEpochMillis(runAt) < DateTime.toEpochMillis(orchestrator.createdAt)) {
              return;
            }

            const runMessage = yield* projections
              .getRunMessage(worker.id, latestTerminalRun.id)
              .pipe(Effect.orElseSucceed(() => undefined));
            if (runMessage !== undefined && idleCompactionOf(runMessage) !== undefined) return;
            if (
              runMessage?.creationSource === "server" &&
              runMessage.notification?.source.kind === "system" &&
              runMessage.text.trim() === ""
            ) {
              return;
            }

            const existingEntry = yield* ledger.getEntry(orchestratorThreadId, worker.id);
            if (existingEntry?.lastWokenRunId === latestTerminalRun.id) {
              return;
            }

            const singleRunKey = `run:${latestTerminalRun.id}`;
            const singleRunBatchHash = hashKey(`${orchestratorThreadId}:${singleRunKey}`);
            const singleRunMessageId = MessageId.make(
              `message:orchestrator-worker-wake:${orchestratorThreadId}:${singleRunBatchHash}`,
            );
            const existingWakeMessages = yield* projections
              .getMessagesById(orchestratorThreadId, [singleRunMessageId])
              .pipe(Effect.orElseSucceed(() => new Map<MessageId, unknown>()));
            if (existingWakeMessages.has(singleRunMessageId)) {
              return;
            }

            const label = workerLabelOf(worker);
            const status = latestTerminalRun.status;
            const outcome: OrchestrationV2Notification["outcome"] =
              status === "completed" ? "completed" : status === "failed" ? "failed" : "cancelled";
            yield* enqueueCoalescedMilestone(orchestratorThreadId, {
              key: singleRunKey,
              projectId: worker.projectId,
              workerThreadId: worker.id,
              workerTitle: label,
              eventKind: "run_terminal",
              runId: latestTerminalRun.id,
              sequence: 0,
              outcome,
              line: `Worker "${label}" (${worker.id}) run ${latestTerminalRun.id} ${status}.`,
              summaryFragment: `Worker "${label}" ${status}`,
            });
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("reconciling managed worker during orchestrator startup failed", {
              orchestratorThreadId,
              workerThreadId: candidate.id,
              cause,
            }),
          ),
        );
    }
  });

  const start: OrchestratorThreadReactor["Service"]["start"] = Effect.fn(
    "OrchestratorThreadReactor.start",
  )(function* () {
    const streamFibers = yield* FiberSet.make<void, never>();
    const retrySchedule = Schedule.exponential(Duration.millis(250)).pipe(
      Schedule.modifyDelay(({ duration }) =>
        Effect.succeed(Duration.min(duration, Duration.seconds(5))),
      ),
    );

    const processStoredEvent = (stored: {
      readonly event: OrchestrationV2DomainEvent;
      readonly sequence: number;
    }) =>
      lockKeysOf(stored.event).pipe(
        Effect.flatMap((keys) => {
          if (keys.length === 0) return Effect.void;
          const runLocked = withLocks(keys, handleLocked(stored.event, stored.sequence));
          // Topology changes act as ordering barriers on the stream fiber so subsequent events
          // cannot overtake rebind, detach, archive, or delete cleanup.
          if (isTopologyEvent(stored.event)) {
            return runLocked;
          }
          return FiberSet.run(streamFibers, runLocked, {
            startImmediately: true,
          }).pipe(Effect.asVoid);
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning("resolving orchestrator lock key failed", {
            eventType: stored.event.type,
            threadId: stored.event.threadId,
            cause,
          }),
        ),
      );

    let pendingInitialStream = yield* engine
      .openLiveStoredEvents()
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("opening orchestrator live event stream failed", { error }).pipe(
            Effect.as(undefined),
          ),
        ),
      );
    let reconnectAttempt = 0;

    yield* forkParked(
      Effect.suspend(() => {
        const initial = pendingInitialStream;
        pendingInitialStream = undefined;
        const isReconnect = reconnectAttempt > 0;
        reconnectAttempt += 1;
        return Effect.gen(function* () {
          const liveEvents = initial ?? (yield* engine.openLiveStoredEvents());
          if (isReconnect) {
            yield* reconcileStartup();
          }
          yield* Stream.runForEach(liveEvents, processStoredEvent);
        });
      }).pipe(
        Effect.tapError((error) =>
          Effect.logWarning("orchestrator thread reactor event stream failed; retrying", {
            error,
          }),
        ),
        Effect.retry(retrySchedule),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("orchestrator thread reactor event stream stopped", { cause }),
        ),
      ),
    );

    yield* reconcileStartup();
  });

  return OrchestratorThreadReactor.of({ start, handle });
});

export const layer = Layer.effect(OrchestratorThreadReactor, make());

export const layerWithConfig = (config: OrchestratorThreadReactorConfig) =>
  Layer.effect(OrchestratorThreadReactor, make(config));
