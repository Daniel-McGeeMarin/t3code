// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { lineupAttentionState, type FocusRow } from "@t3tools/client-runtime/state/focus";
import {
  landmark,
  openBlockers,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { CheckIcon, MessageSquareIcon, PlusIcon, XIcon } from "lucide-react";
import type { useFactoryLineup } from "../../../hooks/useFactoryRoster";
import { RosterStepper } from "../../sidebar/RosterStepper";
import css from "./fable.module.css";
import { clip, taskSignal, tileTitle, type Board, type TaskSignal } from "./model";
import {
  ChatButton,
  ClusterTag,
  KindMark,
  Priority,
  SignalChip,
  signalOf,
  type TileContext,
} from "./Tile";

const nodeOf = (key: string, context: TileContext) =>
  key.startsWith("node:") ? context.index.tasks.get(key.slice("node:".length)) : undefined;

/** A lineup member that is a chat without a task on this graph. */
function rowSignal(row: FocusRow): TaskSignal {
  const make = (signal: TaskSignal["signal"], label: string): TaskSignal => ({
    signal,
    label,
    detail: null,
    blockers: 0,
  });
  switch (lineupAttentionState(row)) {
    case "needs_you":
      return make("needs", "Needs you");
    case "agent_busy":
      return make("working", "Working");
    case "your_turn":
      return make("idle", "Your turn");
    case "unstarted":
      return make("ready", "Ready");
  }
}

function Bay({
  slot,
  memberKey,
  row,
  task,
  nesting,
  context,
  onRemove,
}: {
  slot: number;
  memberKey: string;
  row: FocusRow | undefined;
  task: Task | undefined;
  nesting: TaskNesting;
  context: TileContext;
  onRemove: (() => void) | null;
}) {
  const value = task
    ? (context.signals.get(task.id) ??
      taskSignal(task, openBlockers(task, context.index, nesting).length))
    : row
      ? rowSignal(row)
      : null;
  const title = task
    ? tileTitle(task, 44)
    : row?.kind === "task"
      ? clip(row.landmark?.trim() || row.title, 44)
      : row
        ? clip(row.thread.title, 44)
        : `Slot ${slot}`;
  const cluster = task?.project?.trim();
  const picked = !!task && context.selected === task.id;
  return (
    <li
      className={css.bay}
      data-lineup-slot="filled"
      data-lineup-key={memberKey}
      data-signal={value?.signal}
      data-spot={task ? (context.spot(task.id) ?? undefined) : undefined}
      data-selected={picked ? "" : undefined}
      onPointerEnter={(event) => {
        if (task && event.pointerType !== "touch") context.onHover(task.id);
      }}
      onPointerLeave={() => context.onHover(null)}
    >
      <button
        type="button"
        className={css.hit}
        disabled={!task}
        aria-pressed={picked}
        aria-label={`Slot ${slot}: ${task?.title ?? title}`}
        onClick={() => {
          context.onHover(null);
          if (task) context.onPick(task.id);
        }}
      />
      <div className={css.bayTop}>
        <span className={css.slotNo} aria-hidden>
          {slot}
        </span>
        {value ? <SignalChip value={value} /> : null}
        <span className={`${css.detail} ${css.grow}`}>{value?.detail}</span>
      </div>
      <span className={css.bayTitle} dir="auto">
        {task ? <KindMark task={task} /> : null}
        {title}
      </span>
      <span className={css.bayMeta}>
        {task ? <Priority task={task} /> : null}
        {cluster ? (
          <span className={css.cluster}>
            <ClusterTag name={cluster} />
          </span>
        ) : null}
        <span className={css.grow} />
        {task ? (
          <ChatButton task={task} context={context} />
        ) : row?.kind === "thread" ? (
          <button
            type="button"
            className={css.act}
            aria-label={`Open chat: ${title}`}
            onClick={() =>
              context.onOpenChat({
                environmentId: row.thread.environmentId,
                threadId: row.thread.id,
              })
            }
          >
            <MessageSquareIcon aria-hidden />
            Chat
          </button>
        ) : null}
      </span>
      {onRemove ? (
        <button
          type="button"
          className={`${css.bayRemove} ${css.reveal}`}
          data-lineup-action="remove"
          aria-label={`Remove ${title} from the lineup`}
          onClick={onRemove}
        >
          <XIcon aria-hidden />
        </button>
      ) : null}
    </li>
  );
}

/**
 * The two questions asked first: what is waiting on me, and what holds the lineup.
 * The lineup belongs to the Factory, so Personal shows only what needs its owner.
 */
export function Deck({
  board,
  nesting,
  context,
  lineup,
  showLineup,
  readOnly,
  picking,
  onPicking,
}: {
  board: Board;
  nesting: TaskNesting;
  context: TileContext;
  lineup: ReturnType<typeof useFactoryLineup>;
  showLineup: boolean;
  readOnly: boolean;
  picking: boolean;
  onPicking: (picking: boolean) => void;
}) {
  const { roster, members } = lineup;
  const open = Math.max(0, roster.size - members.length);
  const attention = board.attention;
  if (!showLineup && !attention.length) return null;
  return (
    <div className={css.deck} data-solo={showLineup ? undefined : ""} data-fable-deck="">
      <section aria-label="Needs you" data-needs-you="">
        <h2 className={css.deckHead}>
          <span className={css.deckCount} data-clear={attention.length ? undefined : ""}>
            {attention.length ? attention.length : <CheckIcon aria-hidden className="size-3.5" />}
          </span>
          <strong>Needs you</strong>
          {attention.length ? <span>most urgent first</span> : null}
        </h2>
        {attention.length ? (
          <ul className={css.queue}>
            {attention.map((task) => {
              const value = signalOf(context, task);
              const slot = context.slotOf(task.id);
              return (
                <li
                  key={task.id}
                  className={css.queueRow}
                  data-signal={value.signal}
                  data-spot={context.spot(task.id) ?? undefined}
                  data-selected={context.selected === task.id ? "" : undefined}
                  onPointerEnter={(event) => {
                    if (event.pointerType !== "touch") context.onHover(task.id);
                  }}
                  onPointerLeave={() => context.onHover(null)}
                >
                  <button
                    type="button"
                    className={css.hit}
                    aria-label={`${value.detail ?? value.label}: ${task.title}`}
                    onClick={() => {
                      context.onHover(null);
                      context.onPick(task.id);
                    }}
                  />
                  <span className={css.queueKind}>
                    {value.signal === "failed" ? "Failed" : (value.detail ?? "Review")}
                  </span>
                  {slot ? (
                    <span className={css.slotNo} aria-label={`Lineup slot ${slot}`}>
                      {slot}
                    </span>
                  ) : null}
                  <span className={css.queueTitle} dir="auto">
                    {landmark(task)}
                  </span>
                  <ChatButton task={task} context={context} />
                </li>
              );
            })}
          </ul>
        ) : (
          <p className={css.queue} data-clear="">
            All clear. Nothing is waiting on you.
          </p>
        )}
      </section>
      {showLineup ? (
        <section aria-label="Factory lineup" data-lineup-tray="">
          <h2 className={css.deckHead}>
            <strong>Lineup</strong>
            <span data-graph-lineup="">{`${roster.filled} of ${roster.size} slots filled`}</span>
            {readOnly ? null : (
              <RosterStepper
                size={roster.size}
                onResize={(delta) => lineup.resize(delta, lineup.roster)}
              />
            )}
            {!readOnly && roster.emptySlots > 0 ? (
              <button
                type="button"
                className={css.act}
                data-tone="quiet"
                onClick={() => {
                  onPicking(false);
                  lineup.fill();
                }}
              >
                Auto-fill
              </button>
            ) : null}
          </h2>
          <ol className={css.bays}>
            {members.map(({ key, row }, at) => (
              <Bay
                key={key}
                slot={at + 1}
                memberKey={key}
                row={row}
                task={nodeOf(key, context)}
                nesting={nesting}
                context={context}
                onRemove={readOnly ? null : () => lineup.remove(key)}
              />
            ))}
            {Array.from({ length: open }, (_, at) => (
              <li key={"empty" + at} data-lineup-slot="empty">
                <button
                  type="button"
                  className={css.bayEmpty}
                  style={{ width: "100%" }}
                  disabled={readOnly}
                  aria-pressed={picking}
                  aria-label={`Empty slot ${members.length + at + 1}. Pick a task to fill it.`}
                  onClick={() => onPicking(!picking)}
                >
                  <span className="inline-flex items-center gap-1">
                    <PlusIcon aria-hidden className="size-3.5" />
                    {picking ? "Choose a task below" : `Slot ${members.length + at + 1} is open`}
                  </span>
                  <small>{picking ? "Click again to cancel" : "Pick a task to lock in"}</small>
                </button>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}
