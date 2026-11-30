import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";
import * as Tracer from "effect/Tracer";

import * as SqlitePersistence from "../src/persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "../src/orchestration-v2/Adapters/CodexAdapterV2.ts";
import * as Orchestrator from "../src/orchestration-v2/Orchestrator.ts";
import * as OrchestratorThreadReactor from "../src/orchestration-v2/OrchestratorThreadReactor.ts";
import * as ProjectOrchestratorLedger from "../src/orchestration-v2/ProjectOrchestratorLedger.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../src/orchestration-v2/ProviderAdapterRegistry.ts";
import { buildProjectAppContext } from "../src/orchestration-v2/RuntimePolicy.ts";
import * as ProviderReplayHarness from "../src/orchestration-v2/testkit/ProviderReplayHarness.ts";

const NOW_MS = Date.parse("2026-11-30T18:00:00.000Z");
const projectId = ProjectId.make("project:e2e-orchestrator");
const instanceId = ProviderInstanceId.make("codex");
const modelSelection = { instanceId, model: "gpt-5.1-codex" };

const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for e2e reactor test"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

function makeIntegratedLayer() {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerProjection = ProjectionStore.layer.pipe(Layer.provide(layerDatabase));
  const layerProjects = ProjectStore.layer.pipe(Layer.provide(layerDatabase));
  const layerLedger = ProjectOrchestratorLedger.layer.pipe(Layer.provide(layerDatabase));
  const layerHarness = ProviderReplayHarness.layerWithRegistry(
    { name: "project-orchestrator-e2e" },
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
  return OrchestratorThreadReactor.layerWithConfig({ coalesceWindowMs: 1000 }).pipe(
    Layer.provideMerge(layerCore),
  );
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

describe("Project Orchestrator end-to-end integration", () => {
  it.effect(
    "wires project store, appContext injection, worker reactor wakes, and fresh-session worker rollover",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW_MS);
        const now = yield* DateTime.now;
        const nowIso = DateTime.formatIso(now);
        const { queue: wakesFlushed, tracer } = yield* makeSpanQueue(
          "OrchestratorThreadReactor.flushBatch",
        );

        const projectStore = yield* ProjectStore.ProjectStoreV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const reactor = yield* OrchestratorThreadReactor.OrchestratorThreadReactor;
        const ledger = yield* ProjectOrchestratorLedger.ProjectOrchestratorLedger;

        const orchV1 = ThreadId.make("thread:e2e-orch-v1");
        const orchV2 = ThreadId.make("thread:e2e-orch-v2");
        const workerA = ThreadId.make("thread:e2e-worker-a");

        // 1. Persist project with instructions + pinned context in Migration 120 schema
        yield* projectStore.apply({
          sequence: 1,
          eventId: EventId.make("evt:e2e:project-create"),
          aggregateKind: "project",
          aggregateId: projectId,
          type: "project.created",
          occurredAt: nowIso,
          commandId: CommandId.make("cmd:e2e:project-create"),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            projectId,
            title: "Payments Platform",
            workspaceRoot: "/tmp/payments",
            defaultModelSelection: modelSelection,
            defaultThreadEnvMode: "worktree",
            scripts: [],
            trackedFolders: [],
            instructions: "Keep Stripe webhook handlers idempotent and always add unit tests.",
            pinnedContext: [
              {
                id: "ctx-1",
                kind: "note",
                label: "Deploy Freeze",
                value: "No schema drops before Friday release.",
                addedAt: nowIso,
              },
            ],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        });

        // 2. Launch orchestrator v1 + bind project.orchestratorThreadId
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:e2e:orch-v1"),
          threadId: orchV1,
          projectId,
          title: "Payments Platform Orchestrator",
          titleRenamed: true,
          role: "orchestrator",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });

        yield* projectStore.apply({
          sequence: 2,
          eventId: EventId.make("evt:e2e:project-bind-v1"),
          aggregateKind: "project",
          aggregateId: projectId,
          type: "project.meta-updated",
          occurredAt: nowIso,
          commandId: CommandId.make("cmd:e2e:project-bind-v1"),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            projectId,
            orchestratorThreadId: orchV1,
            updatedAt: nowIso,
          },
        });

        // 3. Launch managed worker A attached to orchV1
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:e2e:worker-a"),
          threadId: workerA,
          projectId,
          title: "Fix webhook retry backoff",
          role: "worker",
          managedByThreadId: orchV1,
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: "fix/webhook-backoff",
          worktreePath: "/tmp/payments/.worktrees/webhook-backoff",
          createdBy: "agent",
          creationSource: "mcp",
        });

        const storedProject = Option.getOrThrow(yield* projectStore.get(projectId));
        const orchV1Thread = yield* projectionStore.getThread(orchV1);
        const workerAThread = yield* projectionStore.getThread(workerA);

        // 4. Verify appContext injection carries role + chunked project context
        const orchContext = buildProjectAppContext({
          thread: orchV1Thread,
          project: storedProject,
        });
        assert.isTrue(orchContext.some((e) => e.key === "t3_project_orchestrator_role"));
        assert.isTrue(orchContext.some((e) => e.text.includes("Stripe webhook handlers")));

        const workerContext = buildProjectAppContext({
          thread: workerAThread,
          project: storedProject,
        });
        assert.isTrue(workerContext.some((e) => e.key === "t3_managed_worker_role"));
        assert.isTrue(workerContext.some((e) => e.text.includes("Deploy Freeze")));

        // 5. Verify fresh-session rollover creates orchV2 and rebinds workerA
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:e2e:orch-v2"),
          threadId: orchV2,
          projectId,
          title: "Payments Platform Orchestrator",
          titleRenamed: true,
          role: "orchestrator",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });

        yield* projectStore.apply({
          sequence: 3,
          eventId: EventId.make("evt:e2e:project-bind-v2"),
          aggregateKind: "project",
          aggregateId: projectId,
          type: "project.meta-updated",
          occurredAt: nowIso,
          commandId: CommandId.make("cmd:e2e:project-bind-v2"),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            projectId,
            orchestratorThreadId: orchV2,
            updatedAt: nowIso,
          },
        });

        const workersBeforeRollover = yield* projectionStore.listManagedWorkers(orchV1);
        assert.deepEqual(
          workersBeforeRollover.map((w) => w.id),
          [workerA],
        );

        for (const worker of workersBeforeRollover) {
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`cmd:e2e:rebind:${worker.id}`),
            threadId: worker.id,
            managedByThreadId: orchV2,
          });
        }

        const workersOnV1 = yield* projectionStore.listManagedWorkers(orchV1);
        const workersOnV2 = yield* projectionStore.listManagedWorkers(orchV2);
        assert.equal(workersOnV1.length, 0);
        assert.deepEqual(
          workersOnV2.map((w) => w.id),
          [workerA],
        );

        // 6. Emit a worker completion event and verify OrchestratorThreadReactor wakes orchV2 (not orchV1)
        const runId = RunId.make("run:e2e:worker-a:1");
        yield* Effect.withTracer(
          Effect.gen(function* () {
            yield* reactor.handle({
              id: EventId.make("evt:e2e:worker-a:completed"),
              type: "run.updated",
              threadId: workerA,
              runId,
              occurredAt: now,
              payload: {
                id: runId,
                threadId: workerA,
                ordinal: 1,
                providerInstanceId: instanceId,
                modelSelection,
                providerThreadId: null,
                userMessageId: MessageId.make("msg:e2e:worker-a:1"),
                rootNodeId: null,
                activeAttemptId: null,
                status: "completed",
                requestedAt: now,
                startedAt: now,
                completedAt: now,
                checkpointId: null,
                contextHandoffId: null,
              },
            });

            yield* TestClock.adjust(Duration.millis(1100));
            yield* Queue.take(wakesFlushed);
          }),
          tracer,
        );

        const v1Projection = yield* projectionStore.getThreadProjection(orchV1);
        const v2Projection = yield* projectionStore.getThreadProjection(orchV2);
        assert.equal(v1Projection.messages.length, 0);
        assert.equal(v2Projection.messages.length, 1);
        assert.equal(v2Projection.messages[0]?.notification?.source.kind, "project_worker");

        const ledgerEntry = yield* ledger.getEntry(orchV2, workerA);
        assert.isNotNull(ledgerEntry);
        assert.equal(ledgerEntry?.consecutiveAutoTurns, 1);

        // 7. Verify project shell carries metadata counts without heavy body, and thread shells match
        const projectShell = Option.getOrThrow(yield* projectStore.getShell(projectId));
        assert.equal(projectShell.orchestratorThreadId, orchV2);
        assert.equal(projectShell.hasInstructions, true);
        assert.equal(projectShell.pinnedContextCount, 1);

        const shellSnapshot = yield* projectionStore.getShellSnapshot({ projectId });
        assert.isTrue(
          shellSnapshot.threads.some((t) => t.id === orchV2 && t.role === "orchestrator"),
        );
        assert.isTrue(
          shellSnapshot.threads.some(
            (t) => t.id === workerA && t.role === "worker" && t.managedByThreadId === orchV2,
          ),
        );
      }).pipe(Effect.provide(makeIntegratedLayer())),
  );
});
