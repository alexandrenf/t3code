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
  type Project,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type ThreadPullRequestLink,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { ensureProjectOrchestrator } from "../ws.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as OrchestratorThreadReactor from "./OrchestratorThreadReactor.ts";
import * as ProjectOrchestratorLedger from "./ProjectOrchestratorLedger.ts";
import * as ProjectStore from "./ProjectStore.ts";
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
  const layerProjects = ProjectStore.layer.pipe(Layer.provide(layerDatabase));
  const layerLedger = ProjectOrchestratorLedger.layer.pipe(Layer.provide(layerDatabase));
  const layerHarness = ProviderReplayHarness.layerWithRegistry(
    { name: "orchestrator-reactor" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const layerCore = Layer.mergeAll(
    layerDatabase,
    layerProjection,
    layerProjects,
    layerLedger,
    layerHarness,
  );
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

  it.effect(
    "enforces validateWorkerBinding on both thread.create and thread.metadata.update and guards adopt-folder",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const nowIso = DateTime.formatIso(yield* DateTime.now);
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const projectStore = yield* ProjectStore.ProjectStoreV2;
        const otherProjectId = ProjectId.make("project:orchestrator-reactor-other");

        yield* projectStore.apply({
          sequence: 1,
          eventId: EventId.make("evt:adopt:project-1"),
          aggregateKind: "project",
          aggregateId: projectId,
          type: "project.created",
          occurredAt: nowIso,
          commandId: CommandId.make("cmd:adopt:project-1"),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            projectId,
            title: "Project One",
            workspaceRoot: "/tmp/orch-one",
            defaultModelSelection: modelSelection,
            defaultThreadEnvMode: "local",
            scripts: [],
            trackedFolders: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        });
        yield* projectStore.apply({
          sequence: 2,
          eventId: EventId.make("evt:adopt:project-2"),
          aggregateKind: "project",
          aggregateId: otherProjectId,
          type: "project.created",
          occurredAt: nowIso,
          commandId: CommandId.make("cmd:adopt:project-2"),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            projectId: otherProjectId,
            title: "Project Two",
            workspaceRoot: "/tmp/orch-two",
            defaultModelSelection: modelSelection,
            defaultThreadEnvMode: "local",
            scripts: [],
            trackedFolders: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        });

        const activeOrchId = ThreadId.make("thread:orch:validate-active");
        const archivedOrchId = ThreadId.make("thread:orch:validate-archived");
        const deletedOrchId = ThreadId.make("thread:orch:validate-deleted");
        const otherProjectOrchId = ThreadId.make("thread:orch:validate-other-project");
        const standardManagerId = ThreadId.make("thread:standard:not-orch");
        const candidateId = ThreadId.make("thread:standard:candidate");

        yield* createThread({ id: activeOrchId, title: "Active Orch", role: "orchestrator" });
        yield* createThread({ id: archivedOrchId, title: "Archived Orch", role: "orchestrator" });
        yield* createThread({ id: deletedOrchId, title: "Deleted Orch", role: "orchestrator" });
        yield* createThread({ id: standardManagerId, title: "Standard Manager" });
        yield* createThread({ id: candidateId, title: "Candidate Worker" });
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:create:other-project-orch"),
          threadId: otherProjectOrchId,
          projectId: otherProjectId,
          title: "Other Project Orch",
          role: "orchestrator",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("cmd:archive:validate-orch"),
          threadId: archivedOrchId,
        });
        yield* orchestrator.dispatch({
          type: "thread.delete",
          commandId: CommandId.make("cmd:delete:validate-orch"),
          threadId: deletedOrchId,
        });

        const invalidManagers: ReadonlyArray<readonly [string, ThreadId]> = [
          ["missing", ThreadId.make("thread:orch:does-not-exist")],
          ["archived", archivedOrchId],
          ["deleted", deletedOrchId],
          ["other-project", otherProjectOrchId],
          ["standard", standardManagerId],
        ];

        // thread.create rejects invalid managers, self-attach, and orchestrator-as-worker.
        for (const [label, managerId] of invalidManagers) {
          const err = yield* orchestrator
            .dispatch({
              type: "thread.create",
              commandId: CommandId.make(`cmd:create-invalid:${label}`),
              threadId: ThreadId.make(`thread:create-invalid:${label}`),
              projectId,
              title: `Invalid ${label}`,
              role: "worker",
              managedByThreadId: managerId,
              modelSelection,
              runtimeMode: "full-access",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.flip);
          assert.equal(err._tag, "OrchestratorDispatchError");
        }

        const selfCreateId = ThreadId.make("thread:create-self-attach");
        const selfCreateErr = yield* orchestrator
          .dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:create-self-attach"),
            threadId: selfCreateId,
            projectId,
            title: "Self Attach",
            managedByThreadId: selfCreateId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.flip);
        assert.equal(selfCreateErr._tag, "OrchestratorDispatchError");

        const orchWithManagerErr = yield* orchestrator
          .dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:create-orch-with-manager"),
            threadId: ThreadId.make("thread:create-orch-with-manager"),
            projectId,
            title: "Orch With Manager",
            role: "orchestrator",
            managedByThreadId: activeOrchId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          })
          .pipe(Effect.flip);
        assert.equal(orchWithManagerErr._tag, "OrchestratorDispatchError");

        // thread.metadata.update rejects all invalid managers too.
        for (const [label, managerId] of invalidManagers) {
          const err = yield* orchestrator
            .dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make(`cmd:update-invalid:${label}`),
              threadId: candidateId,
              managedByThreadId: managerId,
            })
            .pipe(Effect.flip);
          assert.equal(err._tag, "OrchestratorDispatchError");
        }

        // Valid bind + Orchestrator.listManagedWorkers returns it.
        const movingWorkerId = ThreadId.make("thread:worker:adopt-folder");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:create-adopt-worker"),
          threadId: movingWorkerId,
          projectId,
          title: "Moving Worker",
          managedByThreadId: activeOrchId,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: "/tmp/orch-two",
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("cmd:mute-adopt-worker"),
          threadId: movingWorkerId,
          orchestratorMuted: true,
        });
        assert.deepEqual(
          (yield* orchestrator.listManagedWorkers(activeOrchId)).map((w) => w.id),
          [movingWorkerId],
        );

        // adopt-folder rejects orchestrator threads.
        const adoptOrchErr = yield* orchestrator
          .dispatch({
            type: "thread.project.adopt-folder",
            commandId: CommandId.make("cmd:adopt-orch"),
            threadId: activeOrchId,
            projectId: otherProjectId,
          })
          .pipe(Effect.flip);
        assert.equal(adoptOrchErr._tag, "OrchestratorDispatchError");

        // adopt-folder detaches a moved worker and clears role/muted.
        yield* orchestrator.dispatch({
          type: "thread.project.adopt-folder",
          commandId: CommandId.make("cmd:adopt-worker"),
          threadId: movingWorkerId,
          projectId: otherProjectId,
        });
        const adopted = yield* projections.getThread(movingWorkerId);
        assert.equal(adopted.projectId, otherProjectId);
        assert.isNull(adopted.managedByThreadId ?? null);
        assert.equal(adopted.role, "standard");
        assert.isFalse(adopted.orchestratorMuted);
        assert.deepEqual(yield* orchestrator.listManagedWorkers(activeOrchId), []);
      }).pipe(Effect.provide(makeTestLayer())),
  );

  it.effect(
    "tracks real event sequences via start(), deduplicates repeated runs/requests, and never drops back-to-back flushes",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const flushed = yield* Queue.unbounded<void>();
        const enqueued = yield* Queue.unbounded<void>();
        const tracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (...args) => {
              end(...args);
              if (span.name === "OrchestratorThreadReactor.flushBatch") {
                Queue.offerUnsafe(flushed, undefined);
              } else if (span.name === "OrchestratorThreadReactor.enqueueMilestone") {
                Queue.offerUnsafe(enqueued, undefined);
              }
            };
            return span;
          },
        });

        yield* Effect.gen(function* () {
          const eventSink = yield* EventSink.EventSinkV2;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const ledger = yield* ProjectOrchestratorLedger.ProjectOrchestratorLedger;
          const reactor = yield* OrchestratorThreadReactor.OrchestratorThreadReactor;

          const orchId = ThreadId.make("thread:orch:stream-dedup");
          const workerId = ThreadId.make("thread:worker:stream-dedup");
          yield* createThread({ id: orchId, title: "Stream Orch", role: "orchestrator" });
          yield* createThread({
            id: workerId,
            title: "Stream Worker",
            role: "worker",
            managedByThreadId: orchId,
          });

          yield* Effect.scoped(
            Effect.gen(function* () {
              yield* reactor.start();
              const now = yield* DateTime.now;
              const run1Id = RunId.make("run:stream:1");
              yield* eventSink.write({
                events: [
                  makeRunEvent({
                    threadId: workerId,
                    runId: run1Id,
                    ordinal: 1,
                    status: "completed",
                    occurredAt: now,
                  }),
                ],
              });
              yield* Queue.take(enqueued);
              yield* TestClock.adjust(Duration.millis(50));
              yield* Queue.take(flushed);

              const entryAfterRun1 = yield* ledger.getEntry(orchId, workerId);
              assert.isNotNull(entryAfterRun1);
              assert.equal(entryAfterRun1?.lastWokenRunId, run1Id);
              assert.isAbove(entryAfterRun1?.lastWokenSequence ?? 0, 0);
              assert.equal(entryAfterRun1?.consecutiveAutoTurns, 1);

              // Re-emitting the same terminal run must not re-wake or increment consecutiveAutoTurns.
              yield* reactor.handle(
                makeRunEvent({
                  threadId: workerId,
                  runId: run1Id,
                  ordinal: 1,
                  status: "completed",
                  occurredAt: yield* DateTime.now,
                }),
                (entryAfterRun1?.lastWokenSequence ?? 0) + 1,
              );
              yield* TestClock.adjust(Duration.millis(50));
              const entryAfterDupRun = yield* ledger.getEntry(orchId, workerId);
              assert.equal(entryAfterDupRun?.consecutiveAutoTurns, 1);
              assert.equal((yield* projections.getThreadProjection(orchId)).messages.length, 1);

              // Re-emitting the same pending runtime request must not double-count consecutiveAutoTurns.
              const reqId = RuntimeRequestId.make("req:stream:dup-1");
              const reqEvent: OrchestrationV2DomainEvent = {
                id: EventId.make("evt:req:dup-1"),
                type: "runtime-request.updated",
                threadId: workerId,
                occurredAt: yield* DateTime.now,
                payload: {
                  id: reqId,
                  nodeId: NodeId.make("node:req:dup-1"),
                  providerTurnId: null,
                  nativeRequestRef: null,
                  kind: "user_input",
                  status: "pending",
                  responseCapability: { type: "message" },
                  createdAt: yield* DateTime.now,
                  resolvedAt: null,
                },
              };
              yield* projections.apply(reqEvent);
              yield* reactor.handle(reqEvent, 99);
              yield* reactor.handle({ ...reqEvent, id: EventId.make("evt:req:dup-2") }, 100);
              const entryAfterDupReq = yield* ledger.getEntry(orchId, workerId);
              assert.equal(entryAfterDupReq?.consecutiveAutoTurns, 2);

              // Back-to-back flushes right after previous flush completes must never drop a wakeup.
              for (let i = 2; i <= 5; i += 1) {
                yield* reactor.handle(
                  makeRunEvent({
                    threadId: workerId,
                    runId: RunId.make(`run:stream:${i}`),
                    ordinal: i,
                    status: "completed",
                    occurredAt: yield* DateTime.now,
                  }),
                  100 + i,
                );
                yield* TestClock.adjust(Duration.millis(50));
                yield* Queue.take(flushed);
              }
              const entryAfterBurst = yield* ledger.getEntry(orchId, workerId);
              assert.equal(entryAfterBurst?.lastWokenRunId, RunId.make("run:stream:5"));
              assert.equal(entryAfterBurst?.consecutiveAutoTurns, 6);
            }),
          );
        }).pipe(
          Effect.provide(makeTestLayer({ coalesceWindowMs: 25, maxConsecutiveAutoTurns: 10 })),
          Effect.withTracer(tracer),
        );
      }),
  );

  it.effect(
    "cleans up ledger, pending queues, and notablePrStates on rebind, detach, worker delete, and orchestrator delete",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const { queue: flushed, tracer } = yield* makeSpanQueue(
          "OrchestratorThreadReactor.flushBatch",
        );

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const ledger = yield* ProjectOrchestratorLedger.ProjectOrchestratorLedger;
          const reactor = yield* OrchestratorThreadReactor.OrchestratorThreadReactor;

          const orchA = ThreadId.make("thread:orch:cleanup-a");
          const orchB = ThreadId.make("thread:orch:cleanup-b");
          const worker1 = ThreadId.make("thread:worker:cleanup-1");
          const worker2 = ThreadId.make("thread:worker:cleanup-2");

          yield* createThread({ id: orchA, title: "Orch A", role: "orchestrator" });
          yield* createThread({ id: orchB, title: "Orch B", role: "orchestrator" });
          yield* createThread({
            id: worker1,
            title: "Worker 1",
            role: "worker",
            managedByThreadId: orchA,
          });
          yield* createThread({
            id: worker2,
            title: "Worker 2",
            role: "worker",
            managedByThreadId: orchA,
          });

          // Flush a failing PR milestone on worker1 -> records ledger(orchA, worker1) + notablePrStates.
          yield* reactor.handle({
            id: EventId.make("evt:cleanup:pr-fail-a"),
            type: "thread.pull-request-link-updated",
            threadId: worker1,
            occurredAt: yield* DateTime.now,
            payload: makePullRequestLink(11, "open", "failing"),
          });
          yield* TestClock.adjust(Duration.millis(1_000));
          yield* Queue.take(flushed);
          assert.isNotNull(yield* ledger.getEntry(orchA, worker1));

          // Queue another pending milestone for worker1 under orchA, then rebind worker1 -> orchB before flush.
          yield* reactor.handle(
            makeRunEvent({
              threadId: worker1,
              runId: RunId.make("run:cleanup:pending-a"),
              ordinal: 1,
              status: "completed",
              occurredAt: yield* DateTime.now,
            }),
          );
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("cmd:cleanup:rebind-w1"),
            threadId: worker1,
            managedByThreadId: orchB,
          });
          yield* reactor.handle({
            id: EventId.make("evt:cleanup:rebind-w1"),
            type: "thread.metadata-updated",
            threadId: worker1,
            occurredAt: yield* DateTime.now,
            payload: yield* projections.getThread(worker1),
          });

          // Old ledger row (orchA, worker1) is gone and orchA gets no second wake when timer expires.
          assert.isNull(yield* ledger.getEntry(orchA, worker1));
          yield* TestClock.adjust(Duration.millis(1_000));
          assert.equal((yield* projections.getThreadProjection(orchA)).messages.length, 1);

          // Because notablePrStates was pruned on rebind, orchB observes the failing PR fresh.
          yield* reactor.handle({
            id: EventId.make("evt:cleanup:pr-fail-b"),
            type: "thread.pull-request-link-updated",
            threadId: worker1,
            occurredAt: yield* DateTime.now,
            payload: makePullRequestLink(11, "open", "failing"),
          });
          yield* TestClock.adjust(Duration.millis(1_000));
          yield* Queue.take(flushed);
          assert.equal((yield* projections.getThreadProjection(orchB)).messages.length, 1);
          assert.isNotNull(yield* ledger.getEntry(orchB, worker1));

          // Title rename on worker1 while still bound to orchB must NOT clear ledger(orchB, worker1).
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("cmd:cleanup:rename-w1"),
            threadId: worker1,
            title: "Worker 1 Renamed",
          });
          yield* reactor.handle({
            id: EventId.make("evt:cleanup:rename-w1"),
            type: "thread.metadata-updated",
            threadId: worker1,
            occurredAt: yield* DateTime.now,
            payload: yield* projections.getThread(worker1),
          });
          assert.isNotNull(yield* ledger.getEntry(orchB, worker1));

          // Deleting orchA clears ledger rows for orchA (including worker2).
          yield* reactor.handle(
            makeRunEvent({
              threadId: worker2,
              runId: RunId.make("run:cleanup:w2"),
              ordinal: 1,
              status: "completed",
              occurredAt: yield* DateTime.now,
            }),
          );
          yield* TestClock.adjust(Duration.millis(1_000));
          yield* Queue.take(flushed);
          assert.isNotNull(yield* ledger.getEntry(orchA, worker2));

          yield* orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make("cmd:cleanup:delete-orch-a"),
            threadId: orchA,
          });
          yield* reactor.handle({
            id: EventId.make("evt:cleanup:delete-orch-a"),
            type: "thread.deleted",
            threadId: orchA,
            occurredAt: yield* DateTime.now,
            payload: { deletedAt: yield* DateTime.now },
          });
          assert.isNull(yield* ledger.getEntry(orchA, worker2));

          // Deleting worker1 clears ledger(orchB, worker1).
          yield* orchestrator.dispatch({
            type: "thread.delete",
            commandId: CommandId.make("cmd:cleanup:delete-w1"),
            threadId: worker1,
          });
          yield* reactor.handle({
            id: EventId.make("evt:cleanup:delete-w1"),
            type: "thread.deleted",
            threadId: worker1,
            occurredAt: yield* DateTime.now,
            payload: { deletedAt: yield* DateTime.now },
          });
          assert.isNull(yield* ledger.getEntry(orchB, worker1));
        }).pipe(
          Effect.provide(makeTestLayer({ coalesceWindowMs: 1_000 })),
          Effect.withTracer(tracer),
        );
      }),
  );

  it.effect(
    "ensureProjectOrchestrator serializes concurrent callers across sessions and safely rolls over workers + archives old orchestrator",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const lock = yield* KeyedLock.make<ProjectId>();
        const nowIso = DateTime.formatIso(yield* DateTime.now);

        let projectState: Project = {
          id: projectId,
          title: "Concurrency Project",
          workspaceRoot: "/tmp/concurrency-project",
          repositoryIdentity: null,
          faviconPath: null,
          defaultModelSelection: modelSelection,
          defaultThreadEnvMode: "local",
          autoPull: true,
          projectIcon: null,
          scripts: [],
          trackedFolders: [],
          orchestratorThreadId: null,
          instructions: null,
          pinnedContext: [],
          pinnedAt: null,
          archivedAt: null,
          createdAt: nowIso,
          updatedAt: nowIso,
          deletedAt: null,
        };

        const launchStarted = yield* Deferred.make<void>();
        const releaseLaunch = yield* Deferred.make<void>();
        let launchCount = 0;
        let uuidSeq = 0;
        const interrupted: Array<ThreadId> = [];

        const deps = {
          lock,
          projectService: {
            getById: (id: ProjectId) =>
              Effect.succeed(id === projectId ? Option.some(projectState) : Option.none()),
            update: (input: { readonly orchestratorThreadId?: ThreadId | null }) =>
              Effect.sync(() => {
                if (input.orchestratorThreadId !== undefined) {
                  projectState = {
                    ...projectState,
                    orchestratorThreadId: input.orchestratorThreadId,
                  };
                }
                return projectState;
              }),
          },
          threadManagement: {
            getThreadShell: orchestrator.getThreadShell,
            dispatch: orchestrator.dispatch,
            interruptThread: (input: { readonly threadId: ThreadId }) =>
              Effect.sync(() => {
                interrupted.push(input.threadId);
                return { type: "no_active_run" as const };
              }),
          },
          orchestrationEngine: {
            listManagedWorkers: orchestrator.listManagedWorkers,
          },
          providerRegistry: {
            getProviders: Effect.succeed([]),
          },
          threadLaunch: {
            launch: (input: { readonly title: string }) =>
              Effect.gen(function* () {
                launchCount += 1;
                const current = launchCount;
                if (current === 1) {
                  yield* Deferred.succeed(launchStarted, undefined);
                  yield* Deferred.await(releaseLaunch);
                }
                const threadId = ThreadId.make(`thread:orch:ensured-${current}`);
                yield* createThread({ id: threadId, title: input.title, role: "orchestrator" });
                return {
                  threadId,
                  projectId,
                  runId: null,
                  messageId: null,
                  workspaceRoot: projectState.workspaceRoot,
                  worktreePath: null,
                  branch: null,
                } as never;
              }),
          },
          random: {
            uuidV4: () => Effect.sync(() => `uuid-${++uuidSeq}`),
          },
        };

        // Two concurrent calls share the server-wide lock: only one orchestrator is launched.
        const firstFiber = yield* Effect.forkChild(ensureProjectOrchestrator({ projectId }, deps));
        yield* Deferred.await(launchStarted);
        const secondFiber = yield* Effect.forkChild(ensureProjectOrchestrator({ projectId }, deps));
        yield* Deferred.succeed(releaseLaunch, undefined);

        const first = yield* Fiber.join(firstFiber);
        const second = yield* Fiber.join(secondFiber);
        assert.equal(launchCount, 1);
        assert.isTrue(first.created);
        assert.isFalse(second.created);
        assert.equal(second.threadId, first.threadId);

        // Attach a worker to orch-1, then rollover with freshSession: true.
        const workerId = ThreadId.make("thread:worker:rollover-1");
        yield* createThread({
          id: workerId,
          title: "Active Worker",
          role: "worker",
          managedByThreadId: first.threadId,
        });

        const rolledOver = yield* ensureProjectOrchestrator(
          { projectId, freshSession: true },
          deps,
        );
        assert.isTrue(rolledOver.created);
        assert.notEqual(rolledOver.threadId, first.threadId);
        assert.equal(projectState.orchestratorThreadId, rolledOver.threadId);
        assert.equal(
          (yield* projections.getThread(workerId)).managedByThreadId,
          rolledOver.threadId,
        );
        assert.deepEqual(interrupted, [first.threadId]);
        assert.isNotNull((yield* projections.getThread(first.threadId)).archivedAt);

        // Corrupt binding (pointing to a non-orchestrator thread) is not reused.
        const nonOrchId = ThreadId.make("thread:standard:not-an-orch");
        yield* createThread({ id: nonOrchId, title: "Plain Thread" });
        projectState = { ...projectState, orchestratorThreadId: nonOrchId };
        const repaired = yield* ensureProjectOrchestrator({ projectId }, deps);
        assert.isTrue(repaired.created);
        assert.notEqual(repaired.threadId, nonOrchId);
        // Plain non-orchestrator thread must NOT be archived during repair.
        assert.isNull((yield* projections.getThread(nonOrchId)).archivedAt);
      }).pipe(Effect.provide(makeTestLayer())),
  );
});
