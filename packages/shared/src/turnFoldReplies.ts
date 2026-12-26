import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { looksLikeInterimNarration } from "./orchestrationV2Timeline.ts";

type AssistantMessagePhase = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "assistant_message" }
>["phase"];

type AssistantMessageDelivery = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "assistant_message" }
>["delivery"];

/** One settled turn in order, reduced to what decides which replies a fold keeps visible. */
export type TurnFoldReplyEntry =
  | {
      readonly kind: "assistant";
      readonly id: string;
      readonly text: string;
      readonly phase?: AssistantMessagePhase;
      readonly delivery?: AssistantMessageDelivery;
    }
  | { readonly kind: "steer" }
  /** A settled subagent wake run folded into this turn starts here. */
  | { readonly kind: "wake" }
  | { readonly kind: "question-answer" }
  | { readonly kind: "interactive-pause" }
  | { readonly kind: "reasoning" }
  | {
      readonly kind: "work";
      readonly toolName?: string | undefined;
      /**
       * The caller has not read this row's tool name, or whether it is workspace preparation
       * (which drops the entry). The rules report it through `onUnread` when either could
       * change their result, and the caller reads it and asks again.
       */
      readonly unread?: true;
    };

/** Reports an unread work entry the result depends on. */
export type TurnFoldUnreadHandler = (entry: TurnFoldReplyEntry) => void;

type AssistantReply = Extract<TurnFoldReplyEntry, { readonly kind: "assistant" }>;

const RICH_STRUCTURE_RE = /(?:^#{1,6}\s+\S|^```|^\|.+\|\s*$)/m;
const LIST_ITEM_RE = /^\s*(?:[-*+]|\d+\.)\s+\S/gm;
const EXPLANATION_TIER_TAG_RE = /(?:^|\n)\s*\*{0,2}\[(?:1m|5m|15m)\]\*{0,2}/i;
const MECHANICAL_WAIT_RE =
  /^(?:(?:all\s+)?(?:tests?|checks?|ci|build|suite|job|run|shadow|task|review|delegate|subagent|worker|probe|astra)s?\b.{0,180}\b(?:pass(?:ed|ing)?|green|running|still\s+running|waiting|queued|pending|in\s+progress|launched|started|kicked\s+off|re-?running|checking|polling)|waiting\s+(?:on|for)\b|copy\s+that\b|acknowledged\b|ack\b|got\s+it\b|checking\s+(?:status|logs|ci|tests)\b|holding\s+for\b|standing\s+by\b)/i;

const QUESTION_TOOL_RE = /(?:^|[\s._:/-])(?:askuserquestion|ask_question)$/i;
const INTERACTIVE_PAUSE_TOOL_RE =
  /(?:^|[\s._:/-])(?:askuserquestion|ask_question|request_secret)$/i;
// Tools an agent calls to wait or tidy up after it has already answered.
const HOUSEKEEPING_TOOL_RE =
  /(?:^|[._:/-])(?:watch_pull_request|unwatch_pull_request|link_pull_requests?|link_issue|t3_background_wait|taskstop|manage_task|t3_preview_close|preview_close|device_close|t3_thread_organize|schedule)$/i;
const MAX_HOUSEKEEPING_TOOLS = 4;
// A long answer stays visible across one real tool call before the sign-off, e.g. a notes edit.
const MAX_WORK_AFTER_LONG_ANSWER = 1;
const MIN_ANSWER_LENGTH = 180;
const MIN_LONG_ANSWER_LENGTH = 400;
const MIN_SUBSTANTIVE_WORDS = 120;
// Prefix length kept by server history paging so substantive structure/tier tags and word counts
// survive SQL text bounding without loading multi-megabyte bodies into fold classification.
export const TURN_FOLD_CLASSIFICATION_TEXT_MAX_CHARS = 2048;

function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/).length;
}

/** Short mechanical wait/review-bounce narration that should collapse cleanly (Exp 011). */
export function isMechanicalWaitReply(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (EXPLANATION_TIER_TAG_RE.test(trimmed)) return false;
  if (RICH_STRUCTURE_RE.test(trimmed)) return false;
  const words = countWords(trimmed);
  if (words >= 80 || trimmed.length > 420) return false;
  return MECHANICAL_WAIT_RE.test(trimmed) || isShortInterimNarration(trimmed);
}

/**
 * Substantive human-facing reply that must NEVER be swallowed inside a "Worked for Xm >" fold
 * when a later background command or timer wakeup runs tools in the same runId (Exp 012).
 */
export function isSubstantiveAssistantReply(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0) return false;
  if (EXPLANATION_TIER_TAG_RE.test(trimmed)) return true;
  if (RICH_STRUCTURE_RE.test(trimmed) && trimmed.length >= 120) return true;
  const listItems = trimmed.match(LIST_ITEM_RE)?.length ?? 0;
  if (listItems >= 2 && trimmed.length >= 220) return true;
  if (isMechanicalWaitReply(trimmed)) return false;
  return countWords(trimmed) >= MIN_SUBSTANTIVE_WORDS;
}

export type AssistantTurnFoldClass = "substantive" | "mechanical_wait" | "ordinary";

export function classifyAssistantReplyForFold(
  text: string,
  phase?: AssistantMessagePhase,
): AssistantTurnFoldClass {
  if (phase === "commentary") return "mechanical_wait";
  if (isSubstantiveAssistantReply(text)) return "substantive";
  if (isMechanicalWaitReply(text)) return "mechanical_wait";
  return "ordinary";
}

function isShortInterimNarration(text: string): boolean {
  return (
    text.length < 320 &&
    !text.includes("\n\n") &&
    !RICH_STRUCTURE_RE.test(text) &&
    !text.match(LIST_ITEM_RE) &&
    looksLikeInterimNarration(text)
  );
}

/** A short sign-off with no headings, code, tables, or real list. */
function isThinReply(text: string): boolean {
  return (
    text.length <= 260 &&
    !RICH_STRUCTURE_RE.test(text) &&
    (text.match(LIST_ITEM_RE)?.length ?? 0) < 2
  );
}

const INTERACTIVE_REQUEST_TYPES: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "user_input_request",
  "approval_request",
  "secret_request",
  "link_request",
  "feedback_request",
  "handoff_request",
]);

/** How a non-reply turn item counts between two replies. Anything unlisted is work. */
export function turnItemFoldReplyEntry(
  item:
    | (Pick<OrchestrationV2TurnItem, "type"> & { readonly toolName?: string | null | undefined })
    | undefined,
): TurnFoldReplyEntry {
  if (item?.type === "reasoning") return { kind: "reasoning" };
  if (item !== undefined && INTERACTIVE_REQUEST_TYPES.has(item.type)) {
    return { kind: "interactive-pause" };
  }
  return {
    kind: "work",
    toolName: item?.type === "dynamic_tool" ? (item.toolName ?? undefined) : undefined,
  };
}

function isAsyncAssistantReply(
  entry: TurnFoldReplyEntry,
): entry is AssistantReply & { readonly delivery: "async" } {
  return entry.kind === "assistant" && entry.delivery === "async";
}

/** Index of the turn's terminal assistant reply, excluding mid-turn async notifications. */
export function findTerminalTurnFoldAssistantIndex(
  entries: ReadonlyArray<TurnFoldReplyEntry>,
): number {
  return entries.findLastIndex((entry) => entry.kind === "assistant" && entry.delivery !== "async");
}

/**
 * Replies that immediately answered a mid-turn steer and were followed by another reply,
 * matching zen-mode steer-answer retention across server and clients.
 */
export function selectTurnFoldSteerAnswerIds(
  entries: ReadonlyArray<TurnFoldReplyEntry>,
  options?: {
    readonly includeConfirmingReply?: boolean;
    readonly onUnread?: TurnFoldUnreadHandler | undefined;
  },
): ReadonlySet<string> {
  const ids = new Set<string>();
  let awaitingReply = false;
  let candidate: string | null = null;
  for (const entry of entries) {
    if (entry.kind === "reasoning" || isAsyncAssistantReply(entry)) continue;
    const reply = entry.kind === "assistant" ? entry : null;
    if (candidate !== null && entry.kind === "work" && entry.unread === true) {
      options?.onUnread?.(entry);
    }
    if (candidate !== null && reply !== null) {
      ids.add(candidate);
      if (options?.includeConfirmingReply === true) ids.add(reply.id);
    }
    candidate = null;
    if (entry.kind === "steer") {
      awaitingReply = true;
    } else if (reply !== null && awaitingReply) {
      candidate = reply.id;
      awaitingReply = false;
    }
  }
  return ids;
}

function toolMatches(
  entry: TurnFoldReplyEntry,
  pattern: RegExp,
  onUnread: TurnFoldUnreadHandler | undefined,
): boolean {
  if (entry.kind !== "work") return false;
  if (entry.unread === true) {
    onUnread?.(entry);
    return false;
  }
  return entry.toolName !== undefined && pattern.test(entry.toolName);
}

/** The reply reached by walking back from `index` past reasoning and whatever `skip` accepts. */
function replyBefore(
  entries: ReadonlyArray<TurnFoldReplyEntry>,
  index: number,
  skip: (entry: TurnFoldReplyEntry) => boolean,
): AssistantReply | null {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const entry = entries[cursor]!;
    if (entry.kind === "reasoning" || skip(entry)) continue;
    return entry.kind === "assistant" ? entry : null;
  }
  return null;
}

/** A reply long enough to be an answer rather than narration between tool calls. */
export function isSubstantiveReply(reply: { readonly text: string }): boolean {
  const text = reply.text.trim();
  return text.length >= 120 && !isShortInterimNarration(text);
}

/**
 * Replies a collapsed turn keeps visible besides its last one: mid-turn async
 * notifications, the reply before an answered question, the reply a steer
 * responded to, the answer a subagent wake followed, and the answer a short
 * sign-off followed.
 */
export function selectRetainedTurnFoldAssistantIds(
  entries: ReadonlyArray<TurnFoldReplyEntry>,
  onUnread?: TurnFoldUnreadHandler,
): ReadonlySet<string> {
  const retained = new Set<string>();
  for (const [index, entry] of entries.entries()) {
    if (isAsyncAssistantReply(entry)) {
      retained.add(entry.id);
      continue;
    }
    if (
      entry.kind === "assistant" &&
      entry.phase !== "commentary" &&
      isSubstantiveAssistantReply(entry.text)
    ) {
      retained.add(entry.id);
    }
    if (entry.kind === "question-answer") {
      const reply = replyBefore(
        entries,
        index,
        (skipped) =>
          isAsyncAssistantReply(skipped) || toolMatches(skipped, QUESTION_TOOL_RE, onUnread),
      );
      if (reply !== null && reply.phase !== "commentary") retained.add(reply.id);
    }
    if (entry.kind === "steer") {
      let crossedPause = false;
      const reply = replyBefore(entries, index, (skipped) => {
        if (isAsyncAssistantReply(skipped)) return true;
        const pause =
          skipped.kind === "interactive-pause" ||
          skipped.kind === "question-answer" ||
          toolMatches(skipped, INTERACTIVE_PAUSE_TOOL_RE, onUnread);
        crossedPause ||= pause;
        return pause;
      });
      if (reply === null || reply.phase === "commentary") continue;
      if (crossedPause || isSubstantiveReply(reply)) retained.add(reply.id);
    }
    if (entry.kind === "wake") {
      const reply = replyBefore(entries, index, isAsyncAssistantReply);
      if (reply !== null && reply.phase !== "commentary" && isSubstantiveReply(reply)) {
        retained.add(reply.id);
      }
    }
  }

  const terminalIndex = findTerminalTurnFoldAssistantIndex(entries);
  const terminal = entries[terminalIndex];
  if (terminal?.kind !== "assistant") return retained;
  const terminalText = terminal.text.trim();
  if (!isThinReply(terminalText)) return retained;
  let housekeepingTools = 0;
  let workItems = 0;
  const reply = replyBefore(entries, terminalIndex, (skipped) => {
    if (skipped.kind === "wake") return true;
    if (skipped.kind === "assistant") {
      return isAsyncAssistantReply(skipped) || skipped.text.trim().length < MIN_ANSWER_LENGTH;
    }
    if (toolMatches(skipped, HOUSEKEEPING_TOOL_RE, onUnread)) {
      housekeepingTools += 1;
      return housekeepingTools <= MAX_HOUSEKEEPING_TOOLS;
    }
    if (skipped.kind !== "work") return false;
    workItems += 1;
    return workItems <= MAX_WORK_AFTER_LONG_ANSWER;
  });
  if (reply === null || reply.phase !== undefined) return retained;
  const text = reply.text.trim();
  if (workItems > 0 && text.length < MIN_LONG_ANSWER_LENGTH) return retained;
  if (text.length >= terminalText.length * 1.5 && !isMechanicalWaitReply(text)) {
    retained.add(reply.id);
  }
  return retained;
}
