import {
  isRuntimeModeAbove,
  managedRuntimeModeCeilingMessage,
  ModelSelection,
  OrchestrationV2AppThread,
  ProjectId,
  type ProjectPinnedContextEntry,
  ProviderInstanceId,
  RuntimeMode,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  T3_CODE_MANAGED_WORKER_INSTRUCTIONS,
  T3_CODE_PROJECT_ORCHESTRATOR_INSTRUCTIONS,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import { formatProjectContextChunks } from "@t3tools/provider-core/server/runtimeInstructions";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";

export class RuntimePolicyResolveError extends Schema.TaggedError<RuntimePolicyResolveError>()(
  "RuntimePolicyResolveError",
  {
    projectId: ProjectId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resolve runtime policy for provider instance ${this.providerInstanceId} in project ${this.projectId}.`;
  }
}

/**
 * A turn would start in a mode above the policy's ceiling. The orchestrator refuses those when
 * they are dispatched; this catches the ones it never saw, such as a run resumed after a restart
 * on a thread whose mode predates the policy.
 */
export class RuntimePolicyAboveCeilingError extends Schema.TaggedError<RuntimePolicyAboveCeilingError>()(
  "RuntimePolicyAboveCeilingError",
  {
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
    maxRuntimeMode: RuntimeMode,
    organization: Schema.String,
  },
) {
  override get message(): string {
    return `${managedRuntimeModeCeilingMessage(this.organization, this.maxRuntimeMode)} Switch this thread's mode to continue.`;
  }
}

export const isRuntimePolicyAboveCeilingError = Schema.is(RuntimePolicyAboveCeilingError);

export const RuntimePolicyV2Error = Schema.Union([
  RuntimePolicyResolveError,
  RuntimePolicyAboveCeilingError,
]);
export type RuntimePolicyV2Error = typeof RuntimePolicyV2Error.Type;

export const RuntimePolicyV2Override = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  reasoningEffort: Schema.optional(Schema.String),
});
export type RuntimePolicyV2Override = typeof RuntimePolicyV2Override.Type;

export interface RuntimePolicyV2Shape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread;
    readonly modelSelection: ModelSelection;
  }) => Effect.Effect<ProviderAdapter.ProviderAdapterV2RuntimePolicy, RuntimePolicyV2Error>;
}

export class RuntimePolicyV2 extends Context.Service<RuntimePolicyV2, RuntimePolicyV2Shape>()(
  "t3/orchestration-v2/RuntimePolicy/RuntimePolicyV2",
) {}

export interface ProjectOrchestratorStateWorker {
  readonly id: ThreadId;
  readonly title: string;
  readonly branch: string | null;
  readonly status: string;
  readonly muted: boolean;
}

export interface ProjectOrchestratorState {
  readonly projectId: ProjectId;
  readonly projectTitle: string;
  readonly workspaceRoot: string;
  readonly hasInstructions: boolean;
  readonly pinnedContextCount: number;
  readonly workers: ReadonlyArray<ProjectOrchestratorStateWorker>;
}

const ORCHESTRATOR_STATE_MAX_WORKERS = 20;
const ORCHESTRATOR_STATE_MAX_BYTES = 2_400;
const ORCHESTRATOR_STATE_LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const ORCHESTRATOR_STATE_CLOSING_TAG = /<\/(project_orchestrator_state|t3_project_)/gi;
const utf8Encoder = new TextEncoder();

const utf8ByteLength = (value: string) => utf8Encoder.encode(value).length;

function sanitizeOrchestratorStateField(value: string, maxChars: number, fallback: string): string {
  const singleLine = value
    .replaceAll(ORCHESTRATOR_STATE_LINE_BREAKING, " ")
    .replaceAll(/\s+/g, " ")
    .trim();
  const escaped = singleLine.replaceAll(ORCHESTRATOR_STATE_CLOSING_TAG, "<\\/$1");
  if (escaped.length === 0) return fallback;
  const chars = Array.from(escaped);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join("")}…` : escaped;
}

function orchestratorWorkerStatus(
  worker: Pick<
    OrchestrationV2AppThread,
    "archivedAt" | "settledAt" | "settledOverride" | "snoozedUntil"
  >,
): string {
  if (worker.archivedAt !== null) return "archived";
  if (
    worker.settledOverride === "settled" ||
    (worker.settledOverride !== "active" && worker.settledAt !== null)
  ) {
    return "settled";
  }
  if (worker.snoozedUntil != null) return "snoozed";
  return "active";
}

export function buildProjectOrchestratorState(input: {
  readonly projectId: ProjectId;
  readonly project:
    | {
        readonly title?: string | undefined;
        readonly workspaceRoot?: string | undefined;
        readonly instructions?: string | null | undefined;
        readonly pinnedContext?: ReadonlyArray<ProjectPinnedContextEntry> | undefined;
      }
    | undefined;
  readonly fallbackWorkspaceRoot?: string | null | undefined;
  readonly workers: ReadonlyArray<OrchestrationV2AppThread>;
}): ProjectOrchestratorState {
  const instructions = input.project?.instructions?.trim() ?? "";
  return {
    projectId: input.projectId,
    projectTitle: input.project?.title ?? "",
    workspaceRoot: input.project?.workspaceRoot ?? input.fallbackWorkspaceRoot ?? "",
    hasInstructions: instructions.length > 0,
    pinnedContextCount: input.project?.pinnedContext?.length ?? 0,
    workers: input.workers.map((worker) => ({
      id: worker.id,
      title: worker.title,
      branch: worker.branch,
      status: orchestratorWorkerStatus(worker),
      muted: worker.orchestratorMuted === true,
    })),
  };
}

export function formatProjectOrchestratorState(state: ProjectOrchestratorState): string {
  const projectTitle = sanitizeOrchestratorStateField(state.projectTitle, 80, "Project");
  const projectId = sanitizeOrchestratorStateField(state.projectId, 80, "unknown");
  const workspaceRoot = sanitizeOrchestratorStateField(state.workspaceRoot, 200, "(unknown)");
  const totalWorkers = state.workers.length;
  const head = [
    "<project_orchestrator_state>",
    `Project: ${projectTitle} (id: ${projectId}, root: ${workspaceRoot})`,
    `Context: instructions=${state.hasInstructions ? "yes" : "no"}, pinned=${state.pinnedContextCount}`,
    totalWorkers === 0 ? "Managed workers (0): none" : `Managed workers (${totalWorkers}):`,
  ];
  const tail = "</project_orchestrator_state>";
  const shown: Array<string> = [];
  const cap = Math.min(totalWorkers, ORCHESTRATOR_STATE_MAX_WORKERS);
  let usedBytes = utf8ByteLength([...head, tail].join("\n"));

  for (let index = 0; index < cap; index += 1) {
    const worker = state.workers[index]!;
    const title = sanitizeOrchestratorStateField(worker.title, 80, worker.id);
    const id = sanitizeOrchestratorStateField(worker.id, 80, "unknown");
    const branch =
      worker.branch === null ? null : sanitizeOrchestratorStateField(worker.branch, 64, "");
    const status = sanitizeOrchestratorStateField(worker.status, 32, "active");
    const details = [
      `id: ${id}`,
      ...(branch !== null && branch.length > 0 ? [`branch: ${branch}`] : []),
      `status: ${status}`,
      ...(worker.muted ? ["muted"] : []),
    ].join(", ");
    const line = `- ${title} (${details})`;
    const remainingIfAdded = totalWorkers - (index + 1);
    const overflowReserve =
      remainingIfAdded > 0
        ? utf8ByteLength(`\n(...${remainingIfAdded} more; call t3_thread_list)`)
        : 0;
    const addedBytes = utf8ByteLength(`\n${line}`);
    if (usedBytes + addedBytes + overflowReserve >= ORCHESTRATOR_STATE_MAX_BYTES) {
      break;
    }
    shown.push(line);
    usedBytes += addedBytes;
  }

  const hidden = totalWorkers - shown.length;
  const lines = [
    ...head,
    ...shown,
    ...(hidden > 0 ? [`(...${hidden} more; call t3_thread_list)`] : []),
    tail,
  ];
  return lines.join("\n");
}

export function buildProjectAppContext(input: {
  readonly thread: Pick<OrchestrationV2AppThread, "role" | "managedByThreadId">;
  readonly project:
    | {
        readonly instructions?: string | null | undefined;
        readonly pinnedContext?: ReadonlyArray<ProjectPinnedContextEntry> | undefined;
      }
    | undefined;
  readonly orchestratorState?: ProjectOrchestratorState | undefined;
}): ReadonlyArray<ProviderAdapter.ProviderAdapterV2AppContextEntry> {
  const entries: Array<ProviderAdapter.ProviderAdapterV2AppContextEntry> = [];
  if (input.thread.role === "orchestrator") {
    entries.push({
      key: "t3_project_orchestrator_role",
      text: T3_CODE_PROJECT_ORCHESTRATOR_INSTRUCTIONS,
      kind: "application",
    });
    if (input.orchestratorState !== undefined) {
      entries.push({
        key: "t3_project_orchestrator_state",
        text: formatProjectOrchestratorState(input.orchestratorState),
        kind: "application",
      });
    }
  } else if (input.thread.role === "worker" || input.thread.managedByThreadId != null) {
    entries.push({
      key: "t3_managed_worker_role",
      text: T3_CODE_MANAGED_WORKER_INSTRUCTIONS,
      kind: "application",
    });
  }
  entries.push(
    ...formatProjectContextChunks(input.project?.instructions, input.project?.pinnedContext).map(
      (chunk) => ({ ...chunk, kind: "application" as const }),
    ),
  );
  return entries;
}

export function providerRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
): RuntimeMode {
  return supportedRuntimeModes === undefined ||
    supportedRuntimeModes.length === 0 ||
    supportedRuntimeModes.includes(runtimeMode)
    ? runtimeMode
    : "approval-required";
}

const refuseAboveCeiling = (
  managedPolicy: ServerSettings.ServerSettingsService["Service"]["managedPolicy"],
  thread: OrchestrationV2AppThread,
) => {
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  return managedPolicy !== undefined &&
    maxRuntimeMode !== undefined &&
    isRuntimeModeAbove(thread.runtimeMode, maxRuntimeMode)
    ? Effect.fail(
        new RuntimePolicyAboveCeilingError({
          threadId: thread.id,
          runtimeMode: thread.runtimeMode,
          maxRuntimeMode,
          organization: managedPolicy.organization,
        }),
      )
    : Effect.void;
};

/** Lays the policy's ceiling over another runtime policy, as `layerFromProjectStore` does. */
export const layerEnforcingCeiling: Layer.Layer<
  RuntimePolicyV2,
  never,
  RuntimePolicyV2 | ServerSettings.ServerSettingsService
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicyV2;
    const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolveWithinCeiling")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        return yield* base.resolve(input);
      }),
    });
  }),
);

export const layerFromProjectStore: Layer.Layer<
  RuntimePolicyV2,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | ServerSettings.ServerSettingsService
  | WorkspaceFolders.WorkspaceFolders
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const projects = yield* ProjectStore.ProjectStoreV2;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    // The same ceiling the orchestrator enforces, fixed for the server's life.
    const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
    const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolve")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const supportedRuntimeModes =
          instance === undefined
            ? undefined
            : (yield* instance.snapshot.getSnapshot).supportedRuntimeModes;
        const cwd =
          input.thread.worktreePath ??
          (yield* projects.get(input.thread.projectId).pipe(
            Effect.mapError(
              (cause) =>
                new RuntimePolicyResolveError({
                  projectId: input.thread.projectId,
                  providerInstanceId: input.modelSelection.instanceId,
                  cause,
                }),
            ),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.fail(
                    new RuntimePolicyResolveError({
                      projectId: input.thread.projectId,
                      providerInstanceId: input.modelSelection.instanceId,
                      cause: "Project not found.",
                    }),
                  ),
                onSome: (project) => Effect.succeed(project.workspaceRoot),
              }),
            ),
          ));
        // The turn can still run in its own cwd, as a single-folder thread does.
        const workspace = yield* workspaceFolders
          .forThread({
            projectId: input.thread.projectId,
            worktreePath: input.thread.worktreePath,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
                Effect.as(undefined),
              ),
            ),
          );
        return ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
          interactionMode: input.thread.interactionMode,
          cwd,
          ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
          ...(workspace === undefined || workspace.folders.length === 0 ? {} : { workspace }),
        });
      }),
    });
  }),
);

export function layerWithOverride(
  override: RuntimePolicyV2Override,
): Layer.Layer<RuntimePolicyV2, never, RuntimePolicyV2> {
  return Layer.effect(
    RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicyV2;
      return {
        resolve: (input) =>
          base.resolve(input).pipe(
            Effect.map((policy) =>
              ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
                ...policy,
                ...(override.cwd === undefined ? {} : { cwd: override.cwd }),
                ...(override.approvalPolicy === undefined
                  ? {}
                  : { approvalPolicy: override.approvalPolicy }),
                ...(override.sandboxPolicy === undefined
                  ? {}
                  : { sandboxPolicy: override.sandboxPolicy }),
                ...(override.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: override.reasoningEffort }),
              }),
            ),
          ),
      } satisfies RuntimePolicyV2Shape;
    }),
  );
}
