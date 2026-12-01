import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ApplicationProjectEvent,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectionStore from "../src/orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../src/orchestration-v2/ProjectStore.ts";
import { runMigrations } from "../src/persistence/Migrations.ts";

const layerTest = Layer.mergeAll(ProjectStore.layer, ProjectionStore.layer).pipe(
  Layer.provideMerge(
    Layer.effectDiscard(runMigrations()).pipe(
      Layer.provideMerge(NodeSqliteClient.layer({ filename: ":memory:" })),
    ),
  ),
);

it.layer(layerTest)("project orchestrator 50-worker wire budget", (it) => {
  it.effect(
    "keeps large project instructions off shell snapshots while serving 50 managed workers cleanly",
    () =>
      Effect.gen(function* () {
        const projectStore = yield* ProjectStore.ProjectStoreV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const nowIso = "2026-11-30T12:00:00.000Z";
        const now = DateTime.makeUnsafe(nowIso);
        const projectId = ProjectId.make("proj-fleet");
        const orchestratorId = ThreadId.make("thread-orch-fleet");

        const largeInstructions = "Follow strict TypeScript & Effect conventions.\n".repeat(450);
        const pinnedContext = Array.from({ length: 16 }, (_, index) => ({
          id: `ctx-${index}`,
          kind: "note" as const,
          label: `Architecture note ${index}`,
          value: `Detailed context block ${index}: `.repeat(20),
          addedAt: nowIso,
        }));

        const projectCreated: ApplicationProjectEvent = {
          sequence: 1,
          eventId: EventId.make("ev-proj-1"),
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: nowIso,
          commandId: CommandId.make("cmd-proj-1"),
          causationEventId: null,
          correlationId: CommandId.make("cmd-proj-1"),
          metadata: {},
          type: "project.created",
          payload: {
            projectId,
            title: "Fleet Project",
            workspaceRoot: "/tmp/fleet",
            defaultModelSelection: null,
            scripts: [],
            orchestratorThreadId: orchestratorId,
            instructions: largeInstructions,
            pinnedContext,
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        };
        yield* projectStore.apply(projectCreated);

        // Full ProjectRow retains instructions & pinnedContext.
        const storedRow = yield* projectStore.get(projectId);
        assert.isTrue(Option.isSome(storedRow));
        if (Option.isSome(storedRow)) {
          assert.equal(storedRow.value.instructions, largeInstructions);
          assert.equal(storedRow.value.pinnedContext.length, 16);
          assert.equal(storedRow.value.orchestratorThreadId, orchestratorId);
        }

        // OrchestrationProjectShell omits heavy instruction & context bodies.
        const shell = yield* projectStore.getShell(projectId);
        assert.isTrue(Option.isSome(shell));
        if (Option.isSome(shell)) {
          const shellBytes = Buffer.byteLength(JSON.stringify(shell.value), "utf8");
          assert.isBelow(shellBytes, 2_048);
          assert.equal(shell.value.orchestratorThreadId, orchestratorId);
          assert.equal(shell.value.hasInstructions, true);
          assert.equal(shell.value.pinnedContextCount, 16);
        }

        // Seed 1 orchestrator + 50 managed worker threads into projections.
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-sonnet-5-5" };
        const makeThreadEvent = (
          seq: number,
          threadId: ThreadId,
          role: "orchestrator" | "worker",
          managedByThreadId: ThreadId | null,
        ): OrchestrationV2DomainEvent => ({
          id: EventId.make(`ev-thread-${seq}`),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            id: threadId,
            projectId,
            title: role === "orchestrator" ? "Fleet Orchestrator" : `Worker ${seq}`,
            role,
            ...(managedByThreadId === null ? {} : { managedByThreadId }),
            providerInstanceId: instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: role === "worker" ? `feat/worker-${seq}` : null,
            worktreePath: role === "worker" ? `/tmp/fleet/.worktrees/worker-${seq}` : null,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdBy: "user",
            creationSource: "web",
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          },
        });

        const events: OrchestrationV2DomainEvent[] = [
          makeThreadEvent(1, orchestratorId, "orchestrator", null),
          ...Array.from({ length: 50 }, (_, index) =>
            makeThreadEvent(
              index + 2,
              ThreadId.make(`thread-worker-${index + 1}`),
              "worker",
              orchestratorId,
            ),
          ),
        ];

        for (const event of events) {
          yield* projectionStore.apply(event);
        }

        const snapshot = yield* projectionStore.getShellSnapshot({ projectId });
        assert.equal(snapshot.threads.length, 51);
        const workers = snapshot.threads.filter((t) => t.managedByThreadId === orchestratorId);
        assert.equal(workers.length, 50);
        const snapshotBytes = Buffer.byteLength(JSON.stringify(snapshot), "utf8");
        // 51 shells should stay compact (< 128 KB uncompressed JSON).
        assert.isBelow(snapshotBytes, 128_000);

        // SQL-computed ProjectStore.listShells computes hasInstructions & pinnedContextCount
        // directly in SQL (including treating whitespace-only instructions as false).
        const emptyProjectId = ProjectId.make("proj-whitespace");
        yield* projectStore.apply({
          ...projectCreated,
          sequence: 2,
          eventId: EventId.make("ev-proj-2"),
          aggregateId: emptyProjectId,
          commandId: CommandId.make("cmd-proj-2"),
          correlationId: CommandId.make("cmd-proj-2"),
          payload: {
            projectId: emptyProjectId,
            title: "Whitespace Project",
            workspaceRoot: "/tmp/whitespace",
            defaultModelSelection: null,
            scripts: [],
            instructions: "  \n\t\r  ",
            pinnedContext: [],
            createdAt: nowIso,
            updatedAt: nowIso,
          },
        });
        const shells = yield* projectStore.listShells();
        const fleetShell = shells.find((entry) => entry.id === projectId);
        const whitespaceShell = shells.find((entry) => entry.id === emptyProjectId);
        assert.isDefined(fleetShell);
        assert.isDefined(whitespaceShell);
        assert.equal(fleetShell?.hasInstructions, true);
        assert.equal(fleetShell?.pinnedContextCount, 16);
        assert.equal(whitespaceShell?.hasInstructions, false);
        assert.equal(whitespaceShell?.pinnedContextCount, 0);
        assert.isBelow(Buffer.byteLength(JSON.stringify(shells), "utf8"), 4_096);
      }),
  );
});
