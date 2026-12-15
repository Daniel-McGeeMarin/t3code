// oxlint-disable t3code/no-untranslated-copy -- Astra graph skin uses English copy.
import { PlusIcon, XIcon } from "lucide-react";
import { RosterStepper } from "../../sidebar/RosterStepper";
import { shortTitle, HintButton, Chat, linkedRow, Status, type Board } from "./Tasks";
import s from "./board.module.css";

export function Slots({
  board,
  picking,
  toggle,
}: {
  board: Board;
  picking: boolean;
  toggle: () => void;
}) {
  const { lineup, index, readOnly } = board;
  const { roster, members } = lineup;
  return (
    <section className={s.lineup} data-lineup-tray="" aria-label="Factory lineup">
      <div className={s.capacity}>
        <h2 data-graph-lineup="">
          Lineup{" "}
          <span>
            {roster.filled}/{roster.size}
          </span>
        </h2>
        {!readOnly && (
          <RosterStepper size={roster.size} onResize={(delta) => lineup.resize(delta, roster)} />
        )}
      </div>
      <ol className={s.slots}>
        {members.map(({ key, row }, i) => {
          const task = key.startsWith("node:") ? index.tasks.get(key.slice(5)) : undefined;
          const title = task
            ? shortTitle(task)
            : row?.kind === "task"
              ? row.landmark || row.title
              : (row?.thread.title ?? "Outside this graph");
          const thread = row?.kind === "thread" ? row.thread : null;
          return (
            <li key={key} data-lineup-slot="filled" {...(task ? linkedRow(board, task) : {})}>
              <HintButton
                type="button"
                className={s.slotPick}
                disabled={!task && !thread}
                aria-label={`Slot ${i + 1}: ${title}`}
                hint={task?.title ?? title}
                onClick={() => {
                  if (task) board.onPick(task.id);
                  else if (thread)
                    board.onOpenChat({ environmentId: thread.environmentId, threadId: thread.id });
                }}
              >
                <span className={s.number}>{String(i + 1).padStart(2, "0")}</span>
                {task ? (
                  <Status task={task} board={board} />
                ) : (
                  <span>{thread ? "Open chat" : "Task"}</span>
                )}
                <bdi>{title}</bdi>
              </HintButton>
              {task && <Chat task={task} board={board} />}
              {!readOnly && (
                <HintButton
                  type="button"
                  data-lineup-action="remove"
                  aria-label={`Remove ${title} from the lineup`}
                  className={s.clear}
                  hint="Remove from lineup"
                  onClick={() => lineup.remove(key)}
                >
                  <XIcon size={15} />
                </HintButton>
              )}
            </li>
          );
        })}
        {Array.from({ length: roster.size - members.length }, (_, i) => (
          <li key={i} data-lineup-slot="empty">
            <button
              type="button"
              disabled={readOnly}
              className={s.emptySlot}
              aria-pressed={picking}
              onClick={toggle}
            >
              {picking ? <XIcon size={16} /> : <PlusIcon size={16} />}
              {picking ? "Cancel selection" : "Fill slot " + (members.length + i + 1)}
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
