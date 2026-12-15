import {
  bandLabel,
  defaultGraphZoom,
  graphLayers,
  graphLayout,
  landmark,
  leverageLabel,
  linkedFactoryLabel,
  linkedFactoryProgress,
  phaseLabel,
  taskBand,
  teammate,
  taskChain,
  taskIcon,
  taskCardLabel,
  taskPhase,
  taskPreview,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskPhase,
  type TaskRect,
} from "@t3tools/client-runtime/state/task-graph";
import { focusTime, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import { taskDomain, type FactoryGraphResponse, type TaskDomain } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleDotIcon,
  FlameIcon,
  CircleIcon,
  FileTextIcon,
  LayersIcon,
  LoaderCircleIcon,
  LockOpenIcon,
  MessageSquareIcon,
  MinusIcon,
  PlusIcon,
  ShieldCheckIcon,
  TargetIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const symbols: Record<ReturnType<typeof taskIcon>, LucideIcon> = {
  target: TargetIcon,
  zap: ZapIcon,
  circle: CircleIcon,
  flame: FlameIcon,
  "shield-check": ShieldCheckIcon,
  "check-circle": CheckCircle2Icon,
  "circle-dot": CircleDotIcon,
};
export function TaskIcon({
  node,
  singleton = false,
  className,
}: {
  node: Task;
  singleton?: boolean;
  className?: string;
}) {
  const Icon = symbols[taskIcon(node, singleton)];
  return <Icon strokeWidth={1.8} aria-hidden className={cn("size-4 shrink-0", className)} />;
}
const phaseTone: Record<TaskPhase, string> = {
  completed: "text-success-foreground",
  working: "text-info-foreground",
  proving: "text-info-foreground",
  starting: "text-info-foreground",
  blocked: "text-status-attention",
  review: "text-success-foreground",
  failed: "text-status-critical",
  ready: "text-muted-foreground",
  starter: "text-foreground/80",
  parked: "text-muted-foreground",
  intake: "text-muted-foreground",
};
export function Phase({ node }: { node: Task }) {
  const m = useMessages();
  const phase = taskPhase(node);
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-2xs font-medium",
        phaseTone[phase],
      )}
    >
      {phase === "working" || phase === "starting" || phase === "proving" ? (
        <LoaderCircleIcon aria-hidden className="size-3 shrink-0 motion-safe:animate-spin" />
      ) : (
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full bg-current",
            phase === "review" && "motion-safe:animate-pulse",
          )}
        />
      )}
      <span className="truncate">{phaseLabel(phase, m)}</span>
    </span>
  );
}

/** How much linked Factory work a personal goal or task still waits on. */
export function FactoryProgress({
  progress,
  className,
}: {
  progress: { readonly done: number; readonly total: number };
  className?: string;
}) {
  const m = useMessages();
  const ready = progress.done === progress.total;
  return (
    <span
      data-factory-progress={ready ? "ready" : "waiting"}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full bg-foreground/5 px-2 py-0.5 text-2xs font-medium whitespace-nowrap text-muted-foreground tabular-nums",
        ready && "bg-success/10 text-success-foreground",
        className,
      )}
    >
      {ready ? <CheckIcon aria-hidden className="size-3" /> : null}
      {linkedFactoryLabel(progress, m)}
    </span>
  );
}

export function OwnerPill({ owner }: { owner: string }) {
  return (
    <bdi className="max-w-[42%] truncate rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-semibold text-warning-foreground">
      {owner}
    </bdi>
  );
}

/** The Factory `project` cluster of a card, quieter than its status and leverage. */
function ClusterPill({ name, className }: { name: string; className?: string }) {
  return (
    <bdi
      data-task-cluster=""
      className={cn(
        "min-w-0 truncate rounded-full border border-border/70 px-1.5 py-px text-2xs text-muted-foreground",
        className,
      )}
    >
      {name}
    </bdi>
  );
}

function TaskCard({
  rect,
  index,
  selected,
  highlighted,
  muted,
  inLineup,
  onPick,
  onHover,
}: {
  rect: TaskRect;
  index: GraphIndex;
  selected: boolean;
  inLineup: boolean;
  highlighted: boolean;
  muted: boolean;
  onPick: (id: string) => void;
  onHover: (id: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { node, x, y, width, height } = rect;
  const done = taskBand(node) === "completed";
  const phase = taskPhase(node);
  const singleton = !index.incoming.has(node.id) && !index.outgoing.has(node.id);
  const owner = teammate(node, index);
  const kind = taskCardLabel(node, singleton, m);
  const leverage = leverageLabel(node, index, m);
  const compact = width < 244 || (node.mode === "ship" && width < 285);
  const preview = taskPreview(node);
  const doneTime = done ? focusTime(node.doneAt ?? node.updatedAt, true) : null;
  const factory = done ? null : linkedFactoryProgress(node, index);
  const cluster = taskDomain(node) === "factory" ? node.project?.trim() : null;
  return (
    <button
      type="button"
      data-task-node={node.id}
      aria-pressed={selected}
      aria-label={node.title}
      aria-description={[
        owner,
        doneTime ?? kind,
        cluster,
        inLineup ? gt`In lineup` : null,
        phaseLabel(phase, m),
        factory ? linkedFactoryLabel(factory, m) : null,
        leverage,
      ]
        .filter(Boolean)
        .join(" · ")}
      style={{ left: x, top: y, width, height }}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") onHover(node.id);
      }}
      onPointerLeave={() => onHover(null)}
      onFocus={(e) => {
        if (e.currentTarget.matches(":focus-visible")) onHover(node.id);
      }}
      onBlur={() => onHover(null)}
      onClick={() => {
        onHover(null);
        onPick(node.id);
      }}
      className={cn(
        "group absolute flex cursor-pointer flex-col gap-1 overflow-hidden rounded-xl border border-border/85 [--graph-card:var(--card)] dark:[--graph-card:var(--surface-raised)] [html[data-theme-id]_&]:[--graph-card:var(--app-theme-surface-raised)] bg-(--graph-card)/(--glass-opacity) px-3.5 py-3 text-left text-foreground shadow-xs backdrop-blur-lg transition-[background-color,border-color,box-shadow,opacity,transform] duration-150 outline-none hover:border-foreground/35 hover:shadow-md focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-safe:hover:-translate-y-0.5 motion-reduce:transition-none",
        done && "border-success/28 inset-shadow-2xs inset-shadow-success/10",
        owner && "border-dashed border-warning/70 bg-warning/10 hover:border-warning",
        muted && "opacity-85",
        highlighted && (done ? "border-success/65" : "border-info-foreground/55"),
        selected && "border-info-foreground/75 ring-2 ring-inset ring-info-foreground/20",
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <TaskIcon
          node={node}
          singleton={singleton}
          className={cn(
            "text-muted-foreground",
            node.kind === "lever" && "text-info-foreground",
            node.kind === "incident" && "text-status-attention",
            done && "text-success-foreground",
          )}
        />
        <span
          className={cn(
            "min-w-0 grow truncate text-2xs font-medium text-muted-foreground",
            done && "text-success-foreground",
          )}
        >
          {done ? doneTime : kind}
        </span>
        {owner ? <OwnerPill owner={owner} /> : null}
        {node.mode === "ship" ? (
          <span className="max-w-[44%] shrink-0 truncate rounded-full bg-info-foreground/10 px-2 py-0.5 text-2xs font-medium text-info-foreground">{gt`Auto-ship`}</span>
        ) : null}
        {done ? (
          node.reportRef || node.reportSummary || node.threadId ? (
            <SharedTooltipTrigger
              label={gt`Report`}
              disabled={!compact}
              render={
                <span className="inline-flex shrink-0 items-center gap-1 text-2xs text-muted-foreground" />
              }
            >
              <FileTextIcon aria-hidden className="size-3" />
              <span className={compact ? "sr-only" : undefined}>
                <T>Report</T>
              </span>
            </SharedTooltipTrigger>
          ) : null
        ) : (
          <>
            {inLineup ? (
              <span
                data-in-lineup=""
                className="shrink-0 rounded-full border border-border px-1.5 py-px text-2xs font-medium whitespace-nowrap text-foreground/80"
              >{gt`In lineup`}</span>
            ) : null}
            {!owner && node.threadId ? (
              <span
                className={cn(
                  "relative flex size-5 shrink-0 items-center justify-center rounded-md bg-foreground/5",
                  phaseTone[phase],
                )}
              >
                <MessageSquareIcon aria-hidden className="size-3.5" />
                <span className="sr-only">
                  <T>Agent chat</T>
                </span>
                {phase === "working" || phase === "review" || phase === "proving" ? (
                  <span className="absolute -top-px -right-px size-1.5 rounded-full bg-current motion-safe:animate-pulse" />
                ) : null}
              </span>
            ) : null}
          </>
        )}
      </span>
      <span
        dir="auto"
        className="line-clamp-2 shrink-0 text-base leading-5 font-semibold tracking-tight wrap-anywhere"
      >
        {landmark(node)}
      </span>
      {done ? (
        <span className="mt-auto flex min-w-0 items-center justify-between gap-2">
          <Phase node={node} />
          {leverage ? (
            <span className="truncate text-2xs text-muted-foreground">{leverage}</span>
          ) : cluster ? (
            <ClusterPill name={cluster} />
          ) : null}
        </span>
      ) : (
        <>
          {preview ? (
            <span
              dir="auto"
              className="line-clamp-2 min-h-0 text-xs leading-snug wrap-anywhere text-muted-foreground"
            >
              {preview}
            </span>
          ) : null}
          <span className="mt-auto flex min-h-5 min-w-0 items-center justify-between gap-1">
            <Phase node={node} />
            {factory ? (
              <FactoryProgress progress={factory} className="ml-auto" />
            ) : cluster && !(compact && leverage) ? (
              <ClusterPill name={cluster} className="ml-auto max-w-[40%]" />
            ) : null}
            {leverage ? (
              <SharedTooltipTrigger
                label={leverage}
                disabled={!compact}
                render={
                  <span className="inline-flex max-w-[54%] shrink-0 items-center gap-1 rounded-full bg-foreground/5 px-2 py-0.5 text-2xs font-medium text-foreground/80 tabular-nums" />
                }
              >
                {compact ? (
                  <>
                    <LockOpenIcon className="size-3" aria-hidden />
                    {node.unlocksCount}
                  </>
                ) : (
                  <span className="truncate">{leverage}</span>
                )}
              </SharedTooltipTrigger>
            ) : null}
          </span>
        </>
      )}
    </button>
  );
}

export function GraphCanvas({
  data,
  index,
  filter,
  selected,
  onPick,
  counts,
  onReset,
  onShowDomain,
  lineupKeys,
}: {
  data: FactoryGraphResponse;
  index: GraphIndex;
  /** Roster keys of the Factory lineup's members. */
  lineupKeys: ReadonlySet<string>;
  filter: GraphFilter;
  selected: string | null;
  onPick: (id: string) => void;
  counts: Record<TaskDomain, number>;
  onReset: () => void;
  onShowDomain: (domain: TaskDomain) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [hover, setHover] = useState<string | null>(null);
  const [away, setAway] = useState<"up" | "down" | null>(null);
  const layers = graphLayers(data, index, filter);
  const [zoom, setZoom] = useState(defaultGraphZoom);
  const layout = graphLayout(layers, index, size.width, { zoom });
  const now = layout.now * layout.scale;
  const query = filter.query?.trim() ?? "";
  const scope = filter.domainScope;
  const other: TaskDomain = scope === "factory" ? "personal" : "factory";
  const filtered =
    !!query ||
    filter.coreOnly ||
    !filter.includeParked ||
    (scope === "factory" && !!filter.cluster);
  const target = hover && layout.cards.has(hover) ? hover : selected;
  const chain = taskChain(index, target);
  const selectedRect = selected ? layout.cards.get(selected) : undefined;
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
    el.scrollTo({
      top,
      behavior: el.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
    });
  }, [
    size.width,
    size.height,
    selected,
    query,
    selectedY,
    layout.cards,
    layout.scale,
    nowTop,
    zoom,
  ]);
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
  const hasNow = layout.bands.some(
    (b) => b.band === "p0" || b.band === "p1" || b.band === "upcoming",
  );
  return (
    <div className="relative isolate min-h-0 flex-1">
      <svg
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full text-foreground/10"
      >
        <defs>
          <pattern id="task-grid" width="20" height="20" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r=".7" fill="currentColor" />
          </pattern>
        </defs>
        <rect width="100%" height="100%" fill="url(#task-grid)" />
      </svg>
      <div
        ref={viewport}
        data-task-viewport=""
        style={
          query && layout.cards.size
            ? { paddingBlock: Math.max(0, (size.height - layout.height * layout.scale) / 2) }
            : undefined
        }
        aria-label={gt`Task dependencies`}
        className="absolute inset-0 overflow-auto overscroll-contain [scrollbar-gutter:stable_both-edges]"
      >
        {size.width && layout.cards.size ? (
          <div
            className="relative mx-auto"
            style={{ width: layout.width, height: layout.height, zoom: layout.scale }}
          >
            {layout.bands.map(({ band, y, count }) => (
              <div
                key={band}
                data-task-band={band}
                style={{ top: y }}
                className="absolute inset-x-5 flex h-12 items-center gap-2.5 sm:inset-x-8"
              >
                {band === "p0" || band === "p1" || band === "upcoming" ? (
                  <span
                    className={cn(
                      "rounded-md border border-border/80 bg-card/60 px-1.5 py-px font-mono text-2xs font-medium text-muted-foreground",
                      band === "p0" &&
                        "border-info-foreground/25 bg-info-foreground/8 text-info-foreground",
                    )}
                  >
                    {band === "upcoming" ? "P2+" : band.toUpperCase()}
                  </span>
                ) : band === "completed" ? (
                  <CheckCircle2Icon aria-hidden className="size-4 text-success-foreground" />
                ) : (
                  <LayersIcon aria-hidden className="size-4 text-muted-foreground" />
                )}
                <h2
                  className={cn(
                    "text-sm font-medium tracking-tight",
                    band === "completed" && "text-success-foreground",
                  )}
                >
                  {bandLabel(band, m)}
                </h2>
                <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                <span
                  className={cn(
                    "ml-1 h-px flex-1 bg-border/70",
                    band === "completed" && "bg-success/20",
                  )}
                />
              </div>
            ))}
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
            >
              {layout.connectors.map(({ key, path, edge, start, end }) => {
                const active = chain.edges.has(key);
                const past = taskBand(index.tasks.get(edge.from)!) === "completed";
                return (
                  <g
                    key={key}
                    data-task-edge={edge.from + "-" + edge.to}
                    data-highlight={active}
                    className={cn(
                      "transition-[color,opacity] duration-150",
                      active
                        ? "text-info-foreground opacity-100"
                        : past
                          ? "text-success-foreground opacity-35"
                          : "text-foreground opacity-28",
                      target && !active && "opacity-15",
                    )}
                  >
                    <path
                      d={path}
                      stroke="currentColor"
                      strokeWidth={active ? 2 : 1.35}
                      strokeDasharray={edge.kind === "blocks" ? undefined : "4 4"}
                      fill="none"
                    />
                    <circle cx={start.x} cy={start.y} r={active ? 3 : 2} fill="currentColor" />
                    <path
                      transform={`translate(${end.x} ${end.y}) scale(1 ${end.y >= start.y ? 1 : -1})`}
                      d="M -3.5 -5 L 0 -1 L 3.5 -5"
                      strokeWidth={active ? 2 : 1.35}
                      fill="none"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      stroke="currentColor"
                    />
                  </g>
                );
              })}
            </svg>
            {[...layout.cards.values()].map((rect) => (
              <TaskCard
                key={rect.node.id}
                rect={rect}
                index={index}
                selected={selected === rect.node.id}
                highlighted={chain.nodes.has(rect.node.id)}
                muted={chain.nodes.size > 0 && !chain.nodes.has(rect.node.id)}
                inLineup={lineupKeys.has(taskRosterKey(rect.node.id))}
                onPick={onPick}
                onHover={setHover}
              />
            ))}
          </div>
        ) : size.width ? (
          <div
            role="status"
            className="relative flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground"
          >
            <LayersIcon aria-hidden className="size-6" />
            {filtered ? (
              <T>No tasks match these filters.</T>
            ) : (
              <>
                {scope === "factory" ? (
                  <T>No Factory tasks here yet.</T>
                ) : (
                  <T>No Personal goals or tasks here yet.</T>
                )}
                <span className="text-xs">
                  {data.intakeCount ? (
                    <T>Run Plan Triage to place incoming tasks.</T>
                  ) : (
                    <T>Create a task to start your graph.</T>
                  )}
                </span>
              </>
            )}
            {filtered || counts[other] ? (
              <div className="flex flex-wrap justify-center gap-2">
                {filtered ? (
                  <Button variant="outline" size="sm" onClick={onReset}>
                    <T>Show all tasks</T>
                  </Button>
                ) : null}
                {counts[other] ? (
                  <Button variant="outline" size="sm" onClick={() => onShowDomain(other)}>
                    {other === "personal" ? <T>Show Personal</T> : <T>Show Factory</T>}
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
      {layout.cards.size > 0 ? (
        <div className="absolute bottom-3 left-3 flex items-center gap-0.5 rounded-full border border-border/75 bg-card/95 p-1 shadow-xs">
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Zoom out`}
            disabled={zoom <= 70}
            onClick={() => changeZoom(zoom - 15)}
          >
            <MinusIcon />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            aria-label={gt`Reset zoom`}
            title={gt`Reset zoom`}
            onClick={() => changeZoom(defaultGraphZoom)}
          >
            <span className="min-w-8 tabular-nums">{zoom}%</span>
          </Button>
          <Button
            variant="ghost-muted"
            size="icon-xs"
            aria-label={gt`Zoom in`}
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
                el?.scrollTo({
                  top: nowTop,
                  behavior: el.ownerDocument.defaultView?.matchMedia(
                    "(prefers-reduced-motion: reduce)",
                  ).matches
                    ? "instant"
                    : "smooth",
                });
              }}
            >
              {away === "up" ? <ArrowUpIcon /> : <ArrowDownIcon />}
              <T>Jump to Now</T>
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
