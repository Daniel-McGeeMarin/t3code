import type { FactoryGraphNode, FactorySearchTasksInput } from "@t3tools/contracts";
import { useMemo, useState } from "react";

import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";

/**
 * Pages through a Factory task search, keeping the pages already read. A `null` start asks the
 * server for nothing, so a collapsed shelf costs no request.
 */
export function useTaskPages(input: FactorySearchTasksInput, start: string | null = "") {
  const key = JSON.stringify([input, start]);
  const initial = { key, cursor: start, previous: [] as readonly FactoryGraphNode[] };
  const [state, set] = useState(initial);
  if (state.key !== key) set(initial);
  const { cursor, previous } = state.key === key ? state : initial;
  const result = useEnvironmentQuery(
    cursor === null
      ? null
      : focusEnvironment.searchTasks({
          environmentId: input.environmentId,
          input: { ...input, ...(cursor ? { cursor } : {}) },
        }),
  );
  const page = result.data?.items;
  // Loaded rows keep their identity while the next page loads.
  const items = useMemo(() => {
    if (!page) return previous;
    const rows = new Map(previous.map((node) => [node.id, node]));
    for (const node of page) rows.set(node.id, node);
    return [...rows.values()];
  }, [previous, page]);
  const next = result.data?.nextCursor;
  return {
    items,
    total: result.data?.total,
    error: result.error,
    loading: result.isPending,
    more: next && next !== cursor ? () => set({ key, cursor: next, previous: items }) : null,
    retry: result.refresh,
  };
}
