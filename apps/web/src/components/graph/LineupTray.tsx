import { type FocusRow } from "@t3tools/client-runtime/state/focus";
import {
  landmark,
  openBlockers,
  type GraphIndex,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { T, useGT } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import type { useFactoryLineup } from "../../hooks/useFactoryRoster";
import { cn } from "../../lib/utils";
import { RosterStepper } from "../sidebar/RosterStepper";
import { ClusterDot, Phase } from "./GraphCanvas";

const nodeOf = (key: string, index: GraphIndex) =>
  key.startsWith("node:") ? index.tasks.get(key.slice("node:".length)) : undefined;
const titleOf = (row: FocusRow | undefined, task: Task | undefined) =>
  task
    ? landmark(task)
    : row?.kind === "task"
      ? row.landmark?.trim() || row.title
      : row?.thread.title;

/**
 * The Factory lineup, docked above the canvas: one mini-card per slot.
 * A filled slot opens its task and can be cleared in place. An empty slot asks for a card.
 */
export function LineupTray({
  lineup,
  index,
  nesting,
  readOnly,
  picking,
  onPicking,
  onPick,
}: {
  lineup: ReturnType<typeof useFactoryLineup>;
  index: GraphIndex;
  nesting: TaskNesting;
  readOnly: boolean;
  /** An empty slot is waiting for the user to choose a card. */
  picking: boolean;
  onPicking: (picking: boolean) => void;
  onPick: (id: string) => void;
}) {
  const gt = useGT();
  const { roster, members } = lineup;
  const open = Math.max(0, roster.size - members.length);
  const slot =
    "flex h-8 w-40 shrink-0 items-center rounded-lg border text-xs outline-none transition-colors motion-reduce:transition-none";
  return (
    <div
      role="group"
      aria-label={gt`Factory lineup`}
      data-lineup-tray=""
      className="flex shrink-0 items-center gap-3 border-b border-border/60 px-3 py-1.5 sm:px-5"
    >
      <div className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground tabular-nums">
        <span data-graph-lineup="">
          {gt`Lineup ${{ filled: roster.filled }}/${{ size: roster.size }}`}
        </span>
        {readOnly ? null : (
          <RosterStepper
            size={roster.size}
            onResize={(delta) => lineup.resize(delta, lineup.roster)}
          />
        )}
      </div>
      <ol className="flex min-w-0 flex-1 items-center justify-end gap-1.5 overflow-x-auto [scrollbar-width:none]">
        {members.map(({ key, row }, at) => {
          const task = nodeOf(key, index);
          const title = titleOf(row, task) ?? gt`Slot ${{ number: at + 1 }}`;
          const cluster = task?.project?.trim();
          return (
            <li
              key={key}
              data-lineup-slot="filled"
              className={cn(slot, "border-border/80 bg-card/70 pr-0.5 pl-2")}
            >
              <button
                type="button"
                disabled={!task}
                aria-label={gt`Slot ${{ number: at + 1 }}: ${{ title }}`}
                onClick={() => task && onPick(task.id)}
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
              >
                {cluster ? <ClusterDot name={cluster} className="size-2" /> : null}
                <span dir="auto" className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {title}
                </span>
                {task ? (
                  <span className="shrink-0">
                    <Phase
                      node={task}
                      blockers={openBlockers(task, index, nesting).length}
                      markOnly
                    />
                  </span>
                ) : null}
              </button>
              {readOnly ? null : (
                <button
                  type="button"
                  data-lineup-action="remove"
                  aria-label={gt`Remove ${{ title }} from the lineup`}
                  onClick={() => lineup.remove(key)}
                  className="ml-0.5 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <XIcon aria-hidden className="size-3.5" />
                </button>
              )}
            </li>
          );
        })}
        {Array.from({ length: open }, (_, at) => (
          <li key={"empty" + at} data-lineup-slot="empty">
            <button
              type="button"
              disabled={readOnly}
              aria-pressed={picking}
              aria-label={gt`Empty slot ${{ number: members.length + at + 1 }}. Pick a card to fill it.`}
              onClick={() => onPicking(!picking)}
              className={cn(
                slot,
                "cursor-pointer justify-center gap-1 border-dashed border-border text-muted-foreground hover:border-foreground/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none",
                picking && "border-info-foreground/60 bg-info-foreground/8 text-info-foreground",
              )}
            >
              <PlusIcon aria-hidden className="size-3.5" />
              {picking ? <T>Pick a card</T> : <T>Empty slot</T>}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
