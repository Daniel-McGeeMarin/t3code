// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { lineupAttentionState, type FocusRow } from "@t3tools/client-runtime/state/focus";
import { landmark, openBlockers, type Task } from "@t3tools/client-runtime/state/task-graph";
import { HandIcon, MessageSquareIcon, PlusIcon, XIcon } from "lucide-react";
import type { useFactoryLineup } from "../../../hooks/useFactoryRoster";
import { RosterStepper } from "../../sidebar/RosterStepper";
import { openTaskChat } from "../GraphControls";
import css from "./fable.module.css";
import { SignalMark, type CardContext } from "./Card";
import { taskSignal, type Signal } from "./model";

const nodeOf = (key: string, context: CardContext) =>
  key.startsWith("node:") ? context.index.tasks.get(key.slice("node:".length)) : undefined;

/** A lineup member that is a chat without a task on this graph. */
function rowSignal(row: FocusRow): { signal: Signal; label: string } {
  switch (lineupAttentionState(row)) {
    case "needs_you":
      return { signal: "needs", label: "Needs you" };
    case "agent_busy":
      return { signal: "working", label: "Working" };
    case "your_turn":
      return { signal: "idle", label: "Your turn" };
    case "unstarted":
      return { signal: "ready", label: "Ready" };
  }
}

function Seat({
  slot,
  memberKey,
  row,
  task,
  context,
  picked,
  onRemove,
}: {
  slot: number;
  memberKey: string;
  row: FocusRow | undefined;
  task: Task | undefined;
  context: CardContext;
  picked: boolean;
  onRemove: (() => void) | null;
}) {
  const value = task
    ? (context.signals.get(task.id) ?? taskSignal(task, openBlockers(task, context.index).length))
    : row
      ? rowSignal(row)
      : null;
  const title = task
    ? landmark(task)
    : row?.kind === "task"
      ? row.landmark?.trim() || row.title
      : (row?.thread.title ?? `Slot ${slot}`);
  const chat =
    task?.threadId || row?.kind === "thread"
      ? () => {
          if (task) void openTaskChat(task, context.commands, context.onOpenChat);
          else if (row?.kind === "thread")
            context.onOpenChat({
              environmentId: row.thread.environmentId,
              threadId: row.thread.id,
            });
        }
      : null;
  return (
    <li
      className={css.seat}
      data-lineup-slot="filled"
      data-lineup-key={memberKey}
      data-trace-node={task?.id}
      data-signal={value?.signal}
      data-selected={picked ? "" : undefined}
    >
      <button
        type="button"
        className={css.seatMain}
        disabled={!task}
        aria-pressed={picked}
        aria-label={`Slot ${slot}: ${title}${value ? `. ${value.label}` : ""}`}
        onClick={() => task && context.onPick(task.id)}
      >
        <span className={css.seatNo} aria-hidden>
          {slot}
        </span>
        {value ? (
          <span className={css.subMark} data-signal={value.signal}>
            <SignalMark signal={value.signal} />
          </span>
        ) : null}
        <span className={css.seatTitle} dir="auto">
          {title}
        </span>
      </button>
      {chat ? (
        <button
          type="button"
          className={css.seatAct}
          data-task-chat=""
          disabled={context.commands.busy}
          aria-label={`Open chat: ${title}`}
          onClick={chat}
        >
          <MessageSquareIcon aria-hidden />
        </button>
      ) : null}
      {onRemove ? (
        <button
          type="button"
          className={css.seatRemove}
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
 * One quiet row above the board: who holds the lineup, and how much is waiting on you.
 * The lineup belongs to the Factory, so Personal shows only what needs its owner.
 */
export function LineupStrip({
  context,
  lineup,
  attention,
  selected,
  showLineup,
  readOnly,
  onPicking,
  onNextAttention,
}: {
  context: CardContext;
  lineup: ReturnType<typeof useFactoryLineup>;
  /** How many tasks wait on their owner. */
  attention: number;
  selected: string | null;
  showLineup: boolean;
  readOnly: boolean;
  onPicking: (picking: boolean) => void;
  onNextAttention: () => void;
}) {
  const { roster, members } = lineup;
  const open = Math.max(0, roster.size - members.length);
  const picking = context.picking && context.lineupOpen;
  if (!showLineup && !attention) return null;
  return (
    <div className={css.strip} data-fable-strip="">
      {showLineup ? (
        <div
          className={css.stripLineup}
          role="group"
          aria-label="Factory lineup"
          data-lineup-tray=""
        >
          <span className={css.stripLabel}>
            <span data-graph-lineup="">{`Lineup ${roster.filled}/${roster.size}`}</span>
            {readOnly ? null : (
              <RosterStepper
                size={roster.size}
                onResize={(delta) => lineup.resize(delta, lineup.roster)}
              />
            )}
          </span>
          <ol className={css.seats}>
            {members.map(({ key, row }, at) => {
              const task = nodeOf(key, context);
              return (
                <Seat
                  key={key}
                  slot={at + 1}
                  memberKey={key}
                  row={row}
                  task={task}
                  context={context}
                  picked={!!task && selected === task.id}
                  onRemove={readOnly ? null : () => lineup.remove(key)}
                />
              );
            })}
            {Array.from({ length: open }, (_, at) => (
              <li key={"empty" + at} data-lineup-slot="empty">
                <button
                  type="button"
                  className={css.seatEmpty}
                  disabled={readOnly}
                  aria-pressed={picking}
                  aria-label={`Empty slot ${members.length + at + 1}. Pick a task to fill it.`}
                  onClick={() => onPicking(!picking)}
                >
                  <PlusIcon aria-hidden />
                  {picking ? "Pick a task below" : "Empty slot"}
                </button>
              </li>
            ))}
          </ol>
        </div>
      ) : (
        <span className={css.grow} />
      )}
      {attention ? (
        <button
          type="button"
          className={css.attention}
          data-needs-you=""
          aria-label={`${attention} need you. Open the next one.`}
          onClick={onNextAttention}
        >
          <HandIcon aria-hidden />
          <b>{attention}</b>
          <span>{attention === 1 ? "needs you" : "need you"}</span>
        </button>
      ) : null}
    </div>
  );
}
