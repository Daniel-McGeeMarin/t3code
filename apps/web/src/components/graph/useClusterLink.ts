import type { GraphFilter } from "@t3tools/client-runtime/state/task-graph";
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";

const sameCluster = (a: string | null, b: string | null) => a?.toLowerCase() === b?.toLowerCase();

/**
 * Keeps the Factory cluster filter and the `cluster` search parameter in step. A link that names
 * a cluster, such as the sidebar's Pipeline bar, opens the graph on it, and choosing another
 * cluster rewrites the link in place so a reload or a second click on that link lands the same.
 * Only the skin on screen passes `active`: each skin holds its own filter.
 */
export function useClusterLink<F extends GraphFilter>(
  filter: F,
  setFilter: (next: F) => void,
  active = true,
) {
  const linked = useSearch({ from: "/_chat/graph", select: (search) => search.cluster ?? null });
  const navigate = useNavigate();
  const current = filter.domainScope === "factory" ? filter.cluster?.trim() || null : null;
  const [adopted, setAdopted] = useState<string | null>(null);
  if (active && linked !== adopted) {
    setAdopted(linked);
    if (linked && !sameCluster(linked, current))
      setFilter({ ...filter, domainScope: "factory", cluster: linked });
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the address bar is outside React, and the filter is what the person last chose
  useEffect(() => {
    if (!active || sameCluster(current, linked)) return;
    void navigate({
      to: "/graph",
      search: (previous) => ({ ...previous, cluster: current ?? undefined }),
      replace: true,
      state: (previous) => previous,
    });
  }, [active, current, linked, navigate]);
}
