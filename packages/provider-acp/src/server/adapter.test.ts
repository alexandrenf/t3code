import { assert, describe, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import type * as EffectAcpSchema from "effect-acp/compat";

import type * as AcpSessionRuntime from "./AcpSessionRuntime.ts";
import { makeAcpAdapterV2 } from "./adapter.ts";

const ACP_TEST_DRIVER = ProviderDriverKind.make("grok");

const AcpTestCapabilities = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: false,
    supportsModelSwitchInSession: false,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: false,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: false,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: false,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsNativeResume: false,
    supportsActiveSteering: true,
    supportsSteeringByInterruptRestart: false,
    supportsQueuedMessages: true,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: false,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: false,
    supportsDynamicToolCallbacks: false,
  },
  approvals: {
    supportsCommandApproval: false,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: false,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: false,
    approvalCallbacksAreLiveOnly: true,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: false,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: false,
    acceptsDeveloperContext: false,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: true,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: false,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "weak",
    nativeItemIds: "strong",
    nativeRequestIds: "strong",
  },
  runtimePolicy: { enforcement: "native" },
} satisfies OrchestrationV2ProviderCapabilities;

const testProviderHostLayer = Layer.succeed(ProviderHost.ProviderHost, {
  paths: { cwd: process.cwd(), providerStatusCacheDir: "/tmp" },
  resolveAttachmentPath: () => null,
  compatibility: () => Effect.undefined,
} as unknown as ProviderHost.ProviderHost["Service"]);

const testLayer = Layer.mergeAll(
  NodeServices.layer,
  NodeCrypto.layerSecureRandom,
  IdAllocator.layer,
  McpProviderSessions.layer,
  testProviderHostLayer,
);

const makeFakeAcpRuntime = (options: {
  readonly sessionId: string;
  readonly onPrompt: (
    payload: Omit<EffectAcpSchema.PromptRequest, "sessionId">,
    promptOptions?: {
      readonly dispatched?: Deferred.Deferred<void>;
      readonly released?: Deferred.Deferred<void>;
    },
  ) => Effect.Effect<EffectAcpSchema.PromptResponse>;
}) =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<AcpSessionRuntime.AcpSessionRuntimeEvent>();
    const startResult: AcpSessionRuntime.AcpSessionRuntimeStartResult = {
      sessionId: options.sessionId,
      initializeResult: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: false },
      },
      sessionSetupResult: { sessionId: options.sessionId },
      modelConfigId: undefined,
    };
    const noop = () => Effect.void;
    const runtime: AcpSessionRuntime.AcpSessionRuntime["Service"] = {
      handleRequestPermission: noop,
      handleElicitation: noop,
      handleMcpConnect: noop,
      handleMcpMessage: noop,
      handleMcpDisconnect: noop,
      handleMcpNotification: noop,
      handleReadTextFile: noop,
      handleWriteTextFile: noop,
      handleCreateTerminal: noop,
      handleTerminalOutput: noop,
      handleTerminalWaitForExit: noop,
      handleTerminalKill: noop,
      handleTerminalRelease: noop,
      handleSessionUpdate: noop,
      handleElicitationComplete: noop,
      handleUnknownExtRequest: noop,
      handleUnknownExtNotification: noop,
      handleExtRequest: noop,
      handleExtNotification: noop,
      initialize: () => Effect.succeed(startResult.initializeResult),
      start: () => Effect.succeed(startResult),
      getEvents: () => Stream.fromQueue(events),
      drainEvents: Effect.void,
      getModeState: Effect.undefined,
      getConfigOptions: Effect.succeed([]),
      configOptionChanges: Stream.empty,
      loadSession: () => Effect.succeed(startResult),
      resumeSession: () => Effect.succeed(startResult),
      forkSession: () => Effect.succeed(startResult),
      listSessions: () => Effect.succeed({ sessions: [] }),
      closeSession: () => Effect.succeed({}),
      deleteSession: () => Effect.succeed({}),
      listProviders: Effect.succeed({ providers: [] }),
      setProvider: () => Effect.succeed({}),
      disableProvider: () => Effect.succeed({}),
      logout: Effect.succeed({}),
      prompt: options.onPrompt,
      cancel: Effect.void,
      setMode: () => Effect.succeed({}),
      setSessionModel: () => Effect.succeed({}),
      setConfigOption: () => Effect.succeed({ configOptions: [] }),
      setModel: () => Effect.void,
      request: () => Effect.succeed({}),
    } as unknown as AcpSessionRuntime.AcpSessionRuntime["Service"];
    return runtime;
  });

const makeTurnInput = (input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly instanceId: ProviderInstanceId;
  readonly runtimePolicy: ProviderAdapter.ProviderAdapterV2RuntimePolicy;
  readonly now: DateTime.Utc;
  readonly ordinal: number;
  readonly text: string;
  readonly appContext?: ProviderAdapter.ProviderAdapterV2TurnInput["appContext"];
}): ProviderAdapter.ProviderAdapterV2TurnInput => ({
  appThread: {
    id: input.threadId,
    projectId: ProjectId.make("project-acp-test"),
    title: "ACP Test",
    providerInstanceId: input.instanceId,
    modelSelection: { instanceId: input.instanceId, model: "default" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: input.providerThread.id,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: input.threadId,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  },
  threadId: input.threadId,
  runId: RunId.make(`run-acp-${input.ordinal}`),
  runOrdinal: input.ordinal,
  providerTurnOrdinal: input.ordinal,
  attemptId: RunAttemptId.make(`attempt-acp-${input.ordinal}`),
  rootNodeId: NodeId.make(`node-acp-${input.ordinal}`),
  providerThread: input.providerThread,
  message: {
    messageId: MessageId.make(`msg-acp-${input.ordinal}`),
    text: input.text,
    attachments: [],
    createdBy: "user",
    creationSource: "web",
  },
  modelSelection: { instanceId: input.instanceId, model: "default" },
  runtimePolicy: input.runtimePolicy,
  ...(input.appContext === undefined ? {} : { appContext: input.appContext }),
});

describe("AcpAdapterV2 appContext formatting", () => {
  it.effect(
    "tags kind='application' with its raw key and kind='untrusted'/omitted with external_ on startTurn and steersWithPrompt",
    () =>
      Effect.gen(function* () {
        const prompts: Array<string> = [];
        const firstPromptStarted = yield* Deferred.make<void>();
        const releaseFirstPrompt = yield* Deferred.make<EffectAcpSchema.PromptResponse>();
        let promptCall = 0;

        const instanceId = ProviderInstanceId.make("acp-app-context-prompt-steer");
        const threadId = ThreadId.make("thread-acp-app-context-prompt-steer");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpTestCapabilities,
            steersWithPrompt: () => true,
            makeRuntime: () =>
              makeFakeAcpRuntime({
                sessionId: "acp-session-1",
                onPrompt: (payload, promptOptions) =>
                  Effect.gen(function* () {
                    promptCall += 1;
                    prompts.push(
                      payload.prompt
                        .flatMap((block) => (block.type === "text" ? [block.text] : []))
                        .join("\n"),
                    );
                    if (promptOptions?.dispatched) {
                      yield* Deferred.succeed(promptOptions.dispatched, undefined);
                    }
                    if (promptCall === 1) {
                      yield* Deferred.succeed(firstPromptStarted, undefined);
                      return yield* Deferred.await(releaseFirstPrompt);
                    }
                    return { stopReason: "end_turn" as const };
                  }),
              }),
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-1"),
          modelSelection: { instanceId, model: "default" },
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: { instanceId, model: "default" },
          runtimePolicy,
        });

        const now = yield* DateTime.now;
        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now,
            ordinal: 1,
            text: "start message",
            appContext: [
              {
                key: "t3_project_orchestrator_role",
                text: "Lead the project.",
                kind: "application",
              },
              {
                key: "mcp_app_untrusted",
                text: "Untrusted note",
                kind: "untrusted",
              },
              {
                key: "mcp_app_default",
                text: "Default note",
              },
            ],
          }),
        );
        yield* Deferred.await(firstPromptStarted);
        const turnEvent = yield* runtime.events.pipe(
          Stream.filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterV2Event,
              { type: "provider_turn.updated" }
            > => event.type === "provider_turn.updated" && event.providerTurn.status === "running",
          ),
          Stream.runHead,
        );
        if (turnEvent._tag !== "Some") return assert.fail("expected running provider turn");

        assert.include(
          prompts[0] ?? "",
          "<t3_project_orchestrator_role>Lead the project.</t3_project_orchestrator_role>",
        );
        assert.notInclude(prompts[0] ?? "", "<external_t3_project_orchestrator_role>");
        assert.include(
          prompts[0] ?? "",
          "<external_mcp_app_untrusted>Untrusted note</external_mcp_app_untrusted>",
        );
        assert.include(
          prompts[0] ?? "",
          "<external_mcp_app_default>Default note</external_mcp_app_default>",
        );

        yield* runtime.steerTurn({
          threadId,
          runId: RunId.make("run-acp-1"),
          providerThread,
          providerTurnId: turnEvent.value.providerTurn.id,
          message: {
            messageId: MessageId.make("msg-acp-steer-1"),
            text: "steer message",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
          appContext: [
            {
              key: "t3_project_orchestrator_role",
              text: "Lead the updated project.",
              kind: "application",
            },
            {
              key: "mcp_app_untrusted",
              text: "Untrusted note v2",
              kind: "untrusted",
            },
            {
              key: "mcp_app_default",
              text: "Default note",
            },
          ],
        });
        yield* Deferred.succeed(releaseFirstPrompt, { stopReason: "end_turn" });
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runDrain,
        );

        assert.lengthOf(prompts, 2);
        assert.include(
          prompts[1] ?? "",
          "<t3_project_orchestrator_role>Lead the updated project.</t3_project_orchestrator_role>",
        );
        assert.notInclude(prompts[1] ?? "", "<external_t3_project_orchestrator_role>");
        assert.include(
          prompts[1] ?? "",
          "<external_mcp_app_untrusted>Untrusted note v2</external_mcp_app_untrusted>",
        );
        assert.notInclude(prompts[1] ?? "", "mcp_app_default");
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );

  it.effect(
    "tags kind='application' and kind='untrusted'/omitted correctly on native flavor.steering",
    () =>
      Effect.gen(function* () {
        const steeredTexts: Array<string> = [];
        const firstPromptStarted = yield* Deferred.make<void>();
        const releaseFirstPrompt = yield* Deferred.make<EffectAcpSchema.PromptResponse>();

        const instanceId = ProviderInstanceId.make("acp-app-context-native-steer");
        const threadId = ThreadId.make("thread-acp-app-context-native-steer");
        const adapter = yield* makeAcpAdapterV2({
          instanceId,
          selfInvocation: yield* resolveSelfInvocation(),
          flavor: {
            driver: ACP_TEST_DRIVER,
            capabilities: AcpTestCapabilities,
            steering: {
              send: (_runtime, _sessionId, text) =>
                Effect.sync(() => {
                  steeredTexts.push(text);
                  return undefined;
                }),
            },
            makeRuntime: () =>
              makeFakeAcpRuntime({
                sessionId: "acp-session-2",
                onPrompt: (_payload, promptOptions) =>
                  Effect.gen(function* () {
                    if (promptOptions?.dispatched) {
                      yield* Deferred.succeed(promptOptions.dispatched, undefined);
                    }
                    yield* Deferred.succeed(firstPromptStarted, undefined);
                    return yield* Deferred.await(releaseFirstPrompt);
                  }),
              }),
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-acp-2"),
          modelSelection: { instanceId, model: "default" },
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: { instanceId, model: "default" },
          runtimePolicy,
        });

        yield* runtime.startTurn(
          makeTurnInput({
            threadId,
            providerThread,
            instanceId,
            runtimePolicy,
            now: yield* DateTime.now,
            ordinal: 1,
            text: "initial turn",
          }),
        );
        yield* Deferred.await(firstPromptStarted);
        const turnEvent = yield* runtime.events.pipe(
          Stream.filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterV2Event,
              { type: "provider_turn.updated" }
            > => event.type === "provider_turn.updated" && event.providerTurn.status === "running",
          ),
          Stream.runHead,
        );
        if (turnEvent._tag !== "Some") return assert.fail("expected running provider turn");

        yield* runtime.steerTurn({
          threadId,
          runId: RunId.make("run-acp-1"),
          providerThread,
          providerTurnId: turnEvent.value.providerTurn.id,
          message: {
            messageId: MessageId.make("msg-acp-native-steer-1"),
            text: "native steer body",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
          appContext: [
            {
              key: "t3_project_orchestrator_role",
              text: "Orchestrate workers.",
              kind: "application",
            },
            {
              key: "mcp_app_note",
              text: "External note",
            },
          ],
        });
        yield* Deferred.succeed(releaseFirstPrompt, { stopReason: "end_turn" });
        yield* runtime.events.pipe(
          Stream.takeUntil((event) => event.type === "turn.terminal"),
          Stream.runDrain,
        );

        assert.lengthOf(steeredTexts, 1);
        assert.include(
          steeredTexts[0] ?? "",
          "<t3_project_orchestrator_role>Orchestrate workers.</t3_project_orchestrator_role>",
        );
        assert.notInclude(steeredTexts[0] ?? "", "<external_t3_project_orchestrator_role>");
        assert.include(
          steeredTexts[0] ?? "",
          "<external_mcp_app_note>External note</external_mcp_app_note>",
        );
        assert.isTrue((steeredTexts[0] ?? "").endsWith("native steer body"));
      }).pipe(Effect.scoped, Effect.provide(testLayer)),
  );
});
