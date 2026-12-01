export type OrchestratorPlaybookId =
  | "orient-project"
  | "plan-and-delegate"
  | "triage-prs-ci"
  | "audit-board"
  | "draft-instructions";

export type OrchestratorPlaybookActionMode = "send" | "prefill";

export interface OrchestratorPlaybookDefinition {
  readonly id: OrchestratorPlaybookId;
  readonly mode: OrchestratorPlaybookActionMode;
  readonly prompt: string;
}

export function buildOrchestratorInitPrompt(input: {
  readonly projectTitle?: string | null | undefined;
  readonly activeWorkerCount: number;
}): string {
  const projectName = input.projectTitle?.trim();
  const projectScope = projectName ? ` for "${projectName}"` : "";

  if (input.activeWorkerCount > 0) {
    return [
      `Orient yourself as the Project Orchestrator${projectScope} and brief me on the active board.`,
      "",
      "1. List all managed workers with `t3_thread_list({ managedByCurrentThread: true })` and read project instructions/pinned context with `t3_project_read`.",
      "2. Inspect any active, failed, or waiting workers (`t3_thread_read`, `t3_pending_request`) and open PRs (`pull_request_list`).",
      "3. Answer unambiguous worker questions that follow directly from project instructions, and escalate approvals or product decisions to me.",
      "4. Report a concise status briefing (worker links, branch/PR state, blockers/decisions needed, and recommended next actions) without making code edits.",
    ].join("\n");
  }

  return [
    `Initialize yourself as the Project Orchestrator${projectScope} so you are ready to coordinate parallel worker threads.`,
    "",
    "1. Inspect the repository layout, key contributor docs (`AGENTS.md`, `CLAUDE.md`, `README.md`), package scripts, and git status/default branch.",
    "2. Check existing project instructions and pinned context (`t3_project_read`), open PRs (`pull_request_list`), open issues (`list_issues`), and existing threads (`t3_thread_list`).",
    "3. If project instructions or pinned context are empty, draft a concise starter set (architecture boundaries, verification commands, key docs) and ask before saving with `t3_project_update`.",
    "4. Do not edit files or launch workers yet. Reply with a compact Project Readiness Briefing and ask what goal we should orchestrate first.",
  ].join("\n");
}

export const ORCHESTRATOR_PLAYBOOKS: ReadonlyArray<OrchestratorPlaybookDefinition> = [
  {
    id: "plan-and-delegate",
    mode: "prefill",
    prompt:
      "Orchestrate this goal by decomposing it into parallel worktree worker threads with disjoint file ownership, explicit verification commands, and an independent review pass before declaring done:\n\n",
  },
  {
    id: "triage-prs-ci",
    mode: "send",
    prompt: [
      "Triage open PRs and CI across this project:",
      "1. Check open PRs (`pull_request_list`), failing checks (`ci_logs`), and active managed workers (`t3_thread_list({ managedByCurrentThread: true })`).",
      "2. Map each open PR or failing check to its owning worker (or note standalone PRs) and tell me which fixes you recommend steering or launching.",
      "3. Wait for my go-ahead before launching new workers or merging anything.",
    ].join("\n"),
  },
  {
    id: "audit-board",
    mode: "send",
    prompt: [
      "Run a full board briefing and unblock active workers:",
      "1. List all managed workers (`t3_thread_list({ managedByCurrentThread: true })`) and inspect any waiting, failed, or recently completed workers.",
      "2. Answer unambiguous pending worker questions via `t3_pending_request` when project instructions or codebase facts decide them; escalate approvals and product decisions to me.",
      "3. Reply with a concise status table (verbatim thread links, status, blockers, and next steps).",
    ].join("\n"),
  },
  {
    id: "draft-instructions",
    mode: "send",
    prompt: [
      "Review our repository conventions (`AGENTS.md`, `README.md`, test/build scripts) and current project settings (`t3_project_read`).",
      "Propose clear, concise Project Instructions and key Pinned Context entries (architecture docs, test commands, boundaries) that every worker in this project should inherit, preserving any existing entries. Show the draft first and ask before saving via `t3_project_update`.",
    ].join("\n"),
  },
];
