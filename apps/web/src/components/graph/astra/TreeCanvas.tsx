// oxlint-disable t3code/no-untranslated-copy -- The Astra skin intentionally ships English copy outside the shared translation catalogs.
import {
  directionalTaskChain,
  type GraphFilter,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CircleCheckIcon,
  CirclePauseIcon,
  CornerLeftUpIcon,
  FocusIcon,
  LockKeyholeIcon,
  MinusIcon,
  PlusIcon,
  ScanIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { observeResize } from "../../../lib/observeResize";
import { TaskCard, type Board } from "./TaskCard";
import { partitionGraph, placeTree } from "./tree";
import s from "./astra.module.css";

function Band({
  band,
  title,
  count,
  style,
}: {
  band: string;
  title: string;
  count: number;
  style?: CSSProperties;
}) {
  const Icon =
    band === "frontier"
      ? FocusIcon
      : band === "blocked"
        ? LockKeyholeIcon
        : band === "completed"
          ? CircleCheckIcon
          : CirclePauseIcon;
  return (
    <h2 className={s.band} data-task-band={band} style={style}>
      <Icon aria-hidden /> {title}
      <span>{count}</span>
    </h2>
  );
}

export function TreeCanvas({
  view,
  filter,
  reset,
}: {
  view: Board;
  filter: GraphFilter;
  reset: () => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [hover, setHover] = useState<string | null>(null);
  const { nesting, selected } = view;
  const graph = partitionGraph(view, filter, nesting);
  const tree = placeTree(graph, nesting, (width * 100) / zoom - 40);
  const target =
    selected && view.index.tasks.has(selected) ? (nesting.host.get(selected) ?? selected) : null;
  const current = hover ?? target;
  const chain = directionalTaskChain(nesting.graph, current);
  const traced = chain.upstreamNodes.size > 0 || chain.downstreamNodes.size > 0;
  const card = (node: Task, style?: CSSProperties) => (
    <TaskCard
      key={node.id}
      node={node}
      view={view}
      onHover={setHover}
      style={style}
      spotlight={
        current === node.id
          ? "focus"
          : chain.upstreamNodes.has(node.id)
            ? "upstream"
            : chain.downstreamNodes.has(node.id)
              ? "downstream"
              : traced
                ? "dim"
                : undefined
      }
    />
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep wire coordinates aligned with the space left by the sidebar and inspector.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    return observeResize(el, measure);
  }, []);
  const lastFilter = useRef(filter);
  const jump = (selector: string) => {
    viewport.current
      ?.querySelector(selector)
      ?.scrollIntoView({ block: "start", inline: "nearest" });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only reposition for search, zoom or an explicit selection, never on a graph refresh.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const filtered = lastFilter.current !== filter;
    lastFilter.current = filter;
    if (selected && target && width) {
      const id = CSS.escape(selected);
      el.querySelector(`[data-subtask="${id}"],[data-task-node="${id}"]`)?.scrollIntoView({
        block: "nearest",
        inline: tree.width * zoom > width * 100 ? "center" : "nearest",
      });
    } else if (filtered) el.scrollTo(0, 0);
  }, [filter, selected, target, zoom, width, tree.width]);
  const empty = !tree.positions.size && !graph.groups.length;
  const filtered = filter.query?.trim() || filter.cluster;
  return (
    <div className={s.canvas}>
      <div
        className={s.viewport}
        ref={viewport}
        data-task-viewport=""
        role="region"
        aria-label="Task dependencies"
        tabIndex={0}
        onPointerDown={(event) => {
          if (
            event.button !== 0 ||
            event.pointerType !== "mouse" ||
            (event.target as Element).closest("button, article")
          )
            return;
          const el = event.currentTarget;
          el.setPointerCapture(event.pointerId);
          el.dataset.dragging = "";
        }}
        onPointerMove={(event) => {
          const el = event.currentTarget;
          if (el.hasPointerCapture(event.pointerId))
            el.scrollBy(-event.movementX, -event.movementY);
        }}
        onLostPointerCapture={(event) => {
          delete event.currentTarget.dataset.dragging;
        }}
      >
        {empty ? (
          <div className={s.empty}>
            <ScanIcon aria-hidden />
            <h2>{filtered ? "No matching tasks" : "No tasks in this view"}</h2>
            {filtered ? (
              <button type="button" className={s.button} onClick={reset}>
                Clear filters
              </button>
            ) : null}
          </div>
        ) : null}
        <div className={s.sheet} style={{ zoom: zoom / 100 }}>
          {tree.positions.size ? (
            <div className={s.tree} style={{ width: tree.width, height: tree.height }}>
              {tree.headers.map(({ x, title, band, tasks }) => (
                <Band
                  key={title}
                  style={{ position: "absolute", left: x, width: tree.cardWidth }}
                  title={title}
                  band={band}
                  count={tasks.length}
                />
              ))}
              <svg width={tree.width} height={tree.height} aria-hidden className={s.wires}>
                {tree.paths.map(({ key, from, to, path, x, y, end, bottom }) => (
                  <g
                    key={key}
                    data-task-edge={from + "-" + to}
                    data-direction={
                      chain.upstreamEdges.has(key)
                        ? "upstream"
                        : chain.downstreamEdges.has(key)
                          ? "downstream"
                          : traced
                            ? "dim"
                            : undefined
                    }
                  >
                    <path d={path} fill="none" stroke="currentColor" />
                    <circle cx={x} cy={y} r={3} fill="currentColor" />
                    <path d={`M${end + 1} ${bottom} l-8 -4 v8 Z`} fill="currentColor" />
                  </g>
                ))}
              </svg>
              {[...tree.positions.values()].map(({ node, x, y }) =>
                card(node, { position: "absolute", top: y, left: x, width: tree.cardWidth }),
              )}
            </div>
          ) : null}
          {graph.groups.map(({ band, tasks, title }) => (
            <section className={s.group} key={band}>
              <Band band={band} title={title} count={tasks.length} />
              <div className={s.grid}>{tasks.map((node) => card(node))}</div>
            </section>
          ))}
        </div>
      </div>
      {!empty ? (
        <div className={s.mapBar}>
          <button
            type="button"
            className={s.icon}
            aria-label="Back to top"
            onClick={() => viewport.current?.scrollTo(0, 0)}
          >
            <CornerLeftUpIcon aria-hidden />
          </button>
          {graph.groups
            .filter(({ band }) => band === "completed" || band === "parked")
            .map(({ band, title, tasks }) => (
              <button
                type="button"
                className={s.button}
                key={band}
                onClick={() => jump(`[data-task-band="${band}"]`)}
              >
                {title} {tasks.length}
              </button>
            ))}
          {traced ? (
            <span className={s.key}>
              <span>
                <ArrowLeftIcon aria-hidden />
                Blockers
              </span>
              <span>
                Unlocks
                <ArrowRightIcon aria-hidden />
              </span>
            </span>
          ) : null}
          <div className={s.zoom}>
            <button
              type="button"
              className={s.icon}
              disabled={zoom <= 55}
              aria-label="Zoom out"
              onClick={() => setZoom(zoom - 15)}
            >
              <MinusIcon aria-hidden />
            </button>
            <button
              type="button"
              className={s.button}
              aria-label="Reset zoom"
              onClick={() => setZoom(100)}
            >
              {zoom}%
            </button>
            <button
              type="button"
              className={s.icon}
              disabled={zoom >= 145}
              aria-label="Zoom in"
              onClick={() => setZoom(zoom + 15)}
            >
              <PlusIcon aria-hidden />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
