// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { clusterTone, type GraphFilter } from "@t3tools/client-runtime/state/task-graph";
import { ClusterDot } from "../GraphCanvas";
import css from "./fable.module.css";
import type { ClusterPill } from "./model";

/**
 * Every Factory cluster as one pill, always in view under the toolbar: its color, its name,
 * how much is open in it and how much of that is P0. One click shows that cluster alone,
 * and a second click, or "All clusters", brings the rest back.
 */
export function ClusterStrip({
  clusters,
  total,
  filter,
  onFilter,
}: {
  clusters: readonly ClusterPill[];
  /** Open Factory tasks under the other filters, with or without a cluster. */
  total: number;
  filter: GraphFilter;
  onFilter: (filter: GraphFilter) => void;
}) {
  const active = filter.cluster?.trim().toLowerCase() || null;
  return (
    <div
      className={css.clusters}
      role="toolbar"
      aria-label="Filter by cluster"
      data-fable-clusters=""
    >
      <button
        type="button"
        className={css.pill}
        data-graph-cluster=""
        aria-pressed={!active}
        onClick={() => onFilter({ ...filter, cluster: null })}
      >
        All clusters
        <span>{total}</span>
      </button>
      {clusters.map(({ name, count, urgent }) => {
        const on = name.toLowerCase() === active;
        return (
          <button
            key={name.toLowerCase()}
            type="button"
            className={css.pill}
            data-graph-cluster={name}
            data-tone={clusterTone(name) ?? undefined}
            aria-pressed={on}
            aria-label={`${name}: ${count} open${urgent ? `, ${urgent} P0` : ""}`}
            onClick={() => onFilter({ ...filter, cluster: on ? null : name })}
          >
            <ClusterDot name={name} className="size-2" />
            <bdi>{name}</bdi>
            <span>{count}</span>
            {urgent ? <b>{`${urgent} P0`}</b> : null}
          </button>
        );
      })}
    </div>
  );
}
