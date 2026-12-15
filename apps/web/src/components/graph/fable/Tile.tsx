// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { focusTime } from "@t3tools/client-runtime/state/focus";
import {
  clusterTone,
  landmark,
  leverageLabel,
  linkedFactoryProgress,
  openBlockers,
  parentChat,
  teammate,
  type GraphIndex,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type ScopedThreadRef } from "@t3tools/contracts";
import {
  CheckIcon,
  CircleDashedIcon,
  CirclePauseIcon,
  FlameIcon,
  HandIcon,
  HourglassIcon,
  LockIcon,
  MessageSquareIcon,
  MoonIcon,
  PlusIcon,
  TargetIcon,
  TriangleAlertIcon,
  ZapIcon,
} from "lucide-react";
import { useState, type CSSProperties } from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { openTaskChat, ParentChatChoices, type GraphCommands } from "../GraphControls";
import css from "./fable.module.css";
import {
  fitText,
  linkedHeader,
  rowLimit,
  taskSignal,
  textWidth,
  tileTitle,
  type Signal,
  type Station,
  type TaskSignal,
} from "./model";

export type Spot = "focus" | "up" | "down" | "dim" | null;

/** What every task surface needs to know about the board around it. */
export interface TileContext {
  readonly index: GraphIndex;
  readonly commands: GraphCommands;
  readonly signals: ReadonlyMap<string, TaskSignal>;
  readonly subtasks: ReadonlyMap<string, readonly Task[]>;
  readonly selected: string | null;
  readonly spot: (id: string) => Spot;
  /** The slot a task holds in the Factory lineup, counted from one. */
  readonly slotOf: (id: string) => number | null;
  /** One click on a task's lineup control. Null when the task can never join the lineup. */
  readonly lineupOf: (task: Task) => TileLineup | null;
  readonly onPick: (id: string) => void;
  readonly onHover: (id: string | null) => void;
  readonly onOpenChat: (ref: ScopedThreadRef, draft?: string) => void;
}
export interface TileLineup {
  readonly state: "in" | "off";
  readonly open: boolean;
  /** An empty slot is waiting, so every task that can take it offers to. */
  readonly picking: boolean;
  readonly toggle?: () => void;
}

const fallbackSignal: TaskSignal = { signal: "ready", label: "Ready", detail: null, blockers: 0 };
export const signalOf = (context: Pick<TileContext, "signals">, task: Task) =>
  context.signals.get(task.id) ?? fallbackSignal;

export function SignalMark({ signal, waiting = false }: { signal: Signal; waiting?: boolean }) {
  switch (signal) {
    case "needs":
      return <HandIcon aria-hidden />;
    case "failed":
      return <TriangleAlertIcon aria-hidden />;
    case "working":
      return <span aria-hidden className={css.pulse} />;
    case "blocked":
      return waiting ? <HourglassIcon aria-hidden /> : <LockIcon aria-hidden />;
    case "idle":
      return <CirclePauseIcon aria-hidden />;
    case "ready":
      return <CircleDashedIcon aria-hidden />;
    case "done":
      return <CheckIcon aria-hidden />;
    case "parked":
      return <MoonIcon aria-hidden />;
  }
}

/** A status in color, mark and words. Never a mark alone. */
export function SignalChip({ value }: { value: TaskSignal }) {
  return (
    <span className={css.chip} data-signal={value.signal} data-task-signal={value.signal}>
      <SignalMark
        signal={value.signal}
        waiting={value.signal === "blocked" && value.blockers === 0}
      />
      {value.label}
    </span>
  );
}

/** The mark that says what a task is before its title is read. */
export function KindMark({ task }: { task: Task }) {
  if (task.kind === "lever")
    return (
      <>
        <ZapIcon aria-hidden fill="currentColor" />
        <span className="sr-only">Core lever: </span>
      </>
    );
  if (task.kind === "goal")
    return (
      <>
        <TargetIcon aria-hidden />
        <span className="sr-only">Goal: </span>
      </>
    );
  if (task.kind === "incident")
    return (
      <>
        <FlameIcon aria-hidden />
        <span className="sr-only">Incident: </span>
      </>
    );
  return null;
}

export function ClusterTag({ name }: { name: string }) {
  return (
    <>
      <span aria-hidden className={css.toneDot} data-tone={clusterTone(name) ?? undefined} />
      <bdi>{name}</bdi>
    </>
  );
}

export function Priority({ task }: { task: Task }) {
  const priority = task.effectivePriority.toLowerCase();
  return (
    <span className={css.priority} data-priority={priority}>
      {priority.toUpperCase()}
    </span>
  );
}

/** One click to the chat a task already has. A parked or settled chat resumes first. */
export function ChatButton({ task, context }: { task: Task; context: TileContext }) {
  // A teammate's chat is theirs. The inspector offers a separate one about the task.
  if (!task.threadId || teammate(task, context.index)) return null;
  return (
    <button
      type="button"
      className={css.act}
      data-task-chat=""
      disabled={context.commands.busy}
      aria-label={`Open chat: ${task.title}`}
      onClick={(event) => {
        event.stopPropagation();
        context.onHover(null);
        void openTaskChat(task, context.commands, context.onOpenChat);
      }}
    >
      <MessageSquareIcon aria-hidden />
      Chat
    </button>
  );
}

export function LineupButton({
  task,
  context,
  label = true,
}: {
  task: Task;
  context: TileContext;
  /** A narrow tile shows the plus alone until a slot is being filled. */
  label?: boolean;
}) {
  const lineup = context.lineupOf(task);
  if (!lineup?.toggle || lineup.state === "in") return null;
  const locking = lineup.picking && lineup.open;
  return (
    <button
      type="button"
      className={`${css.act} ${locking ? "" : css.reveal}`}
      data-tone={locking ? "lock" : "quiet"}
      data-lineup-toggle="add"
      disabled={!lineup.open}
      aria-label={lineup.open ? `Add ${task.title} to the lineup` : "The lineup is full"}
      onClick={(event) => {
        event.stopPropagation();
        lineup.toggle?.();
      }}
    >
      <PlusIcon aria-hidden />
      {locking ? "Lock in" : label ? "Lineup" : null}
    </button>
  );
}

function NestedRow({
  task,
  context,
  jump = false,
  width,
}: {
  task: Task;
  context: TileContext;
  /** The tile's width, where a row is one fixed line. A ledger row wraps instead. */
  width?: number;
  /** A Factory task listed under a personal goal: selecting it switches worlds. */
  jump?: boolean;
}) {
  const [open, setOpen] = useState(false);
  // A Factory task under a personal goal is not on this board, so its status is read directly.
  const value =
    context.signals.get(task.id) ?? taskSignal(task, openBlockers(task, context.index).length);
  const parent = jump || context.commands.readOnly ? null : parentChat(task, context.index);
  const content = (
    <>
      <span className={css.rowMark} data-signal={value.signal}>
        <SignalMark
          signal={value.signal}
          waiting={value.signal === "blocked" && value.blockers === 0}
        />
      </span>
      <span className={css.rowTitle} dir="auto">
        {width
          ? fitText(landmark(task), width - 54 - textWidth(value.label, 12), 12.5)
          : landmark(task)}
      </span>
      <span className={css.rowState}>{value.label}</span>
    </>
  );
  const props = {
    type: "button" as const,
    className: css.row,
    "data-subtask": task.id,
    "data-selected": context.selected === task.id ? "" : undefined,
    "aria-label": `${task.title}. ${value.label}`,
  };
  if (!parent)
    return (
      <button {...props} onClick={() => context.onPick(task.id)}>
        {content}
      </button>
    );
  // An unstarted subtask of a task with a chat: hand it to that chat, or start its own agent.
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<button {...props} />}>{content}</PopoverTrigger>
      <PopoverPopup align="start" width="md" padding="compact" aria-label={`Start ${task.title}`}>
        <div className="flex min-w-0 flex-col gap-1.5">
          <p dir="auto" className="truncate px-2 text-xs font-medium text-muted-foreground">
            {landmark(task)}
          </p>
          <ParentChatChoices
            subtask={task}
            parent={parent}
            commands={context.commands}
            onOpen={context.onOpenChat}
            onDone={() => setOpen(false)}
          />
          <button
            type="button"
            className="rounded-md px-2 py-1.5 text-left text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={() => {
              setOpen(false);
              context.onPick(task.id);
            }}
          >
            Open details
          </button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

/** The rows inside a task: its own subtasks, and the Factory work a personal goal waits on. */
export function NestedRows({
  task,
  context,
  width,
}: {
  task: Task;
  context: TileContext;
  width?: number;
}) {
  const subtasks = context.subtasks.get(task.id) ?? [];
  const linked = linkedFactoryProgress(task, context.index);
  if (!subtasks.length && !linked) return null;
  const list = (items: readonly Task[], jump: boolean) => (
    <>
      {items.slice(0, rowLimit).map((item) => (
        <NestedRow
          key={item.id}
          task={item}
          context={context}
          jump={jump}
          {...(width ? { width } : {})}
        />
      ))}
      {items.length > rowLimit ? (
        <button
          type="button"
          className={`${css.row} ${css.rowMore}`}
          onClick={() => context.onPick(task.id)}
        >
          <span className={css.rowTitle}>{`+ ${items.length - rowLimit} more`}</span>
        </button>
      ) : null}
    </>
  );
  return (
    <>
      {subtasks.length ? (
        <div className={css.rows} data-task-subtasks={task.id}>
          {list(subtasks, false)}
        </div>
      ) : null}
      {linked ? (
        <div className={css.rows} data-linked-factory={task.id}>
          <div className={css.rowsHead} style={{ height: linkedHeader }}>
            <span>Waits on Factory</span>
            <span>{`${linked.done}/${linked.total} done`}</span>
          </div>
          {list(linked.nodes, true)}
        </div>
      ) : null}
    </>
  );
}

function tileState(task: Task, context: TileContext) {
  const value = signalOf(context, task);
  const slot = context.slotOf(task.id);
  const picked = context.selected === task.id;
  return {
    value,
    slot,
    picked,
    owner: teammate(task, context.index),
    hover: {
      onPointerEnter: (event: React.PointerEvent) => {
        if (event.pointerType !== "touch") context.onHover(task.id);
      },
      onPointerLeave: () => context.onHover(null),
    },
    hit: {
      type: "button" as const,
      className: css.hit,
      "data-task-node": task.id,
      "aria-pressed": picked,
      "aria-label": task.title,
      "aria-description": [
        value.label,
        value.detail,
        task.effectivePriority.toUpperCase(),
        slot ? `Lineup slot ${slot}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      onFocus: (event: React.FocusEvent<HTMLButtonElement>) => {
        if (event.currentTarget.matches(":focus-visible")) context.onHover(task.id);
      },
      onBlur: () => context.onHover(null),
      onClick: () => {
        context.onHover(null);
        context.onPick(task.id);
      },
    },
  };
}

/** A station on a dependency chain. */
export function Tile({ station, context }: { station: Station; context: TileContext }) {
  const { task } = station;
  const { value, slot, picked, owner, hover, hit } = tileState(task, context);
  const style: CSSProperties = {
    left: station.x,
    top: station.y,
    width: station.width,
    height: station.height,
  };
  const cluster = taskDomain(task) === "factory" ? task.project?.trim() || null : null;
  const leverage = leverageLabel(task, context.index);
  // The detail word shows only when it fits whole beside the status and the leverage.
  const said = owner ?? value.detail;
  const room =
    station.width - 64 - textWidth(value.label, 12) - (leverage ? textWidth(leverage, 12) + 6 : 0);
  const detail = said && textWidth(said, 12) <= room ? said : null;
  return (
    <div
      className={css.tile}
      data-task-card={task.id}
      data-task-kind={task.kind}
      data-signal={value.signal}
      data-spot={context.spot(task.id) ?? undefined}
      data-selected={picked ? "" : undefined}
      data-lineup={slot ? "" : undefined}
      data-teammate={owner ? "" : undefined}
      style={style}
      {...hover}
    >
      <button {...hit} />
      {slot ? <span className={css.slotTab}>{`Slot ${slot}`}</span> : null}
      <div className={css.tileBody}>
        <div className={css.tileTop}>
          <SignalChip value={value} />
          <span className={`${css.detail} ${css.grow}`}>{detail}</span>
          {leverage ? (
            <span className={css.leverage} data-task-leverage="">
              {leverage}
            </span>
          ) : null}
        </div>
        <span className={css.title} data-lines={station.lines} dir="auto">
          <KindMark task={task} />
          {station.title}
        </span>
        <div className={css.meta}>
          <Priority task={task} />
          {cluster ? (
            <span className={css.cluster}>
              <ClusterTag name={cluster} />
            </span>
          ) : null}
          <span className={css.grow} />
          <LineupButton task={task} context={context} label={station.width >= 232} />
          <ChatButton task={task} context={context} />
        </div>
        <NestedRows task={task} context={context} width={station.width} />
      </div>
    </div>
  );
}

/** A task with no open dependencies: one ledger line, with its nested rows beneath. */
export function Strip({ task, context }: { task: Task; context: TileContext }) {
  const { value, slot, picked, hover, hit } = tileState(task, context);
  const leverage = value.signal === "done" ? null : leverageLabel(task, context.index);
  return (
    <div
      className={css.strip}
      data-task-card={task.id}
      data-task-kind={task.kind}
      data-signal={value.signal}
      data-spot={context.spot(task.id) ?? undefined}
      data-selected={picked ? "" : undefined}
      {...hover}
    >
      <button {...hit} />
      <div className={css.stripLine}>
        <SignalChip value={value} />
        <Priority task={task} />
        <span className={css.stripTitle} dir="auto">
          <KindMark task={task} />
          {tileTitle(task, 84)}
        </span>
        <span className={css.stripEnd}>
          {leverage ? <span className={css.leverage}>{leverage}</span> : null}
          {slot ? <span className={css.slotPill}>{`Slot ${slot}`}</span> : null}
          <LineupButton task={task} context={context} />
          <ChatButton task={task} context={context} />
        </span>
      </div>
      {context.subtasks.has(task.id) || linkedFactoryProgress(task, context.index) ? (
        <div className={css.stripRows}>
          <NestedRows task={task} context={context} />
        </div>
      ) : null}
    </div>
  );
}

/** A finished task on the completed shelf: what it was, when it landed, and its chat. */
export function DoneRow({ task, context }: { task: Task; context: TileContext }) {
  const { picked, hover, hit } = tileState(task, context);
  const cluster = task.project?.trim() || null;
  return (
    <div
      className={css.strip}
      data-task-card={task.id}
      data-signal="done"
      data-spot={context.spot(task.id) ?? undefined}
      data-selected={picked ? "" : undefined}
      {...hover}
    >
      <button {...hit} />
      <div className={css.doneLine}>
        <span className={css.rowMark} data-signal="done">
          <CheckIcon aria-hidden />
        </span>
        <span className={css.stripTitle} dir="auto">
          {tileTitle(task, 84)}
        </span>
        <span className={css.stripEnd}>
          {cluster ? (
            <span className={css.cluster}>
              <ClusterTag name={cluster} />
            </span>
          ) : null}
          <span>{finishedAt(task)}</span>
          <ChatButton task={task} context={context} />
        </span>
      </div>
    </div>
  );
}

export const finishedAt = (task: Task) => focusTime(task.doneAt ?? task.updatedAt, true);
