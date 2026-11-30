import { useAtomValue } from "@effect/atom-react";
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
  type RuntimeRequestId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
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
import { useProject, useThreadShell } from "../../state/entities";
import { useEnvironmentScope } from "../../state/session";
import {
  childThreadApprovalsAtom,
  childThreadUserInputsAtom,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { PendingApprovalCard } from "./PendingApprovalCard";
import { PendingUserInputCard } from "./PendingUserInputCard";
import { useOpenLinkedThread } from "./useOpenLinkedThread";

function OpenWorkerButton(props: { readonly thread: ScopedThreadRef; readonly title: string }) {
  const gt = useGT();
  const openLinkedThread = useOpenLinkedThread();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt("Open worker {title}", { title: props.title })}
      onPress={() => {
        Keyboard.dismiss();
        openLinkedThread({
          environmentId: String(props.thread.environmentId),
          threadId: String(props.thread.threadId),
        });
      }}
      className="flex-row items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 active:opacity-70"
    >
      <AppText className="text-xs font-t3-medium text-foreground-secondary">
        <T>Open worker</T>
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
        <OpenWorkerButton thread={entry.thread} title={entry.title} />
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

function ChildUserInput({
  entry,
  maxHeight,
}: {
  readonly entry: ChildThreadUserInput;
  readonly maxHeight: DerivedValue<number>;
}) {
  const gt = useGT();
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respondToUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const dismissUserInput = useAtomCommand(threadEnvironment.dismissUserInput, {
    reportFailure: false,
  });
  const workerShell = useThreadShell(entry.thread);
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

  const drafts = seedUserInputDraftAnswers(entry.userInput.questions, rawDrafts);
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
    if (!canRespond || responding || answers === null) return;
    setResponding(true);
    setError(null);
    const result = await respondToUserInput({
      environmentId: entry.thread.environmentId,
      input: {
        threadId: entry.thread.threadId,
        requestId: entry.userInput.requestId,
        answers,
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error ? failure.message : gt("Failed to submit user input response."),
      );
    }
    setResponding(false);
    return result;
  };

  const handleDismiss = async () => {
    if (!canRespond || responding) return;
    setResponding(true);
    setError(null);
    const result = await dismissUserInput({
      environmentId: entry.thread.environmentId,
      input: {
        threadId: entry.thread.threadId,
        requestId: entry.userInput.requestId,
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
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
        <OpenWorkerButton thread={entry.thread} title={entry.title} />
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
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly maxHeight: DerivedValue<number>;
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
          />
        ))}
      </ScrollView>
    </Animated.View>
  );
}
