import { latestWorkChat, type WorkChatTask } from "@t3tools/client-runtime/state/factory-board";
import type { FocusLineupHistoryRow } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryGraphNode, FactoryTaskSearchMatch } from "@t3tools/contracts/factory";
import {
  rankLineupHistory,
  splitFactoryTaskSearchResults,
  type FactorySearchHint,
} from "@t3tools/shared/factorySearch";
import { foldSearchQuery, type SearchRange } from "@t3tools/shared/paletteSearch";

// Fork-specific Factory labels stay in English, so they skip the message catalog.
export const factoryHistoryLabels = {
  lineupHistory: "Lineup history",
  lineupHistoryEmpty:
    "Tasks that leave your lineup appear here so you can reopen or re-add them anytime.",
  searchLineupHistory: "Search lineup history",
  readd: "Re-add to lineup",
  restore: "Restore",
  restoring: "Restoring…",
  factoryLogs: "Factory logs",
  searchFactoryLogs: "Search factory logs",
  filterFactoryLogs: "Filter factory logs",
  telemetryGlances: "Telemetry / Glances",
  noTasksMatch: "No Factory tasks match.",
  openInFactory: "Open in Factory",
  showMore: "Show more",
  retry: "Retry",
  bestMatches: "Best matches",
  matchedInChat: "Matched in chat",
  openMatchedChat: "Open matched chat",
  searching: "Searching chats and decisions…",
  you: "You",
  agent: "Agent",
  decision: "Decision",
};

/** A short history reads at a glance; only a longer one earns a search box. */
export const HISTORY_FILTER_THRESHOLD = 6;

/** The name a row shows. Search ranges for a title count into this string. */
export function factoryHistoryTitle(row: {
  readonly title: string;
  readonly landmark?: string | null;
}) {
  return row.landmark?.trim() || row.title;
}

/** Why a search found a row: a field of the task, or a chat message or ledger entry linked to it. */
export interface FactorySearchExcerpt extends FactorySearchHint {
  readonly source: FactoryTaskSearchMatch["source"];
}

export function factorySearchExcerpt(
  hint: FactorySearchHint | undefined,
  serverMatch?: FactoryTaskSearchMatch,
): FactorySearchExcerpt | undefined {
  if (!hint) return undefined;
  // Only a hint built from the server's own snippet speaks for a message or a ledger entry.
  const fromServer =
    serverMatch &&
    hint.text === serverMatch.snippet &&
    hint.field === (serverMatch.field ?? serverMatch.source);
  if (!fromServer || serverMatch.source === "field") return { ...hint, source: "field" };
  const label =
    serverMatch.source === "user"
      ? factoryHistoryLabels.you
      : serverMatch.source === "assistant"
        ? factoryHistoryLabels.agent
        : serverMatch.label || factoryHistoryLabels.decision;
  return { ...hint, source: serverMatch.source, label };
}

/** A row's matched title ranges, and the excerpt that explains a match the title does not show. */
export interface FactorySearchRowMatch {
  readonly ranges: ReadonlyArray<SearchRange>;
  readonly hint: FactorySearchExcerpt | undefined;
}
const unmatched: FactorySearchRowMatch = { ranges: [], hint: undefined };

/** The history ranked for a query: several words in any order, typos, and every field of a row. */
export function searchLineupHistory(
  rows: readonly FocusLineupHistoryRow[],
  query: string,
  now: number,
): ReadonlyArray<FactorySearchRowMatch & { readonly row: FocusLineupHistoryRow }> {
  return rankLineupHistory(rows, rows.length > HISTORY_FILTER_THRESHOLD ? query : "", now).map(
    ({ item, ranges, hint }) => ({ row: item, ranges, hint: factorySearchExcerpt(hint) }),
  );
}

export function filterLineupHistory(
  rows: readonly FocusLineupHistoryRow[],
  query: string,
  now: number = Date.now(),
) {
  return rows.length > HISTORY_FILTER_THRESHOLD && foldSearchQuery(query)
    ? searchLineupHistory(rows, query, now).map(({ row }) => row)
    : rows;
}

/** How a Factory log row matched: the server's chat or ledger hit, or a field found on the row. */
export function factoryLogSearchHint(
  node: FactoryGraphNode,
  query: string,
  serverMatch: FactoryTaskSearchMatch | undefined,
  now: number,
): FactorySearchRowMatch {
  if (!foldSearchQuery(query)) return unmatched;
  const { directMatches, contentMatches } = splitFactoryTaskSearchResults(
    [node],
    query,
    serverMatch && { [node.id]: serverMatch },
    now,
  );
  const match = directMatches[0] ?? contentMatches[0];
  return match
    ? { ranges: match.ranges, hint: factorySearchExcerpt(match.hint, serverMatch) }
    : unmatched;
}

/** Where a row's tap goes: the task's chat when it has one, its Factory page otherwise. */
export type FactoryHistoryDestination =
  | { readonly kind: "thread"; readonly environmentId: EnvironmentId; readonly threadId: ThreadId }
  | { readonly kind: "task"; readonly environmentId: EnvironmentId; readonly nodeId: string };

export function lineupHistoryDestination(
  row: Pick<
    FocusLineupHistoryRow,
    "nodeId" | "threadId" | "environmentId" | "factoryEnvironmentId"
  >,
  fallbackEnvironmentId: EnvironmentId | null,
): FactoryHistoryDestination {
  // The Factory that owns the task is the board's server; a started chat may live on another machine.
  const threadEnvironmentId = row.environmentId ?? fallbackEnvironmentId;
  return row.threadId && threadEnvironmentId
    ? { kind: "thread", environmentId: threadEnvironmentId, threadId: row.threadId }
    : { kind: "task", environmentId: row.factoryEnvironmentId, nodeId: row.nodeId };
}

export function factoryLogDestination(
  node: WorkChatTask &
    Pick<FactoryGraphNode, "id"> &
    Partial<Pick<FactoryGraphNode, "factoryTask">>,
  factoryEnvironmentId: EnvironmentId,
  /** A search hit in a linked chat opens that chat, which can be an earlier turn's. */
  serverMatch?: Pick<FactoryTaskSearchMatch, "threadId" | "environmentId">,
): FactoryHistoryDestination {
  if (serverMatch?.threadId)
    return {
      kind: "thread",
      environmentId: serverMatch.environmentId ?? factoryEnvironmentId,
      threadId: serverMatch.threadId,
    };
  const chat = latestWorkChat(
    {
      ...node,
      turns: node.factoryTask?.turns ?? node.turns,
      activeAgent: node.factoryTask?.activeAgent ?? node.activeAgent,
    },
    factoryEnvironmentId,
  );
  return chat
    ? { kind: "thread", ...chat }
    : { kind: "task", environmentId: factoryEnvironmentId, nodeId: node.id };
}
