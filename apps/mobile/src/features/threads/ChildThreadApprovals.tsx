import { useAtomValue } from "@effect/atom-react";
import { sideThreadKindOf } from "@t3tools/client-runtime/side-thread";
import {
  buildPendingUserInputAnswers,
  setPendingUserInputCustomAnswer,
  togglePendingUserInputOptionSelection,
  type PendingUserInputDraftAnswer,
} from "@t3tools/client-runtime/state/pending-user-input";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  seedUserInputDraftAnswers,
  type ChildThreadApproval,
  type ChildThreadUserInput,
  type ThreadUserInputQuestion,
} from "@t3tools/client-runtime/state/thread-requests";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ThreadId,
  type RuntimeRequestId,
  type ScopedThreadRef,
  type UserInputAttachments,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { Keyboard, Pressable, ScrollView, View } from "react-native";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  type DerivedValue,
} from "react-native-reanimated";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import {
  composerAttachmentUploadKey,
  type ComposerAttachmentUploadState,
} from "../../lib/composerAttachmentUploadQueue";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  composerAttachmentUploadBlockReason,
  composerAttachmentUploadsAtom,
  composerAttachmentsStillUploading,
} from "../../state/composer-attachment-uploads";
import { useEnvironmentServerConfig, useProject, useQuietThreadShell } from "../../state/entities";
import { resolveQuestionImagePreparations } from "../../state/question-attachment-preparation";
import {
  questionAttachmentDraftKey,
  questionAttachmentDraftPrefix,
  questionAttachmentPreparationAtom,
} from "../../state/question-attachments";
import { useEnvironmentScope } from "../../state/session";
import {
  childThreadApprovalsAtom,
  childThreadUserInputsAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearComposerDraft,
  composerDraftsAtom,
  questionAttachmentDraftsAtom,
  type ComposerDraft,
} from "../../state/use-composer-drafts";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { PendingUserInputCard } from "./PendingUserInputCard";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

const OPEN_CHILD_THREAD_HIT_SLOP = { top: 6, bottom: 6, left: 4, right: 4 } as const;

const decodeScopedThreadKey = Schema.decodeUnknownSync(Schema.Tuple([EnvironmentId, ThreadId]));

type ChildQuestionAttachmentSnapshot = {
  readonly drafts: Readonly<Record<string, ComposerDraft>>;
  readonly preparationCounts: Readonly<Record<string, number>>;
  readonly uploadStates: Readonly<Record<string, ComposerAttachmentUploadState>>;
};

const EMPTY_PREPARATION_COUNTS: Readonly<Record<string, number>> = {};
const EMPTY_UPLOAD_STATES: Readonly<Record<string, ComposerAttachmentUploadState>> = {};

function sameRecord<T>(a: Readonly<Record<string, T>>, b: Readonly<Record<string, T>>): boolean {
  if (a === b) return true;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
}

function sameChildQuestionAttachmentSnapshot(
  a: ChildQuestionAttachmentSnapshot,
  b: ChildQuestionAttachmentSnapshot,
): boolean {
  return (
    sameRecord(a.drafts, b.drafts) &&
    sameRecord(a.preparationCounts, b.preparationCounts) &&
    sameRecord(a.uploadStates, b.uploadStates)
  );
}

const childQuestionAttachmentSnapshotAtom = Atom.family((scopeKey: string) => {
  const [environmentId, threadId] = decodeScopedThreadKey(JSON.parse(scopeKey));
  const prefix = questionAttachmentDraftPrefix(environmentId, threadId);
  return Atom.make((get): ChildQuestionAttachmentSnapshot => {
    const drafts = get(questionAttachmentDraftsAtom(prefix));
    const allPreparationCounts = get(questionAttachmentPreparationAtom);
    let preparationCounts: Record<string, number> | null = null;
    for (const [key, count] of Object.entries(allPreparationCounts)) {
      if (key.startsWith(prefix) && count > 0) {
        preparationCounts ??= {};
        preparationCounts[key] = count;
      }
    }

    const uploadKeys = new Set<string>();
    for (const draft of Object.values(drafts)) {
      for (const attachment of draft.attachments) {
        uploadKeys.add(composerAttachmentUploadKey(environmentId, attachment.id));
      }
    }

    let uploadStates: Record<string, ComposerAttachmentUploadState> | null = null;
    if (uploadKeys.size > 0) {
      const allUploadStates = get(composerAttachmentUploadsAtom);
      for (const uploadKey of uploadKeys) {
        const state = allUploadStates[uploadKey];
        if (state !== undefined) {
          uploadStates ??= {};
          uploadStates[uploadKey] = state;
        }
      }
    }

    return {
      drafts,
      preparationCounts: preparationCounts ?? EMPTY_PREPARATION_COUNTS,
      uploadStates: uploadStates ?? EMPTY_UPLOAD_STATES,
    };
  }).pipe(Atom.withEquality(sameChildQuestionAttachmentSnapshot));
});

function OpenChildThreadButton(props: {
  readonly thread: ScopedThreadRef;
  readonly title: string;
}) {
  const gt = useGT();
  const openLinkedThread = useOpenLinkedThread();
  const childShell = useQuietThreadShell(props.thread);
  const childKind = sideThreadKindOf(childShell);
  const accessibilityLabel =
    childKind === "worker"
      ? gt("Open worker {title}", { title: props.title })
      : childKind === "side-chat"
        ? gt("Open side chat {title}", { title: props.title })
        : gt("Open subagent {label}", { label: props.title });
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      hitSlop={OPEN_CHILD_THREAD_HIT_SLOP}
      onPress={() => {
        Keyboard.dismiss();
        openLinkedThread({
          environmentId: String(props.thread.environmentId),
          threadId: String(props.thread.threadId),
        });
      }}
      className="min-h-9 shrink-0 flex-row items-center gap-1 rounded-full border border-border bg-card px-3 py-1.5 active:opacity-70"
    >
      <AppText className="text-xs font-t3-medium text-foreground-secondary">
        {childKind === "worker" ? (
          <T>Open worker</T>
        ) : childKind === "side-chat" ? (
          <T>Open side chat</T>
        ) : (
          <T>Open subagent</T>
        )}
      </AppText>
      <SymbolView
        name="arrow.up.right"
        size={10}
        tintColorClassName="accent-foreground-muted"
        type="monochrome"
      />
    </Pressable>
  );
}

function ChildApproval({ entry }: { readonly entry: ChildThreadApproval }) {
  const gt = useGT();
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <View className="mx-3.5 my-2 gap-2">
      <View className="flex-row items-center justify-between gap-2">
        <AppText className="min-w-0 flex-1 font-t3-bold text-sm text-foreground" numberOfLines={1}>
          <T>
            Approval from <Var>{entry.title}</Var>
          </T>
        </AppText>
        <OpenChildThreadButton thread={entry.thread} title={entry.title} />
      </View>
      <PendingApprovalCard
        canOperateThread={canRespond}
        approval={entry.approval}
        respondingApprovalId={responding ? entry.approval.requestId : null}
        onRespond={async (requestId, decision) => {
          if (!canRespond || responding) return;
          setResponding(true);
          setError(null);
          const result = await respond({
            environmentId: entry.thread.environmentId,
            input: { threadId: entry.thread.threadId, requestId, decision },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const failure = squashAtomCommandFailure(result);
            setError(
              failure instanceof Error
                ? failure.message
                : gt("Failed to submit approval decision."),
            );
          }
          setResponding(false);
          return result;
        }}
      />
      {error !== null ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

export function collectChildUserInputAttachments(input: {
  readonly thread: ScopedThreadRef;
  readonly requestId: RuntimeRequestId;
  readonly questions: ReadonlyArray<Pick<ThreadUserInputQuestion, "id">>;
  readonly composerDrafts: Readonly<Record<string, ComposerDraft>>;
  readonly preparationCounts: Readonly<Record<string, number>>;
}):
  | { readonly _tag: "preparing" }
  | { readonly _tag: "not_ready" }
  | {
      readonly _tag: "ready";
      readonly attachmentsByQuestionId: UserInputAttachments | undefined;
    } {
  const attachmentsByQuestionId = new Map<string, UserInputAttachments[string]>();
  for (const question of input.questions) {
    const key = questionAttachmentDraftKey(
      input.thread.environmentId,
      input.thread.threadId,
      input.requestId,
      question.id,
    );
    if ((input.preparationCounts[key] ?? 0) > 0) return { _tag: "preparing" };
    const attachments = input.composerDrafts[key]?.attachments ?? [];
    if (attachments.length === 0) continue;
    if (
      attachments.some(
        (attachment) =>
          !attachment.uploadedAttachmentId ||
          attachment.uploadEnvironmentId !== input.thread.environmentId,
      )
    ) {
      return { _tag: "not_ready" };
    }
    attachmentsByQuestionId.set(
      question.id,
      attachments.map((attachment) => ({
        type: attachment.type,
        id: attachment.uploadedAttachmentId!,
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      })),
    );
  }
  return {
    _tag: "ready",
    attachmentsByQuestionId:
      attachmentsByQuestionId.size > 0 ? Object.fromEntries(attachmentsByQuestionId) : undefined,
  };
}

function pruneChildUserInputAttachmentDrafts(
  thread: ScopedThreadRef,
  requestId: RuntimeRequestId,
  questions: ReadonlyArray<Pick<ThreadUserInputQuestion, "id">>,
): void {
  const drafts = appAtomRegistry.get(composerDraftsAtom);
  const counts = { ...appAtomRegistry.get(questionAttachmentPreparationAtom) };
  let changed = false;
  for (const question of questions) {
    const key = questionAttachmentDraftKey(
      thread.environmentId,
      thread.threadId,
      requestId,
      question.id,
    );
    resolveQuestionImagePreparations(key, null);
    if (drafts[key]) clearComposerDraft(key);
    if (key in counts) {
      delete counts[key];
      changed = true;
    }
  }
  if (changed) appAtomRegistry.set(questionAttachmentPreparationAtom, counts);
}

function ChildUserInput({
  entry,
  maxHeight,
  onInputFocusChange,
}: {
  readonly entry: ChildThreadUserInput;
  readonly maxHeight: DerivedValue<number>;
  readonly onInputFocusChange?: (focused: boolean) => void;
}) {
  const gt = useGT();
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const serverConfig = useEnvironmentServerConfig(entry.thread.environmentId);
  const {
    drafts: attachmentDrafts,
    preparationCounts,
    uploadStates,
  } = useAtomValue(
    childQuestionAttachmentSnapshotAtom(
      JSON.stringify([entry.thread.environmentId, entry.thread.threadId]),
    ),
  );
  const workerShell = useQuietThreadShell(entry.thread);
  const workerProject = useProject(
    workerShell
      ? { environmentId: workerShell.environmentId, projectId: workerShell.projectId }
      : null,
  );
  const [rawDrafts, setRawDrafts] = useState<Record<string, PendingUserInputDraftAnswer>>({});
  const [collapsed, setCollapsed] = useState(false);
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cardProgress = useSharedValue(1);
  const cardCoverage = useSharedValue(0);

  const answerDrafts = seedUserInputDraftAnswers(entry.userInput.questions, rawDrafts);
  const drafts: Record<string, PendingUserInputDraftAnswer> = Object.fromEntries(
    entry.userInput.questions.map((question) => {
      const key = questionAttachmentDraftKey(
        entry.thread.environmentId,
        entry.thread.threadId,
        entry.userInput.requestId,
        question.id,
      );
      const attachments = attachmentDrafts[key]?.attachments ?? [];
      const uploadInput = {
        environmentId: entry.thread.environmentId,
        attachments,
        serverConfig,
        states: uploadStates,
      };
      return [
        question.id,
        {
          ...answerDrafts[question.id],
          attachmentCount: attachments.length,
          attachmentsBlocked:
            (attachments.length > 0 && serverConfig === null) ||
            (preparationCounts[key] ?? 0) > 0 ||
            composerAttachmentsStillUploading(uploadInput) ||
            composerAttachmentUploadBlockReason({
              ...uploadInput,
              connected: true,
            }) !== null,
        },
      ];
    }),
  );
  const answers = buildPendingUserInputAnswers(entry.userInput.questions, drafts);

  const handleSelectOption = (
    _requestId: RuntimeRequestId,
    question: ThreadUserInputQuestion,
    value: string,
  ) => {
    setRawDrafts((current) => {
      const seeded = seedUserInputDraftAnswers([question], current)[question.id];
      return {
        ...current,
        [question.id]: togglePendingUserInputOptionSelection(question, seeded, value),
      };
    });
  };

  const handleChangeCustomAnswer = (
    _requestId: RuntimeRequestId,
    questionId: string,
    customAnswer: string,
  ) => {
    const question = entry.userInput.questions.find((candidate) => candidate.id === questionId);
    if (!question) return;
    setRawDrafts((current) => {
      const seeded = seedUserInputDraftAnswers([question], current)[question.id];
      return {
        ...current,
        [question.id]: setPendingUserInputCustomAnswer(question, seeded, customAnswer),
      };
    });
  };

  const handleSubmit = async () => {
    if (
      !canRespond ||
      responding ||
      answers === null ||
      entry.userInput.responseCapability === "not_resumable"
    ) {
      return;
    }
    const collected = collectChildUserInputAttachments({
      thread: entry.thread,
      requestId: entry.userInput.requestId,
      questions: entry.userInput.questions,
      composerDrafts: appAtomRegistry.get(composerDraftsAtom),
      preparationCounts: appAtomRegistry.get(questionAttachmentPreparationAtom),
    });
    if (collected._tag === "preparing") return;
    if (collected._tag === "not_ready") {
      setError(gt("Wait for uploads to finish, or retry failed uploads."));
      return;
    }
    setResponding(true);
    setError(null);
    const result = await respondToUserInput({
      environmentId: entry.thread.environmentId,
      input: {
        threadId: entry.thread.threadId,
        requestId: entry.userInput.requestId,
        answers,
        ...(collected.attachmentsByQuestionId !== undefined
          ? { attachmentsByQuestionId: collected.attachmentsByQuestionId }
          : {}),
      },
    });
    if (result._tag === "Success") {
      pruneChildUserInputAttachmentDrafts(
        entry.thread,
        entry.userInput.requestId,
        entry.userInput.questions,
      );
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error ? failure.message : gt("Failed to submit user input response."),
      );
    }
    setResponding(false);
    return result;
  };

  const handleDismiss = async () => {
    if (!canRespond || responding || !entry.userInput.dismissible) return;
    setResponding(true);
    setError(null);
    const result = await dismissUserInput({
      environmentId: entry.thread.environmentId,
      input: {
        threadId: entry.thread.threadId,
        requestId: entry.userInput.requestId,
      },
    });
    if (result._tag === "Success") {
      pruneChildUserInputAttachmentDrafts(
        entry.thread,
        entry.userInput.requestId,
        entry.userInput.questions,
      );
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error ? failure.message : gt("Failed to dismiss user input request."),
      );
    }
    setResponding(false);
    return result;
  };

  return (
    <View className="mx-3.5 my-2 gap-2">
      <View className="flex-row items-center justify-between gap-2">
        <AppText className="min-w-0 flex-1 font-t3-bold text-sm text-foreground" numberOfLines={1}>
          <T>
            Question from <Var>{entry.title}</Var>
          </T>
        </AppText>
        <OpenChildThreadButton thread={entry.thread} title={entry.title} />
      </View>
      <PendingUserInputCard
        inline
        environmentId={entry.thread.environmentId}
        threadId={entry.thread.threadId}
        workspaceRoot={workerShell?.worktreePath ?? workerProject?.workspaceRoot ?? null}
        canOperateThread={canRespond}
        pendingUserInput={entry.userInput}
        maxHeight={maxHeight}
        collapsed={collapsed}
        onToggleCollapsed={() => setCollapsed((current) => !current)}
        cardProgress={cardProgress}
        cardCoverage={cardCoverage}
        drafts={drafts}
        answers={answers}
        respondingUserInputId={responding ? entry.userInput.requestId : null}
        onSelectOption={handleSelectOption}
        onChangeCustomAnswer={handleChangeCustomAnswer}
        onInputFocusChange={onInputFocusChange}
        onSubmit={handleSubmit}
        onDismiss={handleDismiss}
      />
      {error !== null ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </AppText>
      ) : null}
    </View>
  );
}

export function ChildThreadApprovals({
  threadRef,
  maxHeight,
  onInputFocusChange,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly maxHeight: DerivedValue<number>;
  readonly onInputFocusChange?: (focused: boolean) => void;
}) {
  const approvals = useAtomValue(childThreadApprovalsAtom(threadRef));
  const userInputs = useAtomValue(childThreadUserInputsAtom(threadRef));
  const heightStyle = useAnimatedStyle(() => ({ maxHeight: Math.min(360, maxHeight.value / 2) }));
  if (approvals.length === 0 && userInputs.length === 0) return null;
  return (
    <Animated.View style={heightStyle} className="overflow-hidden">
      <ScrollView keyboardShouldPersistTaps="handled" nestedScrollEnabled style={{ flexShrink: 1 }}>
        {approvals.map((entry) => (
          <ChildApproval
            key={JSON.stringify([
              "approval",
              entry.thread.environmentId,
              entry.thread.threadId,
              entry.approval.requestId,
            ])}
            entry={entry}
          />
        ))}
        {userInputs.map((entry) => (
          <ChildUserInput
            key={JSON.stringify([
              "user_input",
              entry.thread.environmentId,
              entry.thread.threadId,
              entry.userInput.requestId,
            ])}
            entry={entry}
            maxHeight={maxHeight}
            onInputFocusChange={onInputFocusChange}
          />
        ))}
      </ScrollView>
    </Animated.View>
  );
}
