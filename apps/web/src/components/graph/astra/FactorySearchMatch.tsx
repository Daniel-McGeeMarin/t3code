// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { latestWorkChat } from "@t3tools/client-runtime/state/factory-board";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FactoryTaskSearchMatch } from "@t3tools/contracts/factory";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactorySearchHint } from "@t3tools/shared/factorySearch";
import { useState } from "react";
import { cn } from "../../../lib/utils";
import { findForMessageMatch, openThreadFindOnQuery } from "../../chat/threadFindStore";
import { HighlightedSearchText } from "../../ThreadSearchMatch";
import type { Flow, SearchResultRow } from "./flow";

// A chat or ledger hit names its source as the field. Every other hint is one of the task's own fields.
const sources: Record<string, { label?: string; tone: string }> = {
  user: { label: "You", tone: "text-info-foreground" },
  assistant: { label: "Agent", tone: "text-success-foreground" },
  ledger: { tone: "text-warning-foreground" },
};

/** Why a Factory row matched when its title does not show it: who said it, or which field holds it. */
export function FactorySearchHintLine({
  hint,
  className,
}: {
  hint: FactorySearchHint;
  className?: string;
}) {
  const source = Object.hasOwn(sources, hint.field) ? sources[hint.field] : undefined;
  return (
    <span
      data-search-hint={hint.field}
      dir="auto"
      className={cn("block truncate text-xs text-muted-foreground/85", className)}
    >
      <span className={source?.tone ?? "text-muted-foreground/75"}>
        {source?.label ?? (hint.label || (source ? "Decision" : hint.field))}:
      </span>{" "}
      <HighlightedSearchText text={hint.text} ranges={hint.ranges} />
    </span>
  );
}

/** The chat a message or ledger hit came from. A field hit belongs to the task itself. */
export function factoryMatchThread(
  match: FactoryTaskSearchMatch | undefined,
  environmentId: EnvironmentId,
): ScopedThreadRef | null {
  return match?.threadId && match.source !== "field"
    ? { environmentId: match.environmentId ?? environmentId, threadId: match.threadId }
    : null;
}

/** Opens find in the hit's chat on the matched words, at the message they came from. */
export function findFactoryMatch(
  ref: ScopedThreadRef,
  match: FactoryTaskSearchMatch,
  query: string,
) {
  openThreadFindOnQuery(
    scopedThreadKey(ref),
    findForMessageMatch(
      {
        snippet: match.snippet,
        ...(match.quality === undefined ? {} : { quality: match.quality }),
        ...(match.messageId ? { messageId: MessageId.make(match.messageId) } : {}),
      },
      query,
    ),
  );
}

/** The work chat of a Factory task. A teammate's chat is theirs, and opens as task details. */
export function resultChat({ entry }: SearchResultRow, environmentId: EnvironmentId) {
  return entry.task.state && !entry.owner ? latestWorkChat(entry.task, environmentId) : null;
}

/**
 * A result's main action. One found by its chat opens that chat at the matched message.
 * Any other opens the task's own chat, or its details when it has none to open.
 */
export function openFactorySearchResult(
  row: SearchResultRow,
  query: string,
  environmentId: EnvironmentId,
  actions: {
    readonly pick: (id: string) => void;
    readonly onOpenChat: (ref: ScopedThreadRef) => void;
  },
) {
  const ref = row.content ? factoryMatchThread(row.serverMatch, environmentId) : null;
  if (!ref || !row.serverMatch) {
    const chat = resultChat(row, environmentId);
    return chat ? actions.onOpenChat(chat) : actions.pick(row.entry.task.id);
  }
  actions.onOpenChat(ref);
  findFactoryMatch(ref, row.serverMatch, query);
}

/**
 * The result the search box acts on. It starts on the best match, the arrow keys walk the
 * ranked list around its ends, and a new query starts over at the top.
 */
export function useSearchCursor(results: Flow["searchResults"], query: string) {
  const [cursor, setCursor] = useState<{ query: string; id: string } | null>(null);
  const rows = results ? [...results.direct, ...results.content] : [];
  const index = Math.max(
    0,
    cursor?.query === query ? rows.findIndex((row) => row.entry.task.id === cursor.id) : 0,
  );
  return {
    active: rows[index],
    move: (step: 1 | -1) => {
      const next = rows[(index + step + rows.length) % rows.length];
      if (next) setCursor({ query, id: next.entry.task.id });
    },
  };
}
