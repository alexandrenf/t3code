import { useAtomValue } from "@effect/atom-react";
import {
  buildPendingUserInputAnswers,
  isPendingUserInputOptionSelected,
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
  type ChildThreadUserInput,
} from "@t3tools/client-runtime/state/thread-requests";
import { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";

import { useRightPanelStore } from "../../rightPanelStore";
import { useEnvironmentScope } from "../../state/session";
import { childThreadUserInputsAtom, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

function ChildQuestion({
  entry,
  parentRef,
}: {
  readonly entry: ChildThreadUserInput;
  readonly parentRef: ScopedThreadRef | null;
}) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToUserInput, { reportFailure: false });
  const gt = useGT();
  const [draftAnswers, setDraftAnswers] = useState<Record<string, PendingUserInputDraftAnswer>>(
    () => seedUserInputDraftAnswers(entry.userInput.questions, {}),
  );
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { userInput } = entry;

  const isLive = userInput.responseCapability !== "not_resumable";
  const resolvedAnswers = buildPendingUserInputAnswers(userInput.questions, draftAnswers);
  const canOpenWorker =
    parentRef !== null && parentRef.environmentId === entry.thread.environmentId;

  const handleSubmit = async () => {
    if (!canRespond || !isLive || responding || resolvedAnswers === null) return;
    setResponding(true);
    setError(null);
    const result = await respond({
      environmentId: entry.thread.environmentId,
      input: {
        threadId: entry.thread.threadId,
        requestId: userInput.requestId,
        answers: resolvedAnswers,
      },
    });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(failure instanceof Error ? failure.message : gt("Failed to submit answer."));
    }
    setResponding(false);
  };

  return (
    <section
      aria-label={gt("Question from {title}", { title: entry.title })}
      data-testid={`child-thread-question-${userInput.requestId}`}
      className="rounded-lg border border-border bg-background p-3 text-xs"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <p className="min-w-0 truncate font-medium">
          <T>
            Question from <Var>{entry.title}</Var>
          </T>
        </p>
        {canOpenWorker ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() =>
              useRightPanelStore.getState().openThread(parentRef, entry.thread.threadId)
            }
          >
            <ExternalLinkIcon aria-hidden />
            <T>Open worker</T>
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-3">
        {userInput.questions.map((question) => {
          const draft = draftAnswers[question.id];
          return (
            <div key={question.id} className="flex flex-col gap-1.5">
              {question.header ? (
                <p className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
                  {question.header}
                </p>
              ) : null}
              <p className="text-foreground">{question.question}</p>
              {question.options.length > 0 ? (
                <div className="flex flex-wrap gap-1.5">
                  {question.options.map((option) => {
                    const optionValue = option.value ?? option.label;
                    const selected = isPendingUserInputOptionSelected(question, draft, optionValue);
                    return (
                      <Button
                        key={optionValue}
                        type="button"
                        size="xs"
                        variant={selected ? "default" : "outline"}
                        disabled={!canRespond || !isLive || responding}
                        onClick={() =>
                          setDraftAnswers((current) => ({
                            ...current,
                            [question.id]: togglePendingUserInputOptionSelection(
                              question,
                              current[question.id],
                              optionValue,
                            ),
                          }))
                        }
                      >
                        {option.label}
                      </Button>
                    );
                  })}
                </div>
              ) : null}
              {question.allowCustomAnswer !== false ? (
                <Input
                  size="sm"
                  aria-label={question.question}
                  placeholder={gt("Type an answer…")}
                  disabled={!canRespond || !isLive || responding}
                  value={draft?.customAnswer ?? ""}
                  onChange={(event) =>
                    setDraftAnswers((current) => ({
                      ...current,
                      [question.id]: setPendingUserInputCustomAnswer(
                        question,
                        current[question.id],
                        event.target.value,
                      ),
                    }))
                  }
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                    if (event.key === "Enter" && resolvedAnswers !== null) {
                      event.preventDefault();
                      void handleSubmit();
                    }
                  }}
                />
              ) : null}
            </div>
          );
        })}
      </div>
      {!isLive ? (
        <p className="mt-2 text-warning">
          <T>Provider process is gone. Interrupt or restart the child thread to respond.</T>
        </p>
      ) : null}
      <div className="mt-2.5 flex items-center gap-2">
        <Button
          type="button"
          size="xs"
          variant="default"
          disabled={!canRespond || !isLive || responding || resolvedAnswers === null}
          onClick={() => void handleSubmit()}
        >
          {responding ? <T>Sending…</T> : <T>Send answer</T>}
        </Button>
      </div>
      {error !== null ? (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      ) : null}
    </section>
  );
}

export function ChildThreadQuestions({ threadRef }: { threadRef: ScopedThreadRef | null }) {
  const userInputs = useAtomValue(childThreadUserInputsAtom(threadRef));
  if (userInputs.length === 0) return null;
  return (
    <div className="mb-2 flex max-h-80 flex-col gap-2 overflow-auto">
      {userInputs.map((entry) => (
        <ChildQuestion
          key={JSON.stringify([
            entry.thread.environmentId,
            entry.thread.threadId,
            entry.userInput.requestId,
          ])}
          entry={entry}
          parentRef={threadRef}
        />
      ))}
    </div>
  );
}
