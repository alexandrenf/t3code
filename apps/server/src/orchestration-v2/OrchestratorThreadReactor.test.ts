import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  IDLE_COMPACTION_TEXT,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as OrchestratorThreadReactor from "./OrchestratorThreadReactor.ts";
import * as ProjectOrchestratorLedger from "./ProjectOrchestratorLedger.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const NOW_MS = Date.parse("2026-11-30T12:00:00.000Z");
const projectId = ProjectId.make("project:orchestrator-reactor");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };

const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for reactor tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

function makeTestLayer(config: OrchestratorThreadReactor.OrchestratorThreadReactorConfig = {}) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerProjection = ProjectionStore.layer.pipe(Layer.provide(layerDatabase));
  const layerLedger = ProjectOrchestratorLedger.layer.pipe(Layer.provide(layerDatabase));
  const layerHarness = ProviderReplayHarness.layerWithRegistry(
    { name: "orchestrator-reactor" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const layerCore = Layer.mergeAll(layerDatabase, layerProjection, layerLedger, layerHarness);
  return OrchestratorThreadReactor.layerWithConfig(config).pipe(Layer.provideMerge(layerCore));
}

function makeSpanQueue(spanName: string) {
  return Effect.gen(function* () {
    const queue = yield* Queue.unbounded<void>();
    const tracer = Tracer.make({
      span(options) {
        const span = new Tracer.NativeSpan(options);
        const end = span.end.bind(span);
        span.end = (...args) => {
          end(...args);
          if (span.name === spanName) {
            Queue.offerUnsafe(queue, undefined);
          }
        };
        return span;
      },
    });
    return { queue, tracer };
  });
}

const createThread = Effect.fn(function* (input: {
  readonly id: ThreadId;
  readonly title: string;
  readonly role?: "standard" | "orchestrator" | "worker";
  readonly managedByThreadId?: ThreadId;
}) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`cmd:create:${input.id}`),
    threadId: input.id,
    projectId,
    title: input.title,
    ...(input.role === undefined ? {} : { role: input.role }),
    ...(input.managedByThreadId === undefined
      ? {}
      : { managedByThreadId: input.managedByThreadId }),
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});

function makeRunEvent(input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly status: OrchestrationV2Run["status"];
  readonly occurredAt: DateTime.Utc;
  readonly userMessageId?: MessageId;
}): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`event:run:${input.runId}:${input.status}`),
    type: "run.updated",
    threadId: input.threadId,
    runId: input.runId,
    occurredAt: input.occurredAt,
    payload: {
      id: input.runId,
      threadId: input.threadId,
      ordinal: input.ordinal,
      providerInstanceId: instanceId,
      modelSelection,
      providerThreadId: null,
      userMessageId: input.userMessageId ?? MessageId.make(`msg:${input.runId}`),
      rootNodeId: null,
      activeAttemptId: null,
      status: input.status,
      requestedAt: input.occurredAt,
      startedAt: input.occurredAt,
      completedAt: ["completed", "failed", "interrupted"].includes(input.status)
        ? input.occurredAt
        : null,
      checkpointId: null,
      contextHandoffId: null,
    },
  };
}

function makePullRequestLink(
  number: number,
  state: "open" | "closed" | "merged",
  checksState: "passing" | "failing" | "pending" = "passing",
): ThreadPullRequestLink {
  const iso = "2026-11-30T12:00:00.000Z";
  return {
    host: "github.com",
    repository: "owner/repo",
    number,
    url: `https://github.com/owner/repo/pull/${number}`,
    source: "manual",
    linkedAt: iso,
    snapshot: {
      state,
      title: `PR #${number}`,
      headBranch: `feat/pr-${number}`,
      baseBranch: "main",
      isDraft: false,
      updatedAt: iso,
      syncedAt: iso,
      checksState,
    },
    stack: null,
  };
}

describe("OrchestratorThreadReactor", () => {
  it.effect(
    "coalesces multiple workers finishing within the debounce window into one orchestrator wake and preserves snooze/title",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const { queue: flushed, tracer } = yield* makeSpanQueue(
          "OrchestratorThreadReactor.flushBatch",
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const reactor = yield* OrchestratorThreadReactor.OrchestratorThreadReactor;

          const orchId = ThreadId.make("thread:orch:coalesce");
          const worker1Id = ThreadId.make("thread:worker:coalesce-1");
          const worker2Id = ThreadId.make("thread:worker:coalesce-2");

          yield* createThread({ id: orchId, title: "Project Orchestrator", role: "orchestrator" });
          yield* createThread({
            id: worker1Id,
            title: "Worker One",
            role: "worker",
            managedByThreadId: orchId,
          });
          yield* createThread({
            id: worker2Id,
            title: "Worker Two",
            role: "worker",
            managedByThreadId: orchId,
          });

          // Snooze orchestrator to verify project_worker wakes do not break user snoozes.
          const snoozedUntil = DateTime.formatIso(DateTime.makeUnsafe(NOW_MS + 60 * 60_000));
          yield* orchestrator.dispatch({
            type: "thread.snooze",
            commandId: CommandId.make("cmd:snooze-orch"),
            threadId: orchId,
            snoozedUntil,
          });

          const now = yield* DateTime.now;
          yield* reactor.handle(
            makeRunEvent({
              threadId: worker1Id,
              runId: RunId.make("run:w1:1"),
              ordinal: 1,
              status: "completed",
              occurredAt: now,
            }),
          );

          // Advance part of the window (500ms < 1500ms); second worker finishes in the same window.
          yield* TestClock.adjust(Duration.millis(500));
          const midProjection = yield* projections.getThreadProjection(orchId);
          assert.equal(midProjection.messages.length, 0);

          yield* reactor.handle(
            makeRunEvent({
              threadId: worker2Id,
              runId: RunId.make("run:w2:1"),
              ordinal: 1,
              status: "failed",
              occurredAt: yield* DateTime.now,
            }),
          );

          // Advance remaining 1000ms to flush the coalesced batch.
          yield* TestClock.adjust(Duration.millis(1_000));
          yield* Queue.take(flushed);

          const after = yield* projections.getThreadProjection(orchId);
          assert.equal(after.messages.length, 1);
          const wake = after.messages[0]!;
          assert.equal(wake.createdBy, "agent");
          assert.equal(wake.creationSource, "server");
          assert.equal(wake.notification?.source.kind, "project_worker");
          if (wake.notification?.source.kind === "project_worker") {
            assert.equal(wake.notification.source.projectId, projectId);
            assert.equal(wake.notification.source.eventKind, "run_terminal");
            assert.deepEqual(wake.notification.source.workerThreadIds, [worker1Id, worker2Id]);
          }
          assert.equal(wake.notification?.outcome, "failed");
          assert.isNotNull(after.thread.snoozedUntil);
          assert.isUndefined(after.thread.titleRegeneration);

          // Idle compaction runs on workers must be skipped.
          const compactMsgId = MessageId.make("msg:worker1:compact");
          const compactRunId = RunId.make("run:worker1:compact");
          const compactNow = yield* DateTime.now;
          yield* projections.apply({
            id: EventId.make("event:worker1:compact-msg"),
            type: "message.updated",
            threadId: worker1Id,
            runId: compactRunId,
            occurredAt: compactNow,
            payload: {
              id: compactMsgId,
              threadId: worker1Id,
              runId: compactRunId,
              nodeId: null,
              role: "user",
              text: IDLE_COMPACTION_TEXT,
              attachments: [],
              streaming: false,
              idleCompaction: "beforeCacheExpires",
              createdBy: "agent",
              creationSource: "server",
              createdAt: compactNow,
              updatedAt: compactNow,
            },
          });
          yield* projections.apply({
            id: EventId.make("event:worker1:compact-run"),
            type: "run.created",
            threadId: worker1Id,
            runId: compactRunId,
            occurredAt: compactNow,
            payload: {
              id: compactRunId,
              threadId: worker1Id,
              ordinal: 2,
              providerInstanceId: instanceId,
              modelSelection,
              providerThreadId: null,
              userMessageId: compactMsgId,
              rootNodeId: null,
              activeAttemptId: null,
              status: "completed",
              requestedAt: compactNow,
              startedAt: compactNow,
              completedAt: compactNow,
              checkpointId: null,
              contextHandoffId: null,
            },
          });
          yield* reactor.handle(
            makeRunEvent({
              threadId: worker1Id,
              runId: compactRunId,
              ordinal: 2,
              status: "completed",
              occurredAt: compactNow,
              userMessageId: compactMsgId,
            }),
          );
          yield* TestClock.adjust(Duration.millis(2_000));
          const afterCompact = yield* projections.getThreadProjection(orchId);
          assert.equal(afterCompact.messages.length, 1);
        }).pipe(
          Effect.provide(makeTestLayer({ coalesceWindowMs: 1_500 })),
          Effect.withTracer(tracer),
        );
      }),
  );

  it.effect(
    "wakes orchestrator immediately for pending worker user_input/approval and cancels queued wake on resolution",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const reactor = yield* OrchestratorThreadReactor.OrchestratorThreadReactor;

        const orchId = ThreadId.make("thread:orch:requests");
        const workerId = ThreadId.make("thread:worker:requests");

        yield* createThread({ id: orchId, title: "Project Orchestrator", role: "orchestrator" });
        yield* createThread({
          id: workerId,
          title: "Blocked Worker",
          role: "worker",
          managedByThreadId: orchId,
        });

        // Start a run on the orchestrator so incoming wakes enter queued status.
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("cmd:orch:active-msg"),
          threadId: orchId,
          messageId: MessageId.make("msg:orch:active"),
          text: "Coordinate workers",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "user",
          creationSource: "web",
        });

        const now = yield* DateTime.now;
        const questionId = RuntimeRequestId.make("req:worker:question-1");
        const pendingQuestion: OrchestrationV2RuntimeRequest = {
          id: questionId,
          nodeId: NodeId.make("node:worker:q1"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: now,
          resolvedAt: null,
        };
        const questionEvent: OrchestrationV2DomainEvent = {
          id: EventId.make("event:worker:q1:pending"),
          type: "runtime-request.updated",
          threadId: workerId,
          occurredAt: now,
          payload: pendingQuestion,
        };
        yield* projections.apply(questionEvent);
        yield* reactor.handle(questionEvent);

        const expectedQuestionMessageId = MessageId.make(
          `message:orchestrator-worker-request:${orchId}:${questionId}`,
        );
        const afterQuestion = yield* projections.getThreadProjection(orchId);
        const questionMsg = afterQuestion.messages.find(
          (msg) => msg.id === expectedQuestionMessageId,
        );
        assert.isDefined(questionMsg);
        assert.include(questionMsg.text, "t3_pending_request");
        assert.equal(questionMsg.notification?.source.kind, "project_worker");
        if (questionMsg.notification?.source.kind === "project_worker") {
          assert.equal(questionMsg.notification.source.eventKind, "question_pending");
        }
        const queuedQuestionRun = afterQuestion.runs.find(
          (run) => run.userMessageId === expectedQuestionMessageId,
        );
        assert.equal(queuedQuestionRun?.status, "queued");

        // Resolving the question cancels the still-queued orchestrator wake.
        const resolvedEvent: OrchestrationV2DomainEvent = {
          id: EventId.make("event:worker:q1:resolved"),
          type: "runtime-request.updated",
          threadId: workerId,
          occurredAt: now,
          payload: { ...pendingQuestion, status: "resolved", resolvedAt: now },
        };
        yield* projections.apply(resolvedEvent);
        yield* reactor.handle(resolvedEvent);

        const afterResolve = yield* projections.getThreadProjection(orchId);
        const cancelledRun = afterResolve.runs.find((run) => run.id === queuedQuestionRun!.id);
        assert.equal(cancelledRun?.status, "cancelled");

        // Pending approval wakes with escalation guidance.
        const approvalId = RuntimeRequestId.make("req:worker:approval-1");
        const approvalEvent: OrchestrationV2DomainEvent = {
          id: EventId.make("event:worker:a1:pending"),
          type: "runtime-request.updated",
          threadId: workerId,
          occurredAt: now,
          payload: {
            id: approvalId,
            nodeId: NodeId.make("node:worker:a1"),
            providerTurnId: null,
            nativeRequestRef: null,
            kind: "command",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: now,
            resolvedAt: null,
          },
        };
        yield* projections.apply(approvalEvent);
        yield* reactor.handle(approvalEvent);

        const afterApproval = yield* projections.getThreadProjection(orchId);
        const approvalMsg = afterApproval.messages.find(
          (msg) =>
            msg.id ===
            MessageId.make(`message:orchestrator-worker-request:${orchId}:${approvalId}`),
        );
        assert.isDefined(approvalMsg);
        assert.include(approvalMsg.text.toLowerCase(), "approval");
        if (approvalMsg.notification?.source.kind === "project_worker") {
          assert.equal(approvalMsg.notification.source.eventKind, "approval_pending");
        }
      }).pipe(Effect.provide(makeTestLayer({ coalesceWindowMs: 1_500 }))),
  );

  it.effect("produces zero wakes for muted workers across runs, requests, and PR updates", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const reactor = yield* OrchestratorThreadReactor.OrchestratorThreadReactor;

      const orchId = ThreadId.make("thread:orch:muted");
      const workerId = ThreadId.make("thread:worker:muted");

      yield* createThread({ id: orchId, title: "Project Orchestrator", role: "orchestrator" });
      yield* createThread({
        id: workerId,
        title: "Muted Worker",
        role: "worker",
        managedByThreadId: orchId,
      });

      yield* orchestrator.dispatch({
        type: "thread.metadata.update",
        commandId: CommandId.make("cmd:mute-worker"),
        threadId: workerId,
        orchestratorMuted: true,
      });

      const now = yield* DateTime.now;
      yield* reactor.handle(
        makeRunEvent({
          threadId: workerId,
          runId: RunId.make("run:muted:1"),
          ordinal: 1,
          status: "completed",
          occurredAt: now,
        }),
      );
      yield* reactor.handle({
        id: EventId.make("event:muted:question"),
        type: "runtime-request.updated",
        threadId: workerId,
        occurredAt: now,
        payload: {
          id: RuntimeRequestId.make("req:muted:q1"),
          nodeId: NodeId.make("node:muted:q1"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "user_input",
          status: "pending",
          responseCapability: { type: "message" },
          createdAt: now,
          resolvedAt: null,
        },
      });
      yield* reactor.handle({
        id: EventId.make("event:muted:pr"),
        type: "thread.pull-request-link-updated",
        threadId: workerId,
        occurredAt: now,
        payload: makePullRequestLink(42, "merged"),
      });

      yield* TestClock.adjust(Duration.millis(5_000));
      const projection = yield* projections.getThreadProjection(orchId);
      assert.equal(projection.messages.length, 0);
    }).pipe(Effect.provide(makeTestLayer({ coalesceWindowMs: 1_000 }))),
  );

  it.effect("coalesces notable PR state transitions and ignores unchanged or passing syncs", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(NOW_MS);
      const { queue: flushed, tracer } = yield* makeSpanQueue(
        "OrchestratorThreadReactor.flushBatch",
      );

      yield* Effect.gen(function* () {
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const reactor = yield* OrchestratorThreadReactor.OrchestratorThreadReactor;

        const orchId = ThreadId.make("thread:orch:pr");
        const workerId = ThreadId.make("thread:worker:pr");

        yield* createThread({ id: orchId, title: "Project Orchestrator", role: "orchestrator" });
        yield* createThread({
          id: workerId,
          title: "PR Worker",
          role: "worker",
          managedByThreadId: orchId,
        });

        const now = yield* DateTime.now;
        // Open passing PR is not notable -> 0 wakes.
        yield* reactor.handle({
          id: EventId.make("event:pr:open-passing"),
          type: "thread.pull-request-link-updated",
          threadId: workerId,
          occurredAt: now,
          payload: makePullRequestLink(7, "open", "passing"),
        });
        yield* TestClock.adjust(Duration.millis(1_000));
        assert.equal((yield* projections.getThreadProjection(orchId)).messages.length, 0);

        // Failing checks -> notable wake.
        yield* reactor.handle({
          id: EventId.make("event:pr:failing-1"),
          type: "thread.pull-request-link-updated",
          threadId: workerId,
          occurredAt: yield* DateTime.now,
          payload: makePullRequestLink(7, "open", "failing"),
        });
        yield* TestClock.adjust(Duration.millis(1_000));
        yield* Queue.take(flushed);

        const afterFail = yield* projections.getThreadProjection(orchId);
        assert.equal(afterFail.messages.length, 1);
        assert.equal(afterFail.messages[0]!.notification?.outcome, "failed");
        if (afterFail.messages[0]!.notification?.source.kind === "project_worker") {
          assert.equal(afterFail.messages[0]!.notification.source.eventKind, "pull_request");
        }

        // Duplicate failing sync -> ignored.
        yield* reactor.handle({
          id: EventId.make("event:pr:failing-dup"),
          type: "thread.pull-request-link-updated",
          threadId: workerId,
          occurredAt: yield* DateTime.now,
          payload: makePullRequestLink(7, "open", "failing"),
        });
        yield* TestClock.adjust(Duration.millis(1_000));
        assert.equal((yield* projections.getThreadProjection(orchId)).messages.length, 1);

        // Merged -> notable wake.
        yield* reactor.handle({
          id: EventId.make("event:pr:merged"),
          type: "thread.pull-request-link-updated",
          threadId: workerId,
          occurredAt: yield* DateTime.now,
          payload: makePullRequestLink(7, "merged", "passing"),
        });
        yield* TestClock.adjust(Duration.millis(1_000));
        yield* Queue.take(flushed);

        const afterMerged = yield* projections.getThreadProjection(orchId);
        assert.equal(afterMerged.messages.length, 2);
        assert.equal(afterMerged.messages[1]!.notification?.outcome, "completed");
      }).pipe(
        Effect.provide(makeTestLayer({ coalesceWindowMs: 1_000 })),
        Effect.withTracer(tracer),
      );
    }),
  );

  it.effect(
    "trips circuit breaker after threshold, emits one notice, and resets on human activity without waking orchestrator",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const { queue: flushed, tracer } = yield* makeSpanQueue(
          "OrchestratorThreadReactor.flushBatch",
        );

        yield* Effect.gen(function* () {
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const ledger = yield* ProjectOrchestratorLedger.ProjectOrchestratorLedger;
          const reactor = yield* OrchestratorThreadReactor.OrchestratorThreadReactor;

          const orchId = ThreadId.make("thread:orch:breaker");
          const workerId = ThreadId.make("thread:worker:breaker");

          yield* createThread({ id: orchId, title: "Project Orchestrator", role: "orchestrator" });
          yield* createThread({
            id: workerId,
            title: "Looping Worker",
            role: "worker",
            managedByThreadId: orchId,
          });

          // Threshold = 2: wakes 1 & 2 succeed; wake 3 trips breaker (emits 1 notice); wake 4 is suppressed.
          for (let ordinal = 1; ordinal <= 4; ordinal += 1) {
            yield* reactor.handle(
              makeRunEvent({
                threadId: workerId,
                runId: RunId.make(`run:breaker:${ordinal}`),
                ordinal,
                status: "completed",
                occurredAt: yield* DateTime.now,
              }),
            );
            yield* TestClock.adjust(Duration.millis(1_000));
            yield* Queue.take(flushed);
          }

          const afterTrip = yield* projections.getThreadProjection(orchId);
          // 2 normal wakes + 1 breaker-tripped notice = 3 messages; 4th was suppressed.
          assert.equal(afterTrip.messages.length, 3);
          const breakerNotice = afterTrip.messages[2]!;
          assert.equal(breakerNotice.notification?.source.kind, "project_worker");
          if (breakerNotice.notification?.source.kind === "project_worker") {
            assert.equal(breakerNotice.notification.source.eventKind, "user_intervention");
          }
          const trippedEntry = yield* ledger.getEntry(orchId, workerId);
          assert.isNotNull(trippedEntry?.breakerTrippedAt);

          // Human sends a message on the worker: resets breaker and does NOT wake orchestrator.
          const humanAt = yield* DateTime.now;
          yield* reactor.handle({
            id: EventId.make("event:worker:human-steer"),
            type: "message.updated",
            threadId: workerId,
            occurredAt: humanAt,
            payload: {
              id: MessageId.make("msg:worker:human-steer"),
              threadId: workerId,
              runId: null,
              nodeId: null,
              role: "user",
              text: "Try a different approach",
              attachments: [],
              streaming: false,
              createdBy: "user",
              creationSource: "web",
              createdAt: humanAt,
              updatedAt: humanAt,
            },
          });

          const resetEntry = yield* ledger.getEntry(orchId, workerId);
          assert.equal(resetEntry?.consecutiveAutoTurns, 0);
          assert.isNull(resetEntry?.breakerTrippedAt);
          assert.equal((yield* projections.getThreadProjection(orchId)).messages.length, 3);

          // Next worker completion is allowed again.
          yield* reactor.handle(
            makeRunEvent({
              threadId: workerId,
              runId: RunId.make("run:breaker:5"),
              ordinal: 5,
              status: "completed",
              occurredAt: yield* DateTime.now,
            }),
          );
          yield* TestClock.adjust(Duration.millis(1_000));
          yield* Queue.take(flushed);

          const afterResetWake = yield* projections.getThreadProjection(orchId);
          assert.equal(afterResetWake.messages.length, 4);
          if (afterResetWake.messages[3]!.notification?.source.kind === "project_worker") {
            assert.equal(afterResetWake.messages[3]!.notification.source.eventKind, "run_terminal");
          }
        }).pipe(
          Effect.provide(makeTestLayer({ coalesceWindowMs: 1_000, maxConsecutiveAutoTurns: 2 })),
          Effect.withTracer(tracer),
        );
      }),
  );

  it.effect(
    "enforces attach/detach invariants in Orchestrator thread.metadata.update and queries managed workers",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;

        const orch1Id = ThreadId.make("thread:orch:invariants-1");
        const orch2Id = ThreadId.make("thread:orch:invariants-2");
        const standardId = ThreadId.make("thread:standard:attachable");
        const archivedWorkerId = ThreadId.make("thread:worker:archived");
        const subagentId = ThreadId.make("thread:subagent:blocked");
        const sideChatId = ThreadId.make("thread:sidechat:blocked");

        yield* createThread({ id: orch1Id, title: "Orchestrator 1", role: "orchestrator" });
        yield* createThread({ id: orch2Id, title: "Orchestrator 2", role: "orchestrator" });
        yield* createThread({ id: standardId, title: "Standard Worker" });
        yield* createThread({
          id: archivedWorkerId,
          title: "Archived Worker",
          role: "worker",
          managedByThreadId: orch1Id,
        });
        yield* orchestrator.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("cmd:archive-worker"),
          threadId: archivedWorkerId,
        });

        const now = yield* DateTime.now;
        const makeSyntheticThread = (
          id: ThreadId,
          lineage: OrchestrationV2AppThread["lineage"],
        ): OrchestrationV2AppThread => ({
          id,
          projectId,
          title: id,
          createdBy: "agent",
          creationSource: "server",
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          activeProviderThreadId: null,
          lineage,
          forkedFrom: null,
          createdAt: now,
          updatedAt: now,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
        });

        yield* projections.apply({
          id: EventId.make("event:create-subagent"),
          type: "thread.created",
          threadId: subagentId,
          occurredAt: now,
          payload: makeSyntheticThread(subagentId, {
            parentThreadId: standardId,
            relationshipToParent: "subagent",
            rootThreadId: standardId,
          }),
        });
        yield* projections.apply({
          id: EventId.make("event:create-sidechat"),
          type: "thread.created",
          threadId: sideChatId,
          occurredAt: now,
          payload: makeSyntheticThread(sideChatId, {
            parentThreadId: standardId,
            relationshipToParent: "fork",
            rootThreadId: standardId,
            sideChat: true,
          }),
        });

        // Self-attach rejected.
        const selfAttach = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("cmd:self-attach"),
            threadId: standardId,
            managedByThreadId: standardId,
          })
          .pipe(Effect.flip);
        assert.equal(selfAttach._tag, "OrchestratorDispatchError");

        // Orchestrator-of-orchestrator cycle rejected.
        const orchCycle = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("cmd:orch-cycle"),
            threadId: orch2Id,
            managedByThreadId: orch1Id,
          })
          .pipe(Effect.flip);
        assert.equal(orchCycle._tag, "OrchestratorDispatchError");

        // Subagent attach rejected.
        const subagentAttach = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("cmd:subagent-attach"),
            threadId: subagentId,
            managedByThreadId: orch1Id,
          })
          .pipe(Effect.flip);
        assert.equal(subagentAttach._tag, "OrchestratorDispatchError");

        // Side-chat attach rejected.
        const sideChatAttach = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("cmd:sidechat-attach"),
            threadId: sideChatId,
            managedByThreadId: orch1Id,
          })
          .pipe(Effect.flip);
        assert.equal(sideChatAttach._tag, "OrchestratorDispatchError");

        // Valid attach promotes to worker; listManagedWorkers returns only active non-archived workers.
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("cmd:attach-standard"),
          threadId: standardId,
          managedByThreadId: orch1Id,
        });
        const attached = yield* projections.getThread(standardId);
        assert.equal(attached.managedByThreadId, orch1Id);
        assert.equal(attached.role, "worker");

        const managedWorkers = yield* projections.listManagedWorkers(orch1Id);
        assert.deepEqual(
          managedWorkers.map((worker) => worker.id),
          [standardId],
        );

        // Worker-of-worker attach rejected.
        const worker2Id = ThreadId.make("thread:standard:nested-worker");
        yield* createThread({ id: worker2Id, title: "Nested candidate" });
        const workerOfWorker = yield* orchestrator
          .dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("cmd:worker-of-worker"),
            threadId: worker2Id,
            managedByThreadId: standardId,
          })
          .pipe(Effect.flip);
        assert.equal(workerOfWorker._tag, "OrchestratorDispatchError");

        // Mute, then detach resets role -> "standard" and orchestratorMuted -> false.
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("cmd:mute-attached"),
          threadId: standardId,
          orchestratorMuted: true,
        });
        assert.isTrue((yield* projections.getThread(standardId)).orchestratorMuted);

        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("cmd:detach-standard"),
          threadId: standardId,
          managedByThreadId: null,
        });
        const detached = yield* projections.getThread(standardId);
        assert.isNull(detached.managedByThreadId);
        assert.equal(detached.role, "standard");
        assert.isFalse(detached.orchestratorMuted);
        assert.deepEqual(yield* projections.listManagedWorkers(orch1Id), []);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "excludes orchestrator threads from getSettlementCandidates even without autoSettleDisabledAt",
    () =>
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        const old = DateTime.makeUnsafe("2026-09-01T00:00:00.000Z");

        const orchId = ThreadId.make("thread:settlement:orchestrator");
        const standardId = ThreadId.make("thread:settlement:standard");

        const applyThread = (id: ThreadId, role?: "orchestrator" | "standard") =>
          store.apply({
            id: EventId.make(`event:create:${id}`),
            type: "thread.created",
            threadId: id,
            occurredAt: old,
            payload: {
              createdBy: "user",
              creationSource: "web",
              id,
              projectId,
              title: id,
              ...(role === undefined ? {} : { role }),
              providerInstanceId: instanceId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
              forkedFrom: null,
              createdAt: old,
              updatedAt: old,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
            },
          });

        yield* applyThread(orchId, "orchestrator");
        yield* applyThread(standardId, "standard");

        const candidates = yield* store.getSettlementCandidates();
        assert.deepEqual(
          candidates.map((candidate) => candidate.id),
          [standardId],
        );
      }).pipe(
        Effect.provide(
          ProjectionStore.layer.pipe(Layer.provideMerge(SqlitePersistence.layerMemory)),
        ),
      ),
  );
});
