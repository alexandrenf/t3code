import {
  buildOrchestratorInitPrompt,
  ORCHESTRATOR_PLAYBOOKS,
  type OrchestratorPlaybookId,
} from "@t3tools/client-runtime/project-orchestrator";
import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useOrchestratorWorkers, useProject } from "../../state/entities";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";

export interface OrchestratorEmptyStateProps {
  readonly orchestratorRef: ScopedThreadRef;
  readonly projectId?: ProjectId;
  readonly projectTitle?: string | null;
  readonly canOperate: boolean;
  readonly isSending?: boolean;
  readonly onSendPrompt: (prompt: string) => void | Promise<unknown>;
  readonly onPrefillPrompt: (prompt: string) => void;
  readonly topInset?: number;
  readonly bottomInset?: number;
  readonly horizontalPadding?: number;
}

export function orchestratorPlaybookSymbol(id: OrchestratorPlaybookId): AppSymbolName {
  switch (id) {
    case "plan-and-delegate":
      return "arrow.triangle.branch";
    case "triage-prs-ci":
      return PullRequestGlyph.pullRequest;
    case "audit-board":
      return "square.grid.2x2";
    case "draft-instructions":
      return "doc.text";
    case "orient-project":
      return "flowchart";
  }
}

function playbookLabel(id: OrchestratorPlaybookId, gt: ReturnType<typeof useGT>): string {
  switch (id) {
    case "plan-and-delegate":
      return gt("Plan & delegate a feature");
    case "triage-prs-ci":
      return gt("Triage open PRs & CI");
    case "audit-board":
      return gt("Board briefing & unblock");
    case "draft-instructions":
      return gt("Draft project instructions");
    case "orient-project":
      return gt("Orient project");
  }
}

export function OrchestratorEmptyState(props: OrchestratorEmptyStateProps) {
  const gt = useGT();
  const workers = useOrchestratorWorkers(props.orchestratorRef);
  const project = useProject(
    props.projectTitle === undefined && props.projectId !== undefined
      ? { environmentId: props.orchestratorRef.environmentId, projectId: props.projectId }
      : null,
  );
  const keyboardHeight = useKeyboardState((state) => state.height);

  const activeWorkerCount = workers.length;
  const resolvedProjectTitle =
    (props.projectTitle !== undefined ? props.projectTitle : project?.title)?.trim() || null;
  const isSending = props.isSending === true;
  const disabled = !props.canOperate || isSending;

  const title = resolvedProjectTitle
    ? gt("{projectTitle} Orchestrator", { projectTitle: resolvedProjectTitle })
    : gt("Project Orchestrator");
  const subtitle = gt(
    "Coordinates parallel worktree workers, tracks PRs and CI, and keeps project context synced.",
  );
  const primaryLabel =
    activeWorkerCount > 0
      ? gt(
          "{count, plural, one {Brief on {count} active worker} other {Brief on {count} active workers}}",
          { count: activeWorkerCount },
        )
      : gt("Initialize orchestrator");

  const handlePressPrimary = () => {
    if (disabled) return;
    void Haptics.selectionAsync();
    void props.onSendPrompt(
      buildOrchestratorInitPrompt({
        projectTitle: resolvedProjectTitle,
        activeWorkerCount,
      }),
    );
  };

  const handlePressPlaybook = (mode: "send" | "prefill", prompt: string) => {
    if (disabled) return;
    void Haptics.selectionAsync();
    if (mode === "prefill") {
      props.onPrefillPrompt(prompt);
    } else {
      void props.onSendPrompt(prompt);
    }
  };

  const topInset = props.topInset ?? 0;
  const bottomInset = props.bottomInset ?? 0;
  const horizontalPadding = props.horizontalPadding ?? 0;

  return (
    <ScrollView
      className="flex-1"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      showsVerticalScrollIndicator={false}
      contentContainerStyle={{
        flexGrow: 1,
        justifyContent: "center",
        paddingTop: topInset + 16,
        paddingBottom: bottomInset + (bottomInset > 0 ? 80 : 16) + keyboardHeight,
        paddingHorizontal: horizontalPadding + 16,
      }}
    >
      <View className="w-full max-w-[420px] gap-3 self-center rounded-2xl border border-border-subtle bg-card p-4">
        <View className="flex-row items-start gap-3">
          <View className="h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border-subtle bg-subtle">
            <SymbolView
              name="flowchart"
              size={18}
              tintColorClassName="accent-adaptive-indigo-600-300"
              type="monochrome"
            />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text
              accessibilityRole="header"
              className="text-base font-t3-semibold text-foreground"
              numberOfLines={1}
            >
              {title}
            </Text>
            <Text className="text-xs leading-snug text-foreground-secondary">{subtitle}</Text>
          </View>
        </View>

        <Pressable
          accessibilityRole="button"
          accessibilityLabel={primaryLabel}
          accessibilityState={{ disabled, busy: isSending }}
          disabled={disabled}
          onPress={handlePressPrimary}
          className={cn(
            "min-h-11 w-full flex-row items-center justify-center gap-2 rounded-xl px-4 py-2.5 active:opacity-80",
            disabled ? "border border-border-subtle bg-subtle-strong opacity-60" : "bg-primary",
          )}
        >
          {isSending ? (
            <AppActivityIndicator
              size="small"
              colorClassName={disabled ? "accent-foreground-muted" : "accent-primary-foreground"}
            />
          ) : (
            <SymbolView
              name="flowchart"
              size={15}
              tintColorClassName={
                disabled ? "accent-foreground-muted" : "accent-primary-foreground"
              }
              type="monochrome"
            />
          )}
          <Text
            className={cn(
              "shrink text-center text-sm font-t3-semibold",
              disabled ? "text-foreground-muted" : "text-primary-foreground",
            )}
            numberOfLines={1}
          >
            {primaryLabel}
          </Text>
        </Pressable>

        <View className="gap-2">
          {ORCHESTRATOR_PLAYBOOKS.map((playbook) => {
            const label = playbookLabel(playbook.id, gt);
            const trailingSymbol: AppSymbolName =
              playbook.mode === "prefill" ? "square.and.pencil" : "chevron.right";
            return (
              <Pressable
                key={playbook.id}
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{
                  disabled,
                  busy: isSending && playbook.mode === "send",
                }}
                disabled={disabled}
                onPress={() => handlePressPlaybook(playbook.mode, playbook.prompt)}
                className="min-h-11 flex-row items-center justify-between gap-2.5 rounded-xl border border-border-subtle bg-subtle px-3.5 py-2.5 active:opacity-70 disabled:opacity-50"
              >
                <View className="min-w-0 flex-1 flex-row items-center gap-2.5">
                  <SymbolView
                    name={orchestratorPlaybookSymbol(playbook.id)}
                    size={15}
                    tintColorClassName="accent-foreground-secondary"
                    type="monochrome"
                  />
                  <Text
                    className="min-w-0 shrink text-sm font-t3-medium text-foreground"
                    numberOfLines={1}
                  >
                    {label}
                  </Text>
                </View>
                <SymbolView
                  name={trailingSymbol}
                  size={13}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
              </Pressable>
            );
          })}
        </View>
      </View>
    </ScrollView>
  );
}
