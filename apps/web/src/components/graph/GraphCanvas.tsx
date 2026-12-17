import {
  bandHint,
  bandLabel,
  clusterTone,
  defaultGraphZoom,
  directionalTaskChain,
  graphLayers,
  graphLayout,
  landmark,
  leverageLabel,
  linkedFactoryLabel,
  linkedFactoryProgress,
  openBlockers,
  parentChat,
  subtaskInset,
  subtaskRowHeight,
  taskBand,
  teammate,
  taskIcon,
  taskCardLabel,
  taskPhase,
  taskPreview,
  taskStarted,
  taskStatusLabel,
  type ClusterTone,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskNesting,
  type TaskPhase,
  type TaskRect,
} from "@t3tools/client-runtime/state/task-graph";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import {
  taskDomain,
  type FactoryGraphResponse,
  type ScopedThreadRef,
  type TaskDomain,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  Clock3Icon,
  FlameIcon,
  CircleIcon,
  LayersIcon,
  LockIcon,
  MessageSquareIcon,
  MinusIcon,
  PlusIcon,
  ShieldCheckIcon,
  TargetIcon,
  XIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { openTaskChat, ParentChatChoices, type GraphCommands } from "./GraphControls";
import { PipelineBlockingPill } from "./PipelineBlockingPill";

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
const live = (phase: TaskPhase) =>
  phase === "working" || phase === "starting" || phase === "proving";

/** One glyph per state, so a running chat never looks like a task nobody has started. */
function StatusMark({ node, phase }: { node: Task; phase: TaskPhase }) {
  if (phase === "completed") return <CheckIcon aria-hidden className="size-3 shrink-0" />;
  if (live(phase))
    return (
      <span aria-hidden className="relative flex size-2 shrink-0">
        <span className="absolute inset-0 rounded-full bg-current opacity-60 motion-safe:animate-ping" />
        <span className="relative size-2 rounded-full bg-current" />
      </span>
    );
  if (phase === "blocked") return <LockIcon aria-hidden className="size-3 shrink-0" />;
  if (phase === "parked") return <Clock3Icon aria-hidden className="size-3 shrink-0" />;
  if (!taskStarted(node, phase))
    return <CircleDashedIcon aria-hidden className="size-3 shrink-0" />;
  return <span aria-hidden className="size-2 shrink-0 rounded-full bg-current" />;
}

export function Phase({
  node,
  blockers: blockerCount,
  short = false,
  markOnly = false,
  className,
}: {
  node: Task;
  /** Open upstream tasks, without the subtasks nested in the card itself. */
  blockers?: number;
  short?: boolean;
  /** Keeps the label for screen readers only, where a title already sits beside the mark. */
  markOnly?: boolean;
  className?: string;
}) {
  const m = useMessages();
  const blockers = blockerCount ?? node.blockedBy.length;
  const phase = taskPhase(node, blockers > 0);
  const unstarted =
    !taskStarted(node, phase) && phase !== "blocked" && phase !== "parked" && phase !== "completed";
  return (
    <span
      data-task-status={unstarted ? "unstarted" : phase}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-2xs font-medium",
        phaseTone[phase],
        unstarted && "text-muted-foreground",
        className,
      )}
    >
      <StatusMark node={node} phase={phase} />
      <span className={markOnly ? "sr-only" : "truncate"}>
        {taskStatusLabel(node, { phase, blockers, short }, m)}
      </span>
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

// Written out in full so the stylesheet keeps every tone.
const toneClass: Record<ClusterTone, { solid: string; wash: string }> = {
  emerald: {
    solid: "bg-cluster-emerald",
    wash: "bg-cluster-emerald/12 text-cluster-emerald",
  },
  violet: {
    solid: "bg-cluster-violet",
    wash: "bg-cluster-violet/12 text-cluster-violet",
  },
  rose: {
    solid: "bg-cluster-rose",
    wash: "bg-cluster-rose/12 text-cluster-rose",
  },
  amber: {
    solid: "bg-cluster-amber",
    wash: "bg-cluster-amber/12 text-cluster-amber",
  },
  sky: {
    solid: "bg-cluster-sky",
    wash: "bg-cluster-sky/12 text-cluster-sky",
  },
  teal: {
    solid: "bg-cluster-teal",
    wash: "bg-cluster-teal/12 text-cluster-teal",
  },
  indigo: {
    solid: "bg-cluster-indigo",
    wash: "bg-cluster-indigo/12 text-cluster-indigo",
  },
  orange: {
    solid: "bg-cluster-orange",
    wash: "bg-cluster-orange/12 text-cluster-orange",
  },
};

/** The color of a Factory cluster, the same on its filter chip and on the header of every card in it. */
export function ClusterDot({ name, className }: { name: string; className?: string }) {
  const tone = clusterTone(name);
  return tone ? (
    <span
      aria-hidden
      data-cluster-tone={tone}
      className={cn("size-1.5 shrink-0 rounded-full", toneClass[tone].solid, className)}
    />
  ) : null;
}

function SubtaskRow({
  subtask,
  index,
  nesting,
  selected,
  commands,
  onPick,
  onOpen,
}: {
  subtask: Task;
  index: GraphIndex;
  nesting: TaskNesting;
  selected: boolean;
  commands: GraphCommands;
  onPick: (id: string) => void;
  onOpen: (ref: ScopedThreadRef, draft?: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const blockers = openBlockers(subtask, index, nesting).length;
  const phase = taskPhase(subtask, blockers > 0);
  const parent = commands.readOnly ? null : parentChat(subtask, index);
  const row = cn(
    "pointer-events-auto flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none transition-colors hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
    selected && "bg-foreground/8",
    phase === "completed" && "text-muted-foreground",
  );
  const label = taskStatusLabel(subtask, { phase, blockers, short: true }, m);
  const content = (
    <>
      <span className="min-w-0 grow truncate text-xs" dir="auto">
        {landmark(subtask)}
      </span>
      <span className="shrink-0">
        <Phase node={subtask} blockers={blockers} short />
      </span>
    </>
  );
  const props = {
    type: "button" as const,
    "data-subtask": subtask.id,
    "aria-label": subtask.title,
    "aria-description": label,
    style: { height: subtaskRowHeight() },
    className: row,
  };
  if (!parent)
    return (
      <button {...props} aria-pressed={selected} onClick={() => onPick(subtask.id)}>
        {content}
      </button>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<button {...props} />}>{content}</PopoverTrigger>
      <PopoverPopup
        align="start"
        width="md"
        padding="compact"
        aria-label={gt`Start ${{ title: subtask.title }}`}
      >
        <div className="flex min-w-0 flex-col gap-1.5">
          <p dir="auto" className="truncate px-2 text-xs font-medium text-muted-foreground">
            {landmark(subtask)}
          </p>
          <ParentChatChoices
            subtask={subtask}
            parent={parent}
            commands={commands}
            onOpen={onOpen}
            onDone={() => setOpen(false)}
          />
          <button
            type="button"
            className="rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => {
              setOpen(false);
              onPick(subtask.id);
            }}
          >
            <T>Open details</T>
          </button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

type Spotlight = "focus" | "upstream" | "downstream" | "dim" | null;
/** A card's place in the Factory lineup, and what one click on its lineup button does. */
export interface CardLineup {
  readonly state: "in" | "off";
  /** A slot is free, so an off-lineup card can take it. */
  readonly open: boolean;
  /** The user asked to fill a slot, so every card that can take it says so. */
  readonly picking: boolean;
  readonly full: string;
  /** Absent for a read-only viewer. */
  readonly toggle?: () => void;
}

/** What the card as a whole says about its task, before any label is read. */
type CardState = "live" | "review" | "failed" | "blocked" | "parked" | "done" | "idle";
const cardStateOf = (phase: TaskPhase): CardState =>
  phase === "completed"
    ? "done"
    : live(phase)
      ? "live"
      : phase === "review" || phase === "failed" || phase === "blocked" || phase === "parked"
        ? phase
        : "idle";
// The header says what a card is. The frame and the action strip say where it stands.
const stateFrame: Record<CardState, string> = {
  live: "border-info-foreground/55",
  review: "border-success/60",
  failed: "border-status-critical/55",
  blocked: "border-border/60 bg-(--graph-card)/45 shadow-none",
  parked: "border-border/60 bg-(--graph-card)/45 shadow-none",
  done: "border-border/60 shadow-none",
  idle: "",
};
const stateStrip: Record<CardState, string> = {
  live: "border-info-foreground/25 bg-info-foreground/10",
  review: "border-success/30 bg-success/12",
  failed: "border-status-critical/25 bg-status-critical/10",
  blocked: "border-border/50 bg-foreground/[0.03]",
  parked: "border-border/50 bg-foreground/[0.03]",
  done: "border-border/50",
  idle: "border-border/60",
};
const stripButton =
  "pointer-events-auto inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs font-medium whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45 motion-reduce:transition-none";

function TaskCard({
  rect,
  index,
  nesting,
  selected,
  spotlight,
  lineup,
  commands,
  onPick,
  onOpen,
  onHover,
}: {
  rect: TaskRect;
  index: GraphIndex;
  nesting: TaskNesting;
  /** The selected task: this card or one of its subtasks. */
  selected: string | null;
  lineup: CardLineup | null;
  spotlight: Spotlight;
  commands: GraphCommands;
  onPick: (id: string) => void;
  onOpen: (ref: ScopedThreadRef, draft?: string) => void;
  onHover: (id: string | null) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { node, x, y, width, height, subtasks } = rect;
  const done = taskBand(node) === "completed";
  const blockers = openBlockers(node, index, nesting).length;
  const phase = taskPhase(node, blockers > 0);
  const state = cardStateOf(phase);
  const locked = state === "blocked" || state === "parked";
  const singleton = !index.incoming.has(node.id) && !index.outgoing.has(node.id);
  const owner = teammate(node, index);
  const kind = taskCardLabel(node, singleton, m);
  const leverage = leverageLabel(node, index, m);
  const compact = width < 244;
  const doneTime = done ? focusTime(node.doneAt ?? node.updatedAt, true) : null;
  const factory = done ? null : linkedFactoryProgress(node, index);
  const cluster = taskDomain(node) === "factory" ? node.project?.trim() || null : null;
  const tone = clusterTone(cluster);
  const lever = node.kind === "lever";
  const goal = node.kind === "goal";
  const picked = selected === node.id;
  const inLineup = lineup?.state === "in";
  const finished = subtasks.filter((s) => taskBand(s) === "completed").length;
  const status = taskStatusLabel(node, { phase, blockers }, m);
  const subtaskCount = subtasks.length
    ? gt`${{ done: finished }} of ${{ total: subtasks.length }} subtasks done`
    : null;
  // One quiet line under the title: what the task opens up, then what it is about.
  const preview =
    done || subtaskCount
      ? null
      : node.threadTitle && node.threadTitle !== node.title && node.threadTitle !== landmark(node)
        ? node.threadTitle
        : taskPreview(node);
  const detail = subtaskCount ?? (preview && preview !== cluster ? preview : null);
  // A teammate's chat is theirs. The inspector offers a separate one about the task.
  const chat = !owner && !!node.threadId;
  const iconOnly = compact && chat;
  const pick = () => {
    onHover(null);
    onPick(node.id);
  };
  return (
    <div
      data-task-card={node.id}
      data-task-kind={node.kind}
      data-card-state={state}
      data-spotlight={spotlight ?? undefined}
      style={{ left: x, top: y, width, height }}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") onHover(node.id);
      }}
      onPointerLeave={() => onHover(null)}
      className={cn(
        "group absolute overflow-hidden rounded-xl border border-border/85 [--graph-card:var(--card)] dark:[--graph-card:var(--surface-raised)] [html[data-theme-id]_&]:[--graph-card:var(--app-theme-surface-raised)] bg-(--graph-card)/(--glass-opacity) text-foreground shadow-xs backdrop-blur-lg transition-[background-color,border-color,box-shadow,opacity,transform] duration-150 hover:border-foreground/40 hover:shadow-md motion-safe:hover:-translate-y-0.5 motion-reduce:transition-none",
        // Three silhouettes: a lever is the heaviest frame, a goal the roundest, a task the plain one.
        lever && !done && "border-foreground/45 shadow-sm",
        goal && "rounded-3xl",
        stateFrame[state],
        owner && "border-dashed border-warning/70 bg-warning/10 hover:border-warning",
        spotlight === "dim" && "opacity-45",
        spotlight === "upstream" &&
          "border-chain-upstream/80 ring-1 ring-inset ring-chain-upstream/35",
        spotlight === "downstream" &&
          "border-chain-downstream/80 ring-1 ring-inset ring-chain-downstream/35",
        spotlight === "focus" && "border-info-foreground/60",
        picked && "border-info-foreground/75 ring-2 ring-inset ring-info-foreground/20",
      )}
    >
      {/* The whole card is one button underneath, so the subtask rows are never buttons inside a button. */}
      <button
        type="button"
        data-task-node={node.id}
        aria-pressed={picked}
        aria-label={node.title}
        aria-description={[
          owner,
          doneTime ?? kind,
          done ? null : node.effectivePriority.toUpperCase(),
          node.mode === "ship" ? gt`Auto-ship` : null,
          cluster,
          inLineup ? gt`In lineup` : null,
          status,
          factory ? linkedFactoryLabel(factory, m) : null,
          leverage,
          subtaskCount,
        ]
          .filter(Boolean)
          .join(" · ")}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) onHover(node.id);
        }}
        onBlur={() => onHover(null)}
        onClick={pick}
        className="absolute -inset-px cursor-pointer rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      />
      <div className="pointer-events-none relative flex h-full flex-col text-left">
        {/* Identity: the cluster tints the header, and a lever or goal names itself first. */}
        <div
          data-cluster-header={tone ?? undefined}
          className={cn(
            "flex shrink-0 items-center gap-1.5 text-xs font-semibold",
            done ? "h-6" : "h-7",
            goal ? "px-4" : "px-3.5",
            tone ? toneClass[tone].wash : "bg-foreground/[0.05] text-muted-foreground",
            (locked || done) && "opacity-75",
          )}
        >
          {lever ? (
            <span className="flex size-[18px] shrink-0 items-center justify-center rounded-sm bg-foreground text-background">
              <ZapIcon aria-hidden strokeWidth={2.4} className="size-3 fill-current" />
            </span>
          ) : goal ? (
            <TargetIcon aria-hidden strokeWidth={2.2} className="size-4 shrink-0 text-foreground" />
          ) : node.kind === "incident" ? (
            <FlameIcon aria-hidden className="size-3.5 shrink-0 text-status-attention" />
          ) : null}
          {lever || goal || node.kind === "incident" || node.kind === "errand" || !cluster ? (
            <span className={cn("shrink-0", (lever || goal) && "text-foreground")}>{kind}</span>
          ) : null}
          {cluster ? (
            <bdi data-task-cluster="" className="min-w-0 truncate">
              {cluster}
            </bdi>
          ) : null}
          <span className="grow" />
          {owner ? <OwnerPill owner={owner} /> : null}
          <PipelineBlockingPill task={node} />
          {done ? (
            <span className="shrink-0 font-normal tabular-nums">{doneTime}</span>
          ) : (
            <span
              data-task-priority=""
              className={cn(
                "shrink-0 font-mono text-2xs font-normal tabular-nums opacity-80",
                node.effectivePriority.toLowerCase() === "p0" &&
                  "font-semibold text-foreground opacity-100",
              )}
            >
              {node.effectivePriority.toUpperCase()}
            </span>
          )}
        </div>
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col gap-1",
            done ? "pt-1.5" : "pt-2.5",
            goal ? "px-4" : "px-3.5",
          )}
        >
          <span
            dir="auto"
            className={cn(
              "line-clamp-2 shrink-0 font-semibold tracking-tight wrap-anywhere",
              done ? "text-sm leading-5 text-foreground/80" : "text-lg leading-5.5",
              locked && "text-foreground/65",
            )}
          >
            {landmark(node)}
          </span>
          {!done && (factory || leverage || detail) ? (
            <span dir="auto" className="shrink-0 truncate text-xs text-muted-foreground">
              {factory ? (
                <span
                  data-factory-progress={factory.done === factory.total ? "ready" : "waiting"}
                  className={cn(
                    "font-medium tabular-nums",
                    factory.done === factory.total
                      ? "text-success-foreground"
                      : "text-foreground/80",
                  )}
                >
                  {linkedFactoryLabel(factory, m)}
                </span>
              ) : leverage ? (
                <span data-task-leverage="" className="font-medium text-foreground/80 tabular-nums">
                  {leverage}
                </span>
              ) : null}
              {(factory || leverage) && detail ? " · " : null}
              {detail}
            </span>
          ) : null}
        </div>
        {subtasks.length ? (
          <ul
            data-task-subtasks={node.id}
            aria-label={gt`Subtasks of ${{ title: node.title }}`}
            style={{ height: subtaskInset + subtasks.length * subtaskRowHeight() }}
            className="mx-2 shrink-0 border-t border-border/60 pt-0.5"
          >
            {subtasks.map((subtask) => (
              <li key={subtask.id}>
                <SubtaskRow
                  subtask={subtask}
                  index={index}
                  nesting={nesting}
                  selected={selected === subtask.id}
                  commands={commands}
                  onPick={onPick}
                  onOpen={onOpen}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {/* State on the left, the two one-click actions on the right. */}
        <div
          data-card-actions=""
          className={cn(
            "flex shrink-0 items-center gap-1.5 border-t pr-1.5",
            done ? "h-8" : "h-9",
            goal ? "pl-4 pr-2.5" : "pl-3.5",
            stateStrip[state],
          )}
        >
          <Phase node={node} blockers={blockers} className="flex-1 text-xs" />
          {done || !lineup ? null : inLineup ? (
            lineup.toggle ? (
              <button
                type="button"
                data-in-lineup=""
                data-lineup-toggle="remove"
                aria-pressed
                aria-label={gt`${{ title: node.title }} is in the lineup. Remove it.`}
                onClick={(e) => {
                  e.stopPropagation();
                  lineup.toggle?.();
                }}
                className={cn(
                  stripButton,
                  "group/lineup gap-0.5 border-success/40 bg-success/10 pr-1 text-success-foreground hover:border-foreground/30 hover:bg-foreground/8 hover:text-foreground",
                )}
              >
                {gt`In lineup`}
                <XIcon aria-hidden className="size-3 opacity-55 group-hover/lineup:opacity-100" />
              </button>
            ) : (
              <span
                data-in-lineup=""
                className="shrink-0 rounded-md border border-success/40 bg-success/10 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-success-foreground"
              >{gt`In lineup`}</span>
            )
          ) : lineup.toggle ? (
            <button
              type="button"
              data-lineup-toggle="add"
              disabled={!lineup.open}
              aria-label={
                lineup.open ? gt`Add ${{ title: node.title }} to the lineup` : lineup.full
              }
              onClick={(e) => {
                e.stopPropagation();
                lineup.toggle?.();
              }}
              className={cn(
                stripButton,
                "gap-0.5 border-transparent pl-1.5 text-muted-foreground hover:border-foreground/30 hover:bg-foreground/8 hover:text-foreground",
                lineup.picking &&
                  lineup.open &&
                  "border-info-foreground/50 bg-info-foreground/12 text-info-foreground",
              )}
            >
              <PlusIcon aria-hidden className="size-3.5" />
              {lineup.picking && lineup.open ? gt`Lock in` : iconOnly ? null : gt`Lineup`}
            </button>
          ) : null}
          {chat ? (
            <button
              type="button"
              data-task-chat=""
              disabled={commands.busy}
              aria-label={gt`Open chat: ${{ title: node.title }}`}
              onClick={(e) => {
                e.stopPropagation();
                onHover(null);
                void openTaskChat(node, commands, onOpen);
              }}
              className={cn(
                stripButton,
                "border-border bg-(--graph-card) text-foreground hover:border-foreground/45 hover:bg-foreground/8",
                state === "live" &&
                  "border-info-foreground/45 text-info-foreground hover:border-info-foreground/70",
                state === "review" &&
                  "border-success/50 text-success-foreground hover:border-success/80",
              )}
            >
              <MessageSquareIcon aria-hidden className="size-3.5" />
              {gt`Chat`}
            </button>
          ) : null}
        </div>
      </div>
      {factory && factory.total > 0 ? (
        <span aria-hidden className="absolute inset-x-0 bottom-0 h-0.5 bg-foreground/8">
          <span
            className="block h-full bg-success-foreground/70"
            style={{ width: (factory.done / factory.total) * 100 + "%" }}
          />
        </span>
      ) : null}
    </div>
  );
}

export function GraphCanvas({
  data,
  index,
  nesting,
  filter,
  selected,
  commands,
  onPick,
  onOpen,
  counts,
  onReset,
  onShowDomain,
  lineupOf,
}: {
  data: FactoryGraphResponse;
  index: GraphIndex;
  /** Which subtasks are drawn inside which card under the current filter. */
  nesting: TaskNesting;
  commands: GraphCommands;
  onOpen: (ref: ScopedThreadRef, draft?: string) => void;
  /** Where a card stands in the Factory lineup. Null for a card that can never join it. */
  lineupOf: (node: Task) => CardLineup | null;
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
  const layers = graphLayers(data, index, filter, nesting);
  const [zoom, setZoom] = useState(defaultGraphZoom);
  const layout = graphLayout(layers, index, size.width, { zoom, nesting });
  const now = layout.now * layout.scale;
  const query = filter.query?.trim() ?? "";
  const scope = filter.domainScope;
  const other: TaskDomain = scope === "factory" ? "personal" : "factory";
  const filtered =
    !!query ||
    filter.coreOnly ||
    !filter.includeParked ||
    (scope === "factory" && !!filter.cluster);
  // A selected subtask spotlights and scrolls to the card that holds it.
  const selectedCard = selected ? (nesting.host.get(selected) ?? selected) : null;
  const target =
    hover && layout.cards.has(hover)
      ? hover
      : selectedCard && layout.cards.has(selectedCard)
        ? selectedCard
        : null;
  const chain = directionalTaskChain(nesting.graph, target);
  const traced = chain.upstreamEdges.size + chain.downstreamEdges.size > 0;
  const spotlight = (id: string) =>
    !target
      ? null
      : id === target
        ? "focus"
        : chain.upstreamNodes.has(id)
          ? "upstream"
          : chain.downstreamNodes.has(id)
            ? "downstream"
            : "dim";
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
  const hasNow = layout.bands.some((b) => b.band === "frontier" || b.band === "blocked");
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
                {band === "completed" ? (
                  <CheckCircle2Icon aria-hidden className="size-4 text-success-foreground" />
                ) : band === "frontier" ? (
                  <CircleDotIcon aria-hidden className="size-4 text-info-foreground" />
                ) : band === "blocked" ? (
                  <LockIcon aria-hidden className="size-4 text-muted-foreground" />
                ) : (
                  <LayersIcon aria-hidden className="size-4 text-muted-foreground" />
                )}
                <h2
                  className={cn(
                    "shrink-0 text-sm font-medium tracking-tight",
                    band === "completed" && "text-success-foreground",
                    (band === "blocked" || band === "parked") && "text-muted-foreground",
                  )}
                >
                  {bandLabel(band, m)}
                </h2>
                <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                {bandHint(band, m) ? (
                  <span className="hidden truncate text-xs text-muted-foreground/80 @xl/graph:inline">
                    {bandHint(band, m)}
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
            ))}
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 size-full overflow-visible"
              viewBox={`0 0 ${layout.width} ${layout.height}`}
            >
              {layout.connectors.map(({ key, path, edge, start, end }) => {
                const direction = chain.upstreamEdges.has(key)
                  ? "upstream"
                  : chain.downstreamEdges.has(key)
                    ? "downstream"
                    : null;
                const past = taskBand(index.tasks.get(edge.from)!) === "completed";
                const blocks = edge.kind === "blocks";
                const weight = direction ? 2.25 : blocks ? 1.5 : 1.25;
                return (
                  <g
                    key={key}
                    data-task-edge={edge.from + "-" + edge.to}
                    data-highlight={direction !== null}
                    data-direction={direction ?? undefined}
                    className={cn(
                      "transition-[color,opacity] duration-150 motion-reduce:transition-none",
                      // Warm for what holds the card back, green for what it opens up.
                      direction === "upstream"
                        ? "text-chain-upstream opacity-100"
                        : direction === "downstream"
                          ? "text-chain-downstream opacity-100"
                          : past
                            ? "text-success-foreground opacity-40"
                            : blocks
                              ? "text-foreground opacity-45"
                              : "text-foreground opacity-25",
                      target && !direction && "opacity-12",
                    )}
                  >
                    <path
                      d={path}
                      stroke="currentColor"
                      strokeWidth={weight}
                      strokeDasharray={blocks ? undefined : "4 4"}
                      fill="none"
                    />
                    <circle cx={start.x} cy={start.y} r={direction ? 3 : 2} fill="currentColor" />
                    {/* A solid head lands on the card that waits. Looser links keep an open one. */}
                    <path
                      transform={`translate(${end.x} ${end.y}) scale(1 ${end.y >= start.y ? 1 : -1})`}
                      d={blocks ? "M -4.5 -8.5 L 0 -0.5 L 4.5 -8.5 Z" : "M -3.5 -5 L 0 -1 L 3.5 -5"}
                      strokeWidth={blocks ? 1 : weight}
                      fill={blocks ? "currentColor" : "none"}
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
                nesting={nesting}
                selected={selected}
                spotlight={spotlight(rect.node.id)}
                lineup={lineupOf(rect.node)}
                commands={commands}
                onPick={onPick}
                onOpen={onOpen}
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
      {traced ? (
        <div
          data-task-legend=""
          className="pointer-events-none absolute top-3 right-4 flex items-center gap-3 rounded-full border border-border/75 bg-card/95 px-3 py-1 text-2xs font-medium text-muted-foreground shadow-xs"
        >
          {chain.upstreamEdges.size ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-3 rounded-full bg-chain-upstream" />
              <T>Blocks this</T>
            </span>
          ) : null}
          {chain.downstreamEdges.size ? (
            <span className="inline-flex items-center gap-1.5">
              <span aria-hidden className="h-0.5 w-3 rounded-full bg-chain-downstream" />
              <T>Unlocked by this</T>
            </span>
          ) : null}
        </div>
      ) : null}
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
