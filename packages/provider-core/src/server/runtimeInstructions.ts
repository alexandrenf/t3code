import type { AgentFeedbackMode, ProjectPinnedContextEntry } from "@t3tools/contracts";

import type { ProviderAdapterV2RuntimePolicy } from "./ProviderAdapter.ts";

/** None while agent feedback is off, so users who never opt in pay no context for it. */
export const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when a T3 tool or `t3` command fails or gives a wrong result, the user corrects how you use T3 Code, or a T3 capability you looked for is missing. Once per problem; also when the user asks. Only about T3 Code, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, not gh or cafe, to read, list, open, edit, review, reply on, close, or merge PRs, and ci_logs and ci_rerun for their checks. pull_request_create links for you.
If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

/** Omit model and effort when the harness manages them dynamically. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** Adds the folder list of a multi-folder thread. */
  readonly runtimePolicy?: Pick<ProviderAdapterV2RuntimePolicy, "cwd" | "workspace"> | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && model !== "auto" && model !== "default" ? `, as ${modelLabel}` : "";
  const effortInfo = effort ? ` with ${effort} reasoning effort` : "";
  const runtimeInfo = `<runtime_info>In case you're asked: you are running in T3 Code through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in T3 Code's files viewer.</runtime_info>`;
  const feedbackLine = AGENT_FEEDBACK_INSTRUCTIONS[runtime.agentFeedback ?? "off"];
  const feedback = feedbackLine ? `\n${feedbackLine}` : "";
  const workspace =
    runtime.runtimePolicy === undefined ? "" : buildWorkspaceInstructions(runtime.runtimePolicy);
  const linked =
    runtime.pullRequestLinking === false
      ? runtimeInfo
      : `${runtimeInfo}\n\n${PULL_REQUEST_LINKING_INSTRUCTIONS}`;
  return [linked + feedback, ...(workspace === "" ? [] : [workspace])].join("\n\n");
}

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterV2RuntimePolicy, "cwd" | "workspace">,
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const head = [
    "<workspace_folders>",
    "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.",
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  // Reserve room for the line that counts folders left out.
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}

/** Codex truncates additionalContext entries over 4,000 bytes; keep every chunk strictly below it. */
export const PROJECT_CONTEXT_CHUNK_MAX_BYTES = 3_600;

export interface ProjectContextChunk {
  readonly key: string;
  readonly text: string;
}

function utf8CharBytes(cp: number): number {
  return cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
}

/** Splits UTF-8 text into chunks of at most `maxBodyBytes` without breaking code points. */
function splitUtf8Text(text: string, maxBodyBytes: number): ReadonlyArray<string> {
  if (text.length === 0) return [];
  if (byteLength(text) <= maxBodyBytes) return [text];
  const chunks: Array<string> = [];
  let start = 0;
  const minPreferredSplitBytes = Math.floor(maxBodyBytes * 0.25);
  while (start < text.length) {
    let bytes = 0;
    let end = start;
    let lastParagraphEnd = -1;
    let lastLineEnd = -1;
    let lastSpaceEnd = -1;
    while (end < text.length) {
      const cp = text.codePointAt(end)!;
      const charBytes = utf8CharBytes(cp);
      const step = cp > 0xffff ? 2 : 1;
      if (bytes + charBytes > maxBodyBytes && end > start) break;
      bytes += charBytes;
      end += step;
      if (bytes >= minPreferredSplitBytes) {
        if (cp === 0x0a && end >= start + 2 && text.charCodeAt(end - 2) === 0x0a) {
          lastParagraphEnd = end;
        } else if (cp === 0x0a) {
          lastLineEnd = end;
        } else if (cp === 0x20 || cp === 0x09) {
          lastSpaceEnd = end;
        }
      }
    }
    const splitAt =
      end === text.length
        ? end
        : lastParagraphEnd > start
          ? lastParagraphEnd
          : lastLineEnd > start
            ? lastLineEnd
            : lastSpaceEnd > start
              ? lastSpaceEnd
              : end;
    const cleaned = text.slice(start, splitAt).trim();
    if (cleaned.length > 0) chunks.push(cleaned);
    start = splitAt;
  }
  return chunks;
}

function wrapChunkedTag(
  keyPrefix: string,
  tagName: string,
  bodies: ReadonlyArray<string>,
): ReadonlyArray<ProjectContextChunk> {
  if (bodies.length === 0) return [];
  if (bodies.length === 1) {
    return [
      {
        key: `${keyPrefix}_01`,
        text: `<${tagName}>\n${bodies[0]}\n</${tagName}>`,
      },
    ];
  }
  return bodies.map((body, index) => ({
    key: `${keyPrefix}_${String(index + 1).padStart(2, "0")}`,
    text: `<${tagName} part="${index + 1}/${bodies.length}">\n${body}\n</${tagName}>`,
  }));
}

const PROJECT_CONTEXT_CLOSING_TAG =
  /<\/(project_instructions|project_pinned_context|t3_project_)/gi;

function escapeProjectContextClosingTags(value: string): string {
  return value.replaceAll(PROJECT_CONTEXT_CLOSING_TAG, "<\\/$1");
}

function sanitizePinnedLabel(label: string): string {
  const cleaned = label
    .replaceAll(LINE_BREAKING, " ")
    .replaceAll(/[<>]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();
  return cleaned.length > 0 ? cleaned : "context";
}

/**
 * Splits project instructions and pinned context entries into UTF-8 byte-bounded `appContext`
 * chunks so every provider (including Codex's 4,000-byte entry cap) receives them intact.
 */
export function formatProjectContextChunks(
  instructions: string | null | undefined,
  pinnedContext: ReadonlyArray<ProjectPinnedContextEntry> | undefined,
  maxBytes: number = PROJECT_CONTEXT_CHUNK_MAX_BYTES,
): ReadonlyArray<ProjectContextChunk> {
  const result: Array<ProjectContextChunk> = [];
  const trimmedInstructions = instructions?.trim() ?? "";
  if (trimmedInstructions.length > 0) {
    const tag = "project_instructions";
    const wrapperOverhead = byteLength(`<${tag} part="999/999">\n\n</${tag}>`);
    const bodyBudget = Math.max(64, maxBytes - wrapperOverhead);
    result.push(
      ...wrapChunkedTag(
        "t3_project_instructions",
        tag,
        splitUtf8Text(escapeProjectContextClosingTags(trimmedInstructions), bodyBudget),
      ),
    );
  }
  if (pinnedContext !== undefined && pinnedContext.length > 0) {
    const tag = "project_pinned_context";
    const wrapperOverhead = byteLength(`<${tag} part="999/999">\n\n</${tag}>`);
    const bodyBudget = Math.max(64, maxBytes - wrapperOverhead);
    const formattedEntries = pinnedContext.map(
      (entry) =>
        `- [${entry.kind}] ${sanitizePinnedLabel(entry.label)}: ${escapeProjectContextClosingTags(entry.value.trim())}`,
    );
    const bodies: Array<string> = [];
    let current = "";
    for (const entry of formattedEntries) {
      if (byteLength(entry) > bodyBudget) {
        if (current.length > 0) {
          bodies.push(current);
          current = "";
        }
        bodies.push(...splitUtf8Text(entry, bodyBudget));
        continue;
      }
      const next = current.length === 0 ? entry : `${current}\n${entry}`;
      if (byteLength(next) <= bodyBudget) {
        current = next;
      } else {
        if (current.length > 0) bodies.push(current);
        current = entry;
      }
    }
    if (current.length > 0) bodies.push(current);
    result.push(...wrapChunkedTag("t3_project_pinned_context", tag, bodies));
  }
  return result;
}
