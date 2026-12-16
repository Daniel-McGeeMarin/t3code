// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { focusTime } from "@t3tools/client-runtime/state/focus";
import {
  landmark,
  linkedFactoryProgress,
  openBlockers,
  parentChat,
  taskKindLabel,
  teammate,
  type GraphIndex,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type ScopedThreadRef } from "@t3tools/contracts";
import {
  ArrowUpIcon,
  CheckIcon,
  CircleDashedIcon,
  CirclePauseIcon,
  FlameIcon,
  HandIcon,
  HourglassIcon,
  LockIcon,
  LockOpenIcon,
  MessageSquareIcon,
  MoonIcon,
  PlayIcon,
  PlusIcon,
  TargetIcon,
  TriangleAlertIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { memo, useState } from "react";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { ClusterDot } from "../GraphCanvas";
import { openTaskChat, ParentChatChoices, type GraphCommands } from "../GraphControls";
import { PipelineBlockingPill } from "../PipelineBlockingPill";
import css from "./fable.module.css";
import {
  cardFacts,
  cardWidth,
  linkedHeader,
  previewOf,
  priorityOf,
  rowLimit,
  taskSignal,
  type Signal,
  type TaskSignal,
  type TreeCard,
} from "./model";

/**
 * What every task surface needs to know about the board around it.
 * It holds nothing that changes with the pointer or the selection, so a card that is
 * neither picked nor unpicked skips the render.
 */
export interface CardContext {
  readonly index: GraphIndex;
  readonly commands: GraphCommands;
  readonly signals: ReadonlyMap<string, TaskSignal>;
  readonly subtasks: ReadonlyMap<string, readonly Task[]>;
  /** The slot each lineup member holds, counted from one. */
  readonly slots: ReadonlyMap<string, number>;
  /** Tasks that can take a lineup slot with one click. Empty for a read-only viewer. */
  readonly joinable: ReadonlySet<string>;
  readonly lineupOpen: boolean;
  /** An empty slot is waiting, so every task that can take it offers to. */
  readonly picking: boolean;
  readonly onPick: (id: string) => void;
  readonly onJoin: (task: Task) => void;
  /** Takes a task out of the lineup. Null for a read-only viewer. */
  readonly onLeave: ((task: Task) => void) | null;
  /** Starts an agent on a task that has no chat yet. */
  readonly onStart: (task: Task) => void;
  readonly onOpenChat: (ref: ScopedThreadRef, draft?: string) => void;
}

const fallbackSignal: TaskSignal = { signal: "ready", label: "Ready", detail: null, blockers: 0 };
const signalOf = (context: Pick<CardContext, "signals">, task: Task) =>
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

function ClusterTag({ name }: { name: string }) {
  return (
    <>
      <ClusterDot name={name} />
      <bdi>{name}</bdi>
    </>
  );
}

/** P0 is the loudest mark on a task, P1 is clear, and the rest stay quiet. */
export function Priority({ task }: { task: Task }) {
  const priority = priorityOf(task);
  return (
    <span className={css.priority} data-priority={priority} data-task-priority={priority}>
      {priority.toUpperCase()}
    </span>
  );
}

/**
 * The chat a task already has, or the agent it can start. Both carry their word:
 * a parked or settled chat resumes first, and a task that waits on others cannot start.
 */
function ChatButton({
  task,
  context,
  value,
}: {
  task: Task;
  context: CardContext;
  value: TaskSignal;
}) {
  // A teammate's chat is theirs. The inspector offers a separate one about the task.
  if (teammate(task, context.index)) return null;
  if (task.threadId)
    return (
      <button
        type="button"
        className={css.act}
        data-task-chat=""
        disabled={context.commands.busy}
        aria-label={`Open chat: ${task.title}`}
        onClick={() => void openTaskChat(task, context.commands, context.onOpenChat)}
      >
        <MessageSquareIcon aria-hidden />
        Chat
      </button>
    );
  if (
    context.commands.readOnly ||
    value.blockers > 0 ||
    value.signal === "done" ||
    value.signal === "parked"
  )
    return null;
  return (
    <button
      type="button"
      className={css.act}
      data-task-start=""
      disabled={context.commands.busy}
      aria-label={`Start an agent on ${task.title}`}
      onClick={() => context.onStart(task)}
    >
      <PlayIcon aria-hidden />
      Start
    </button>
  );
}

/** Whether a task holds a lineup slot, and the one click that changes it. */
function LineupButton({ task, context }: { task: Task; context: CardContext }) {
  const slot = context.slots.get(task.id);
  if (slot) {
    const leave = context.onLeave;
    if (!leave)
      return (
        <span className={css.slot} data-lineup-member="">
          In lineup
        </span>
      );
    return (
      <button
        type="button"
        className={css.act}
        data-tone="on"
        data-lineup-toggle="remove"
        aria-label={`In lineup slot ${slot}. Remove ${task.title} from the lineup.`}
        onClick={() => leave(task)}
      >
        In lineup
        <XIcon aria-hidden />
      </button>
    );
  }
  if (!context.joinable.has(task.id)) return null;
  const locking = context.picking && context.lineupOpen;
  return (
    <button
      type="button"
      className={css.act}
      data-tone={locking ? "lock" : undefined}
      data-lineup-toggle="add"
      disabled={!context.lineupOpen}
      aria-label={context.lineupOpen ? `Add ${task.title} to the lineup` : "The lineup is full"}
      onClick={() => context.onJoin(task)}
    >
      <PlusIcon aria-hidden />
      {locking ? "Lock in" : "Lineup"}
    </button>
  );
}

function NestedRow({
  task,
  context,
  picked,
  jump = false,
}: {
  task: Task;
  context: CardContext;
  picked: boolean;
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
      <span className={css.subMark} data-signal={value.signal}>
        <SignalMark
          signal={value.signal}
          waiting={value.signal === "blocked" && value.blockers === 0}
        />
      </span>
      <span className={css.subTitle} dir="auto">
        {landmark(task)}
      </span>
      <span className={css.subState}>{value.label}</span>
    </>
  );
  const props = {
    type: "button" as const,
    className: css.sub,
    "data-subtask": task.id,
    "data-selected": picked ? "" : undefined,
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
function NestedRows({
  task,
  context,
  selected,
}: {
  task: Task;
  context: CardContext;
  selected: string | null;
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
          picked={selected === item.id}
          jump={jump}
        />
      ))}
      {items.length > rowLimit ? (
        <button
          type="button"
          className={`${css.sub} ${css.subMore}`}
          onClick={() => context.onPick(task.id)}
        >
          <span className={css.subTitle}>{`+ ${items.length - rowLimit} more`}</span>
        </button>
      ) : null}
    </>
  );
  return (
    <>
      {subtasks.length ? (
        <div className={css.subs} data-task-subtasks={task.id}>
          {list(subtasks, false)}
        </div>
      ) : null}
      {linked ? (
        <div className={css.subs} data-linked-factory={task.id}>
          <div className={css.subsHead} style={{ height: linkedHeader }}>
            <span>Waits on Factory</span>
            <span>{`${linked.done}/${linked.total} done`}</span>
          </div>
          {list(linked.nodes, true)}
        </div>
      ) : null}
    </>
  );
}

const hasNested = (task: Task, context: CardContext) =>
  context.subtasks.has(task.id) || !!linkedFactoryProgress(task, context.index);

function surface(task: Task, context: CardContext, selected: string | null) {
  const value = signalOf(context, task);
  const slot = context.slots.get(task.id) ?? null;
  const picked = selected === task.id;
  const priority = priorityOf(task);
  return {
    value,
    frame: {
      "data-task-card": task.id,
      "data-trace-node": task.id,
      "data-task-kind": task.kind,
      "data-signal": value.signal,
      "data-priority": priority,
      "data-selected": picked ? "" : undefined,
    },
    hit: {
      type: "button" as const,
      className: css.hit,
      "data-task-node": task.id,
      "aria-pressed": picked,
      "aria-label": task.title,
      "aria-description": [
        priority.toUpperCase(),
        value.label,
        value.detail,
        slot ? `Lineup slot ${slot}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      onClick: () => context.onPick(task.id),
    },
  };
}

interface SurfaceProps {
  context: CardContext;
  /** The selected task when it is this one or a row inside it. Null for every other task. */
  selected: string | null;
}

/**
 * Everything a card says, in one fixed order: priority, cluster and status, the title, what
 * the task is about, its nested rows, then what it unlocks and its buttons.
 */
function CardFace({
  task,
  context,
  selected,
  value,
  lines,
  described,
  actions = true,
}: SurfaceProps & {
  task: Task;
  value: TaskSignal;
  /** A tree knows its line counts ahead of time. A card in a grid takes what it needs. */
  lines?: 1 | 2;
  described?: 0 | 1 | 2;
  actions?: boolean;
}) {
  const cluster = taskDomain(task) === "factory" ? task.project?.trim() || null : null;
  const preview = previewOf(task);
  const { leverage, note } = cardFacts(
    task,
    value,
    context.index,
    context.subtasks.get(task.id) ?? [],
  );
  return (
    <div className={css.cardBody}>
      <div className={css.cardTop}>
        <Priority task={task} />
        <PipelineBlockingPill task={task} />
        <span className={css.where}>
          <KindMark task={task} />
          {cluster ? <ClusterTag name={cluster} /> : <span>{taskKindLabel(task.kind)}</span>}
        </span>
        <SignalChip value={value} />
      </div>
      <span className={css.title} data-lines={lines} dir="auto">
        {landmark(task)}
      </span>
      {preview && described !== 0 ? (
        <p className={css.about} data-lines={described} data-task-about="" dir="auto">
          {preview}
        </p>
      ) : null}
      <NestedRows task={task} context={context} selected={selected} />
      {leverage || note || actions ? (
        <div className={css.cardEnd}>
          {leverage || note ? (
            <span className={css.facts}>
              {leverage ? (
                <span className={css.unlocks} data-task-leverage="">
                  <LockOpenIcon aria-hidden />
                  {leverage}
                </span>
              ) : null}
              {note ? (
                <span className={css.note} dir="auto">
                  {note}
                </span>
              ) : null}
            </span>
          ) : null}
          {actions ? (
            <span className={css.actions}>
              <LineupButton task={task} context={context} />
              <ChatButton task={task} context={context} value={value} />
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** A task that waits in a tree. Its place and size come from the layout, never from the DOM. */
export const TreeCardView = memo(function TreeCardView({
  card,
  context,
  selected,
}: SurfaceProps & { card: TreeCard }) {
  const { task } = card;
  const { value, frame, hit } = surface(task, context, selected);
  return (
    <div
      className={css.card}
      {...frame}
      data-teammate={teammate(task, context.index) ? "" : undefined}
      style={{ left: card.x, top: card.y, width: cardWidth, height: card.height }}
    >
      <button {...hit} />
      <CardFace
        task={task}
        context={context}
        selected={selected}
        value={value}
        lines={card.lines}
        described={card.described}
        actions={card.actions}
      />
    </div>
  );
});

/**
 * A task from Now at the head of what waits on it. The card itself is drawn once, in Now,
 * so this is a slim handle: it lights with the trace and opens the task.
 */
export const TreeAnchor = memo(function TreeAnchor({
  card,
  context,
}: {
  card: TreeCard;
  context: CardContext;
}) {
  const { task } = card;
  const value = signalOf(context, task);
  return (
    <button
      type="button"
      className={css.anchor}
      data-fable-anchor={task.id}
      data-trace-node={task.id}
      data-signal={value.signal}
      style={{ left: card.x, top: card.y, width: cardWidth, height: card.height }}
      aria-label={`${task.title}, in Now. ${value.label}. Open it.`}
      onClick={() => context.onPick(task.id)}
    >
      <ArrowUpIcon aria-hidden />
      <Priority task={task} />
      <span dir="auto">{landmark(task)}</span>
      <span className={css.subMark} data-signal={value.signal}>
        <SignalMark
          signal={value.signal}
          waiting={value.signal === "blocked" && value.blockers === 0}
        />
      </span>
    </button>
  );
});

/** A task in a grid: the same card, as tall as its content and its row. */
export const FlowCard = memo(function FlowCard({
  task,
  context,
  selected,
}: SurfaceProps & { task: Task }) {
  const { value, frame, hit } = surface(task, context, selected);
  return (
    <div
      className={css.card}
      {...frame}
      data-flow=""
      data-teammate={teammate(task, context.index) ? "" : undefined}
    >
      <button {...hit} />
      <CardFace task={task} context={context} selected={selected} value={value} />
    </div>
  );
});

/** A parked task: one line, with its nested rows beneath. */
export const TaskRow = memo(function TaskRow({
  task,
  context,
  selected,
}: SurfaceProps & { task: Task }) {
  const { value, frame, hit } = surface(task, context, selected);
  const cluster = taskDomain(task) === "factory" ? task.project?.trim() || null : null;
  return (
    <div className={css.row} {...frame}>
      <button {...hit} />
      <div className={css.rowLine}>
        <Priority task={task} />
        <PipelineBlockingPill task={task} />
        <span className={css.rowTitle} dir="auto">
          <KindMark task={task} />
          {landmark(task)}
        </span>
        <span className={css.rowEnd}>
          {cluster ? (
            <span className={css.where}>
              <ClusterTag name={cluster} />
            </span>
          ) : null}
          <SignalChip value={value} />
          <LineupButton task={task} context={context} />
          <ChatButton task={task} context={context} value={value} />
        </span>
      </div>
      {hasNested(task, context) ? (
        <div className={css.rowNested}>
          <NestedRows task={task} context={context} selected={selected} />
        </div>
      ) : null}
    </div>
  );
});

const finishedAt = (task: Task) => focusTime(task.doneAt ?? task.updatedAt, true);

/** A finished task in the opened completed list: what it was, when it landed, and its chat. */
export const DoneRow = memo(function DoneRow({
  task,
  context,
  selected,
}: SurfaceProps & { task: Task }) {
  const { value, frame, hit } = surface(task, context, selected);
  const cluster = taskDomain(task) === "factory" ? task.project?.trim() || null : null;
  return (
    <div className={css.row} {...frame} data-signal="done" data-priority={undefined}>
      <button {...hit} />
      <div className={css.rowLine}>
        <span className={css.subMark} data-signal="done">
          <CheckIcon aria-hidden />
        </span>
        <span className={css.rowTitle} dir="auto">
          {landmark(task)}
        </span>
        <span className={css.rowEnd}>
          {cluster ? (
            <span className={css.where}>
              <ClusterTag name={cluster} />
            </span>
          ) : null}
          <span className={css.detail}>{finishedAt(task)}</span>
          <ChatButton task={task} context={context} value={value} />
        </span>
      </div>
    </div>
  );
});

/** A finished task on the one-line strip above Now. It lights when a task below was built on it. */
export function DoneChip({ task, context }: { task: Task; context: CardContext }) {
  return (
    <button
      type="button"
      className={css.doneChip}
      data-fable-done={task.id}
      data-trace-node={task.id}
      aria-label={`Completed ${finishedAt(task)}: ${task.title}. Open it.`}
      onClick={() => context.onPick(task.id)}
    >
      <CheckIcon aria-hidden />
      <span dir="auto">{landmark(task)}</span>
    </button>
  );
}
