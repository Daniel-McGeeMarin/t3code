// oxlint-disable t3code/no-untranslated-copy -- Original+ graph skin uses English copy.
import { taskRosterKey, type FocusRoster } from "@t3tools/client-runtime/state/focus";
import {
  bandHint,
  bandLabel,
  defaultGraphZoom,
  directionalTaskChain,
  taskBand,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import {
  taskDomain,
  type FactoryGraphResponse,
  type ScopedThreadRef,
  type TaskDomain,
} from "@t3tools/contracts";
import { useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  CircleDotIcon,
  Clock3Icon,
  LayersIcon,
  MinusIcon,
  PlusIcon,
} from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { observeResize } from "../../../lib/observeResize";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { ClusterDot } from "../GraphCanvas";
import type { GraphCommands } from "../GraphControls";
import { originalPlusLayout, type PlusConnector, type PlusLayout } from "./layout";
import { PlusCard } from "./PlusCard";

const toneGroup: Record<PlusConnector["tone"], string> = {
  // Green for what is already proved, then the weight of the link.
  past: "text-success-foreground opacity-40",
  blocks: "text-foreground opacity-45",
  soft: "text-foreground opacity-25",
};
const tones = ["past", "soft", "blocks"] as const;

function Connector({ connector, weight }: { connector: PlusConnector; weight: number }) {
  const { path, start, end, edge } = connector;
  const blocks = edge.kind === "blocks";
  return (
    <g data-task-edge={edge.from + "-" + edge.to}>
      <path
        d={path}
        stroke="currentColor"
        strokeWidth={weight}
        strokeDasharray={blocks ? undefined : "4 4"}
        fill="none"
      />
      <circle cx={start.x} cy={start.y} r={weight > 2 ? 3 : 2} fill="currentColor" />
      {end ? (
        // A solid head lands on the card that waits. Looser links keep an open one.
        <path
          transform={`translate(${end.x} ${end.y})`}
          d={blocks ? "M -4.5 -8.5 L 0 -0.5 L 4.5 -8.5 Z" : "M -3.5 -5 L 0 -1 L 3.5 -5"}
          strokeWidth={blocks ? 1 : weight}
          fill={blocks ? "currentColor" : "none"}
          strokeLinecap="round"
          strokeLinejoin="round"
          stroke="currentColor"
        />
      ) : null}
    </g>
  );
}

/**
 * Every connector, drawn once per layout and never again. Each tone is one group with one
 * opacity, so links that share a trunk read as a single line.
 */
const Connectors = memo(function Connectors({ layout }: { layout: PlusLayout }) {
  return (
    <svg
      aria-hidden
      data-task-edges=""
      className="pointer-events-none absolute inset-0 size-full overflow-visible"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
    >
      {tones.map((tone) => (
        <g key={tone} className={toneGroup[tone]}>
          {layout.connectors.map((connector) =>
            connector.tone === tone ? (
              <Connector
                key={connector.key}
                connector={connector}
                weight={tone === "soft" ? 1.25 : 1.5}
              />
            ) : null,
          )}
        </g>
      ))}
    </svg>
  );
});

/** The card under the pointer, kept outside React state so a hover re-renders only the trace. */
interface HoverBus {
  readonly get: () => string | null;
  readonly set: (id: string | null) => void;
  readonly subscribe: (listener: () => void) => () => void;
}
function createHoverBus(): HoverBus {
  let current: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set: (id) => {
      if (id === current) return;
      current = id;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The traced chain: warm for what holds the card back, green for what it opens up. The lines
 * and the frames around the cards on the path are all drawn here, in one layer of its own above
 * the board. A hover re-renders this component alone and repaints this layer alone. No card,
 * connector or band is touched.
 */
function Trace({
  layout,
  nesting,
  bus,
  selected,
}: {
  layout: PlusLayout;
  nesting: TaskNesting;
  bus: HoverBus;
  /** The card that holds the selection. Its chain stays traced while nothing is hovered. */
  selected: string | null;
}) {
  const hover = useSyncExternalStore(bus.subscribe, bus.get);
  const target = hover && layout.cards.has(hover) ? hover : selected;
  const chain = directionalTaskChain(nesting.graph, target);
  const traced = chain.upstreamEdges.size + chain.downstreamEdges.size > 0;
  const lit = (keys: ReadonlySet<string>) =>
    layout.connectors.filter((connector) => keys.has(connector.key));
  const frames = (ids: Iterable<string>) =>
    [...ids].map((id) => {
      const card = layout.cards.get(id);
      return card ? (
        <rect
          key={id}
          data-task-traced={id}
          x={card.x + 1}
          y={card.y + 1}
          width={card.width - 2}
          height={card.height - 2}
          rx={card.node.kind === "goal" ? 23 : 11}
          fill="none"
          stroke="currentColor"
          strokeWidth={2}
        />
      ) : null;
    });
  return (
    <svg
      aria-hidden
      data-task-trace=""
      className="pointer-events-none absolute inset-0 size-full overflow-visible will-change-transform"
      viewBox={`0 0 ${layout.width} ${layout.height}`}
    >
      {traced && target ? (
        <>
          <g data-direction="upstream" className="text-chain-upstream">
            {lit(chain.upstreamEdges).map((connector) => (
              <Connector key={connector.key} connector={connector} weight={2.25} />
            ))}
            {frames(chain.upstreamNodes)}
          </g>
          <g data-direction="downstream" className="text-chain-downstream">
            {lit(chain.downstreamEdges).map((connector) => (
              <Connector key={connector.key} connector={connector} weight={2.25} />
            ))}
            {frames(chain.downstreamNodes)}
          </g>
          <g data-direction="focus" className="text-info-foreground">
            {frames([target])}
          </g>
        </>
      ) : null}
    </svg>
  );
}

/** Bands, lanes and cluster captions: everything on the board that never reacts to the pointer. */
const Backdrop = memo(function Backdrop({ layout }: { layout: PlusLayout }) {
  const m = useMessages();
  return (
    <>
      {layout.lanes.map((lane) => (
        <div
          key={lane.id}
          aria-hidden
          data-task-lane=""
          style={{ left: lane.x, top: lane.y, width: lane.width, height: lane.height }}
          className="absolute rounded-2xl border border-border/45 bg-foreground/[0.025]"
        />
      ))}
      {layout.bands.map(({ band, y, count }) => {
        const hint =
          band === "frontier" && layout.blocked
            ? `${layout.blocked} locked downstream`
            : bandHint(band, m);
        return (
          <div
            key={band}
            data-task-band={band}
            style={{ top: y }}
            className="absolute inset-x-5 flex h-12 items-center gap-2.5 sm:inset-x-8"
          >
            {band === "completed" ? (
              <CheckCircle2Icon aria-hidden className="size-4 text-success-foreground" />
            ) : band === "frontier" ? (
              <CircleDotIcon aria-hidden className="size-4 text-info-foreground" />
            ) : (
              <Clock3Icon aria-hidden className="size-4 text-muted-foreground" />
            )}
            <h2
              className={cn(
                "shrink-0 text-sm font-medium tracking-tight",
                band === "completed" && "text-success-foreground",
                band === "parked" && "text-muted-foreground",
              )}
            >
              {bandLabel(band, m)}
            </h2>
            <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
            {hint ? (
              <span className="hidden truncate text-xs text-muted-foreground/80 @xl/graph:inline">
                {hint}
              </span>
            ) : null}
            <span
              className={cn(
                "ml-1 h-px min-w-4 flex-1 bg-border/70",
                band === "completed" && "bg-success/20",
                band === "frontier" && "bg-info-foreground/25",
              )}
            />
          </div>
        );
      })}
      {layout.labels.map((label) => (
        <div
          key={label.key}
          data-task-group={label.name}
          style={{ left: label.x, top: label.y, width: label.width }}
          className="absolute flex h-5 items-center gap-1.5 px-0.5 text-2xs font-medium text-muted-foreground"
        >
          {label.tone ? <ClusterDot name={label.name} /> : null}
          <bdi className={cn("min-w-0 truncate", label.count === null && "font-normal")}>
            {label.name}
          </bdi>
          {label.count === null ? null : (
            <span className="font-normal tabular-nums opacity-70">{label.count}</span>
          )}
          <span aria-hidden className="ml-1 h-px min-w-2 flex-1 bg-border/60" />
        </div>
      ))}
    </>
  );
});

const reducedMotion = (el: HTMLElement) =>
  el.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function PlusBoard({
  data,
  index,
  nesting,
  filter,
  selected,
  commands,
  roster,
  picking,
  counts,
  onPick,
  onOpen,
  onToggleLineup,
  onReset,
  onShowDomain,
}: {
  data: FactoryGraphResponse;
  index: GraphIndex;
  /** Which subtasks are drawn inside which card under the current filter. */
  nesting: TaskNesting;
  filter: GraphFilter;
  selected: string | null;
  commands: GraphCommands;
  roster: FocusRoster;
  /** An empty lineup slot is waiting for the user to choose a card. */
  picking: boolean;
  counts: Record<TaskDomain, number>;
  onPick: (id: string) => void;
  onOpen: (ref: ScopedThreadRef, draft?: string) => void;
  /** Null for a read-only viewer. */
  onToggleLineup: ((id: string) => void) | null;
  onReset: () => void;
  onShowDomain: (domain: TaskDomain) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(defaultGraphZoom);
  // The hovered card lives outside React state: only the trace layer listens for it.
  const [bus] = useState(createHoverBus);
  const [away, setAway] = useState<"up" | "down" | null>(null);
  // Lanes, card positions and every connector path depend on the tasks, the filter and the
  // width of the board. Hovering or selecting a card never runs this again.
  // oxlint-disable-next-line t3code/no-manual-memo -- the layout must hold still under the pointer even if the compiler ever bails out of this component
  const layout = useMemo(
    () => originalPlusLayout(data, index, filter, nesting, size.width, zoom),
    [data, index, filter, nesting, size.width, zoom],
  );
  // oxlint-disable-next-line t3code/no-manual-memo -- one stable list of cards per layout
  const rects = useMemo(() => [...layout.cards.values()], [layout]);
  const now = layout.now * layout.scale;
  const query = filter.query?.trim() ?? "";
  const scope = filter.domainScope;
  const other: TaskDomain = scope === "factory" ? "personal" : "factory";
  const filtered =
    !!query ||
    filter.coreOnly ||
    !filter.includeParked ||
    (scope === "factory" && !!filter.cluster);
  // A selected subtask traces and scrolls to the card that holds it.
  const selectedCard = selected ? (nesting.host.get(selected) ?? selected) : null;
  const pinnedCard = selectedCard && layout.cards.has(selectedCard) ? selectedCard : null;
  // The legend belongs to the selected card, so a passing pointer never mounts or moves it.
  // oxlint-disable-next-line t3code/no-manual-memo -- walk the selected chain once per selection, never per hover
  const pinned = useMemo(
    () => directionalTaskChain(nesting.graph, pinnedCard),
    [nesting, pinnedCard],
  );
  const lineupOpen = roster.filled < roster.size;
  const lineupFull = `Lineup full (${roster.filled}/${roster.size})`;
  const lineupOf = (task: Task) => {
    const band = taskBand(task);
    if (
      taskDomain(task) !== "factory" ||
      band === "completed" ||
      task.kind === "errand" ||
      task.kind === "incident" ||
      task.owner !== data.primaryOwner
    )
      return null;
    const key = taskRosterKey(task.id);
    return roster.keys.has(key)
      ? "in"
      : roster.offKeys.has(key) || band === "parked"
        ? "off"
        : null;
  };
  const selectedRect = selectedCard ? layout.cards.get(selectedCard) : undefined;
  const selectedY = selectedRect ? (selectedRect.y + selectedRect.height / 2) * layout.scale : null;
  const nowTop = Math.max(0, now - Math.min(size.height * 0.26, 240));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the scroll viewport, including the space given back by closing the inspector.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    return observeResize(el, update);
  }, []);
  const zoomAnchor = useRef<{ id: string; offset: number } | null>(null);
  const changeZoom = (next: number) => {
    const el = viewport.current;
    if (!el || zoom === next) return;
    if (!selected) {
      const center = el.scrollTop + el.clientHeight / 2;
      let nearest = Infinity;
      for (const card of layout.cards.values()) {
        const offset = (card.y + card.height / 2) * layout.scale - center;
        if (Math.abs(offset) >= nearest) continue;
        nearest = Math.abs(offset);
        zoomAnchor.current = { id: card.node.id, offset };
      }
    }
    setZoom(next);
  };
  const positioned = useRef<{
    selected: string | null;
    query: string;
    width: number;
    top: number;
    zoom: number;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Position only on entry, selection and reflow. A periodic refresh must never pull someone out of history.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el || !size.width || !size.height || !layout.cards.size) return;
    const previous = positioned.current;
    const top =
      selectedY === null ? (query ? 0 : nowTop) : Math.max(0, selectedY - size.height / 2);
    positioned.current = { selected, query, width: size.width, top, zoom };
    if (query !== (previous?.query ?? "")) {
      el.scrollTo({ top, behavior: "instant" });
      return;
    }
    const anchor = zoomAnchor.current;
    zoomAnchor.current = null;
    const card = anchor && layout.cards.get(anchor.id);
    if (card && anchor) {
      el.scrollTop = (card.y + card.height / 2) * layout.scale - size.height / 2 - anchor.offset;
      return;
    }
    if (
      previous &&
      previous.selected === selected &&
      previous.width === size.width &&
      previous.zoom === zoom &&
      previous.top === top
    )
      return;
    if (
      previous &&
      !selected &&
      (previous.selected !== null || Math.abs(el.scrollTop - previous.top) > 2)
    )
      return;
    el.scrollTo({ top, behavior: previous && !reducedMotion(el) ? "smooth" : "instant" });
  }, [size.width, size.height, selected, query, selectedY, layout, nowTop, zoom]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A reflow can move Now offscreen even when the viewport's scroll offset stays the same.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const update = () => {
      const top = el.scrollTop;
      setAway(now + 50 * layout.scale < top ? "up" : now > top + size.height - 56 ? "down" : null);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    return () => el.removeEventListener("scroll", update);
  }, [now, layout.scale, size.height]);
  const hasNow = layout.bands.some((b) => b.band === "frontier");
  return (
    <div className="relative isolate min-h-0 flex-1">
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full text-foreground/10"
      >
        <defs>
          <pattern id="task-grid-plus" width="20" height="20" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r=".7" fill="currentColor" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#task-grid-plus)" />
      </svg>
      <div
        ref={viewport}
        data-task-viewport=""
        aria-label="Task dependencies"
        className="absolute inset-0 overflow-auto overscroll-contain [scrollbar-gutter:stable_both-edges]"
      >
        {size.width && layout.cards.size ? (
          <div
            className="relative mx-auto"
            style={{ width: layout.width, height: layout.height, zoom: layout.scale }}
          >
            <Backdrop layout={layout} />
            <Connectors layout={layout} />
            <Trace layout={layout} nesting={nesting} bus={bus} selected={pinnedCard} />
            {rects.map((rect) => {
              const id = rect.node.id;
              return (
                <PlusCard
                  key={id}
                  rect={rect}
                  index={index}
                  nesting={nesting}
                  selected={selectedCard === id ? selected : null}
                  lineup={lineupOf(rect.node)}
                  lineupOpen={lineupOpen}
                  picking={picking && lineupOpen}
                  lineupFull={lineupFull}
                  commands={commands}
                  onPick={onPick}
                  onOpen={onOpen}
                  onHover={bus.set}
                  onToggleLineup={onToggleLineup}
                />
              );
            })}
          </div>
        ) : size.width ? (
          <div
            role="status"
            className="relative flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground"
          >
            <LayersIcon aria-hidden className="size-6" />
            {filtered
              ? "No tasks match these filters."
              : scope === "factory"
                ? "No Factory tasks here yet."
                : "No Personal goals or tasks here yet."}
            {filtered ? null : (
              <span className="text-xs">
                {data.intakeCount
                  ? "Run Plan Triage to place incoming tasks."
                  : "Create a task to start your graph."}
              </span>
            )}
            {filtered || counts[other] ? (
              <div className="flex flex-wrap justify-center gap-2">
                {filtered ? (
                  <Button variant="outline" size="sm" onClick={onReset}>
                    Show all tasks
                  </Button>
                ) : null}
                {counts[other] ? (
                  <Button variant="outline" size="sm" onClick={() => onShowDomain(other)}>
                    {other === "personal" ? "Show Personal" : "Show Factory"}
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {counts[other]}
                    </span>
                  </Button>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      {pinned.upstreamEdges.size + pinned.downstreamEdges.size > 0 ? (
        <div
          data-task-legend=""
          className="pointer-events-none absolute top-3 right-4 flex items-center gap-3 rounded-full border border-border/75 bg-card/95 px-3 py-1 text-2xs font-medium text-muted-foreground shadow-xs"
        >
          {pinned.upstreamEdges.size ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-3 rounded-full bg-chain-upstream" />
              Blocks this
            </span>
          ) : null}
          {pinned.downstreamEdges.size ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-3 rounded-full bg-chain-downstream" />
              Unlocked by this
            </span>
          ) : null}
        </div>
      ) : null}
      {layout.cards.size > 0 ? (
        <div className="absolute bottom-3 left-3 flex items-center gap-0.5 rounded-full border border-border/75 bg-card/95 p-1 shadow-xs">
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="Zoom out"
            disabled={zoom <= 70}
            onClick={() => changeZoom(zoom - 15)}
          >
            <MinusIcon />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            aria-label="Reset zoom"
            onClick={() => changeZoom(defaultGraphZoom)}
          >
            <span className="min-w-8 tabular-nums">{zoom}%</span>
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label="Zoom in"
            disabled={zoom >= 115}
            onClick={() => changeZoom(zoom + 15)}
          >
            <PlusIcon />
          </Button>
        </div>
      ) : null}
      {away && hasNow ? (
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 flex justify-center",
            away === "up" ? "top-4" : "bottom-4 pl-32 @xl/graph:pl-0",
          )}
        >
          <div className="pointer-events-auto">
            <Button
              variant="glass"
              size="sm-pill"
              onClick={() => {
                const el = viewport.current;
                el?.scrollTo({ top: nowTop, behavior: reducedMotion(el) ? "instant" : "smooth" });
              }}
            >
              {away === "up" ? <ArrowUpIcon /> : <ArrowDownIcon />}
              Jump to Now
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
