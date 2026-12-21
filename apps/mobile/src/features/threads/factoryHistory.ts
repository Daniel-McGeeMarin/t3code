import type { FocusLineupHistoryRow } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId, FactoryGraphNode, ThreadId } from "@t3tools/contracts";

// Fork-specific Factory labels stay in English, so they skip the message catalog.
export const factoryHistoryLabels = {
  lineupHistory: "Lineup history",
  lineupHistoryEmpty:
    "Tasks that leave your lineup appear here so you can reopen or re-add them anytime.",
  searchLineupHistory: "Search lineup history",
  readd: "Re-add to lineup",
  factoryLogs: "Factory logs",
  searchFactoryLogs: "Search factory logs",
  filterFactoryLogs: "Filter factory logs",
  noTasksMatch: "No Factory tasks match.",
  openInFactory: "Open in Factory",
  showMore: "Show more",
  retry: "Retry",
};

/** A short history reads at a glance; only a longer one earns a search box. */
export const HISTORY_FILTER_THRESHOLD = 6;

export function filterLineupHistory(rows: readonly FocusLineupHistoryRow[], query: string) {
  const needle = rows.length > HISTORY_FILTER_THRESHOLD ? query.trim().toLowerCase() : "";
  return needle
    ? rows.filter((row) => `${row.landmark ?? ""}\n${row.title}`.toLowerCase().includes(needle))
    : rows;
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
  node: Pick<FactoryGraphNode, "id" | "threadId" | "environmentId">,
  factoryEnvironmentId: EnvironmentId,
): FactoryHistoryDestination {
  return node.threadId
    ? {
        kind: "thread",
        environmentId: node.environmentId ?? factoryEnvironmentId,
        threadId: node.threadId,
      }
    : { kind: "task", environmentId: factoryEnvironmentId, nodeId: node.id };
}

/** A search can match the chat's name alone; naming it keeps the hit from looking unrelated. */
export function factoryLogChatNote(
  node: Pick<FactoryGraphNode, "title" | "threadTitle">,
  query: string,
) {
  const needle = query.trim().toLowerCase();
  return needle &&
    node.threadTitle &&
    node.threadTitle !== node.title &&
    node.threadTitle.toLowerCase().includes(needle)
    ? node.threadTitle
    : undefined;
}
