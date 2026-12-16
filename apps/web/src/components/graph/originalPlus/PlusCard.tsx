// oxlint-disable t3code/no-untranslated-copy -- Original+ graph skin uses English copy.
import { focusTime } from "@t3tools/client-runtime/state/focus";
import {
  clusterTone,
  landmark,
  leverageLabel,
  linkedFactoryLabel,
  linkedFactoryProgress,
  openBlockers,
  parentChat,
  subtaskInset,
  subtaskRowHeight,
  taskBand,
  taskCardLabel,
  taskPhase,
  taskPreview,
  taskStatusLabel,
  teammate,
  type ClusterTone,
  type GraphIndex,
  type Task,
  type TaskNesting,
  type TaskPhase,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type ScopedThreadRef } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import { FlameIcon, MessageSquareIcon, PlusIcon, TargetIcon, XIcon, ZapIcon } from "lucide-react";
import { memo, useState } from "react";
import { cn } from "../../../lib/utils";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { OwnerPill, Phase } from "../GraphCanvas";
import { openTaskChat, ParentChatChoices, type GraphCommands } from "../GraphControls";
import { PipelineBlockingPill } from "../PipelineBlockingPill";
import type { PlusRect } from "./layout";

// Written out in full so the stylesheet keeps every tone.
const toneWash: Record<ClusterTone, string> = {
  emerald: "bg-cluster-emerald/12 text-cluster-emerald",
  violet: "bg-cluster-violet/12 text-cluster-violet",
  rose: "bg-cluster-rose/12 text-cluster-rose",
  amber: "bg-cluster-amber/12 text-cluster-amber",
  sky: "bg-cluster-sky/12 text-cluster-sky",
  teal: "bg-cluster-teal/12 text-cluster-teal",
  indigo: "bg-cluster-indigo/12 text-cluster-indigo",
  orange: "bg-cluster-orange/12 text-cluster-orange",
};

/** What the card as a whole says about its task, before any label is read. */
type CardState = "live" | "review" | "failed" | "blocked" | "parked" | "done" | "idle";
const cardStateOf = (phase: TaskPhase): CardState =>
  phase === "completed"
    ? "done"
    : phase === "working" || phase === "starting" || phase === "proving"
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

/** P0 is the one solid mark on a card. P1 is outlined, and anything lower stays quiet. */
function Priority({ level }: { level: string }) {
  const priority = level.toLowerCase();
  return (
    <span
      data-task-priority={priority}
      className={cn(
        "shrink-0 rounded-sm px-1 font-mono text-2xs/4 tabular-nums",
        priority === "p0"
          ? "bg-foreground font-semibold text-background"
          : priority === "p1"
            ? "font-semibold text-foreground ring-1 ring-foreground/35 ring-inset"
            : "font-normal opacity-80",
      )}
    >
      {level.toUpperCase()}
    </span>
  );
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
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const blockers = openBlockers(subtask, index, nesting).length;
  const phase = taskPhase(subtask, blockers > 0);
  const parent = commands.readOnly ? null : parentChat(subtask, index);
  const props = {
    type: "button" as const,
    "data-subtask": subtask.id,
    "aria-label": subtask.title,
    "aria-description": taskStatusLabel(subtask, { phase, blockers, short: true }, m),
    style: { height: subtaskRowHeight() },
    className: cn(
      "pointer-events-auto flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left outline-none transition-colors hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
      selected && "bg-foreground/8",
      phase === "completed" && "text-muted-foreground",
    ),
  };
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
        aria-label={`Start ${subtask.title}`}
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
            className="rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            onClick={() => {
              setOpen(false);
              onPick(subtask.id);
            }}
          >
            Open details
          </button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

interface PlusCardProps {
  readonly rect: PlusRect;
  readonly index: GraphIndex;
  readonly nesting: TaskNesting;
  /** The selected task, when it is this card or one of its subtasks. */
  readonly selected: string | null;
  /** The card's place in the Factory lineup. Null for a card that can never join it. */
  readonly lineup: "in" | "off" | null;
  /** A slot is free, so an off-lineup card can take it. */
  readonly lineupOpen: boolean;
  /** The user asked to fill a slot, so every card that can take it says so. */
  readonly picking: boolean;
  readonly lineupFull: string;
  readonly commands: GraphCommands;
  readonly onPick: (id: string) => void;
  readonly onOpen: (ref: ScopedThreadRef, draft?: string) => void;
  readonly onHover: (id: string | null) => void;
  /** Absent for a read-only viewer. */
  readonly onToggleLineup: ((id: string) => void) | null;
}

/**
 * Original's task card. It is memoized on plain values and knows nothing about tracing: the
 * path a hover lights up is drawn in a layer above the cards, so no card re-renders for it.
 */
export const PlusCard = memo(function PlusCard({
  rect,
  index,
  nesting,
  selected,
  lineup,
  lineupOpen,
  picking,
  lineupFull,
  commands,
  onPick,
  onOpen,
  onHover,
  onToggleLineup,
}: PlusCardProps) {
  const m = useMessages();
  const { node, x, y, width, height, subtasks, blockers } = rect;
  const done = taskBand(node) === "completed";
  const phase = taskPhase(node, blockers > 0);
  const state = cardStateOf(phase);
  const locked = state === "blocked" || state === "parked";
  const singleton = !index.incoming.has(node.id) && !index.outgoing.has(node.id);
  const owner = teammate(node, index);
  const kind = taskCardLabel(node, singleton, m);
  const leverage = leverageLabel(node, index, m);
  const doneTime = done ? focusTime(node.doneAt ?? node.updatedAt, true) : null;
  const factory = done ? null : linkedFactoryProgress(node, index);
  const cluster = taskDomain(node) === "factory" ? node.project?.trim() || null : null;
  const tone = clusterTone(cluster);
  const lever = node.kind === "lever";
  const goal = node.kind === "goal";
  const picked = selected === node.id;
  const inLineup = lineup === "in";
  const finished = subtasks.filter((s) => taskBand(s) === "completed").length;
  const status = taskStatusLabel(node, { phase, blockers }, m);
  const subtaskCount = subtasks.length ? `${finished} of ${subtasks.length} subtasks done` : null;
  // One quiet line under the title: what the task opens up, then what it is about.
  const preview = done || subtaskCount ? null : taskPreview(node);
  const detail = subtaskCount ?? (preview && preview !== cluster ? preview : null);
  // A teammate's chat is theirs. The inspector offers a separate one about the task.
  const chat = !owner && !!node.threadId;
  const iconOnly = width < 244 && chat;
  return (
    <div
      data-task-card={node.id}
      data-task-kind={node.kind}
      data-card-state={state}
      style={{ left: x, top: y, width, height }}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") onHover(node.id);
      }}
      onPointerLeave={() => onHover(null)}
      className={cn(
        // A card far off screen skips its own layout and paint until it scrolls near. Its frame
        // changes without a transition, so a hover is one repaint and never an animation.
        "group absolute overflow-hidden rounded-xl border border-border/85 bg-(--graph-card)/(--glass-opacity) text-foreground shadow-xs [--graph-card:var(--card)] [content-visibility:auto] hover:border-foreground/40 dark:[--graph-card:var(--surface-raised)] [html[data-theme-id]_&]:[--graph-card:var(--app-theme-surface-raised)]",
        // Three silhouettes: a lever is the heaviest frame, a goal the roundest, a task the plain one.
        lever && !done && "border-foreground/45 shadow-sm",
        goal && "rounded-3xl",
        stateFrame[state],
        owner && "border-dashed border-warning/70 bg-warning/10 hover:border-warning",
        picked && "border-info-foreground/75 ring-2 ring-info-foreground/20 ring-inset",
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
          node.mode === "ship" ? "Auto-ship" : null,
          cluster,
          inLineup ? "In lineup" : null,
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
        onClick={() => {
          onHover(null);
          onPick(node.id);
        }}
        className="absolute -inset-px cursor-pointer rounded-[inherit] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      />
      <div className="pointer-events-none relative flex h-full flex-col text-left">
        {/* Identity: the cluster tints the header, and a lever or goal names itself first. */}
        <div
          data-cluster-header={tone ?? undefined}
          className={cn(
            "flex shrink-0 items-center gap-1.5 text-xs font-semibold",
            done ? "h-6" : "h-7",
            goal ? "px-4" : "px-3.5",
            tone ? toneWash[tone] : "bg-foreground/[0.05] text-muted-foreground",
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
            <Priority level={node.effectivePriority} />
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
            aria-label={`Subtasks of ${node.title}`}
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
            goal ? "pr-2.5 pl-4" : "pl-3.5",
            stateStrip[state],
          )}
        >
          <Phase node={node} blockers={blockers} className="flex-1 text-xs" />
          {done || !lineup ? null : inLineup ? (
            onToggleLineup ? (
              <button
                type="button"
                data-in-lineup=""
                data-lineup-toggle="remove"
                aria-pressed
                aria-label={`${node.title} is in the lineup. Remove it.`}
                onClick={() => onToggleLineup(node.id)}
                className={cn(
                  stripButton,
                  "group/lineup gap-0.5 border-success/40 bg-success/10 pr-1 text-success-foreground hover:border-foreground/30 hover:bg-foreground/8 hover:text-foreground",
                )}
              >
                In lineup
                <XIcon aria-hidden className="size-3 opacity-55 group-hover/lineup:opacity-100" />
              </button>
            ) : (
              <span
                data-in-lineup=""
                className="shrink-0 rounded-md border border-success/40 bg-success/10 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-success-foreground"
              >
                In lineup
              </span>
            )
          ) : onToggleLineup ? (
            <button
              type="button"
              data-lineup-toggle="add"
              disabled={!lineupOpen}
              aria-label={lineupOpen ? `Add ${node.title} to the lineup` : lineupFull}
              onClick={() => onToggleLineup(node.id)}
              className={cn(
                stripButton,
                "gap-0.5 border-transparent pl-1.5 text-muted-foreground hover:border-foreground/30 hover:bg-foreground/8 hover:text-foreground",
                picking &&
                  lineupOpen &&
                  "border-info-foreground/50 bg-info-foreground/12 text-info-foreground",
              )}
            >
              <PlusIcon aria-hidden className="size-3.5" />
              {picking && lineupOpen ? "Lock in" : iconOnly ? null : "Lineup"}
            </button>
          ) : null}
          {chat ? (
            <button
              type="button"
              data-task-chat=""
              disabled={commands.busy}
              aria-label={`Open chat: ${node.title}`}
              onClick={() => {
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
              Chat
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
});
