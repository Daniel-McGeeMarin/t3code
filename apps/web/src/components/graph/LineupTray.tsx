// oxlint-disable t3code/no-untranslated-copy -- Astra graph uses English copy.
import { focusTime, rosterHasOpenSlot } from "@t3tools/client-runtime/state/focus";
import { landmark, taskBand, teammate, type Task } from "@t3tools/client-runtime/state/task-graph";
import { ListPlusIcon, MessageSquareIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { RosterStepper } from "../sidebar/RosterStepper";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { openTaskChat } from "./GraphControls";
import type { AstraGraphViewProps } from "./astra/AstraGraphView";
import { FactoryStrip } from "./astra/FactoryStrip";
import { lineupState, type Flow } from "./astra/flow";
import s from "./astra/timeline.module.css";

function EmptySlot({
  number,
  available,
  add,
  busy,
}: {
  number: number;
  available: readonly Task[];
  add: (task: Task) => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const choices = open
    ? available.filter((task) => (landmark(task) + " " + task.title).toLowerCase().includes(needle))
    : [];
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="xs"
            disabled={busy}
            aria-label={`Fill slot ${number}`}
          />
        }
      >
        <PlusIcon />
        <span className="@max-2xl/tray:sr-only">Fill slot {number}</span>
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" aria-label="Add to lineup">
        <Input
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          aria-label="Find a task"
          placeholder="Find a task"
        />
        <div className="mt-2 max-h-[40dvh] overflow-y-auto text-xs">
          {choices.length === 0 && (
            <p className="py-2 text-muted-foreground">No eligible tasks found.</p>
          )}
          {choices.map((task) => (
            <button
              type="button"
              key={task.id}
              data-lineup-action="add"
              disabled={busy}
              className="flex w-full items-baseline gap-2 rounded-md p-2 text-left hover:bg-accent"
              onClick={() => {
                add(task);
                setQuery("");
                setOpen(false);
              }}
            >
              <span className="text-muted-foreground">{task.effectivePriority.toUpperCase()}</span>
              <bdi className="min-w-0 flex-1 wrap-anywhere">{landmark(task)}</bdi>
              {taskBand(task) === "parked" && (
                <span className="text-info-foreground">Unpark &amp; add</span>
              )}
            </button>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function LineupTray({
  graph,
  flow,
  add,
}: {
  graph: AstraGraphViewProps;
  flow: Flow;
  add: (task: Task) => void;
}) {
  const { lineup, readOnly, index, onPick, onOpenChat } = graph;
  const { roster, members } = lineup;
  const slots = roster.emptySlots;
  const available =
    !readOnly && rosterHasOpenSlot(roster)
      ? flow.candidates.filter((task) => lineupState(task, roster) === "add")
      : [];
  return (
    <section
      data-lineup-tray=""
      aria-label="Factory lineup"
      className="@container/tray flex shrink-0 items-center gap-3 border-b border-border/80 bg-card/40 px-3 py-2 text-xs sm:px-5"
    >
      <div className="flex shrink-0 items-center gap-1.5">
        <h2 data-graph-lineup="" className="font-medium">
          <span className="@max-sm/tray:sr-only">Lineup </span>
          <span className="text-muted-foreground tabular-nums">
            {roster.filled}/{roster.size}
          </span>
        </h2>
        {!readOnly && <RosterStepper size={roster.size} onResize={lineup.resize} />}
      </div>
      <ol className="flex min-w-0 flex-1 gap-1 overflow-x-auto @2xl/tray:gap-2 [scrollbar-width:none]">
        {members.map(({ key, row }, i) => {
          const task = key.startsWith("node:") ? index.tasks.get(key.slice(5)) : undefined;
          const kind = task && flow.deadlines.get(task.id);
          const due =
            task?.deadlineAt && kind && kind !== "upcoming"
              ? `${kind === "overdue" ? "Overdue" : "Due soon"} · ${focusTime(task.deadlineAt, true)}`
              : null;
          const thread = row?.kind === "thread" ? row.thread : null;
          const title = task
            ? landmark(task)
            : row?.kind === "task"
              ? row.landmark || row.title
              : (thread?.title ?? "Outside this graph");
          return (
            <li
              key={key}
              data-lineup-slot="filled"
              className="flex h-8 min-w-36 flex-1 @max-2xl/tray:min-w-12 items-center rounded-lg border border-border bg-card/80 pr-1"
            >
              <button
                type="button"
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-accent disabled:cursor-default @max-2xl/tray:px-1"
                disabled={!task && !thread}
                aria-label={`Slot ${i + 1}: ${title}`}
                aria-description={due ?? undefined}
                onClick={() => {
                  if (task) onPick(task.id);
                  else if (thread)
                    onOpenChat({ environmentId: thread.environmentId, threadId: thread.id });
                }}
              >
                <span className="relative font-mono text-2xs text-info-foreground">
                  {String(i + 1).padStart(2, "0")}
                  {due && <span aria-hidden className={s.deadlineDot} data-deadline={kind} />}
                </span>
                <bdi className="truncate @max-2xl/tray:sr-only">{title}</bdi>
              </button>
              {task?.threadId && !teammate(task, index) && (
                <div className="mr-1 @max-2xl/tray:hidden">
                  <Button
                    size="icon-micro"
                    variant="ghost-muted"
                    data-task-chat=""
                    disabled={graph.commands.busy}
                    aria-label={`Open chat for ${title}`}
                    onClick={() => void openTaskChat(task, graph.commands, onOpenChat)}
                  >
                    <MessageSquareIcon />
                  </Button>
                </div>
              )}
              {!readOnly && (
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={`Remove ${title} from the lineup`}
                  data-lineup-action="remove"
                  onClick={() => lineup.remove(key)}
                >
                  <XIcon />
                </Button>
              )}
            </li>
          );
        })}
        {Array.from({ length: slots }, (_, i) => (
          <li
            key={i}
            data-lineup-slot="empty"
            className="flex h-8 min-w-32 flex-1 @max-2xl/tray:min-w-10 items-center justify-center rounded-lg border border-dashed border-foreground/20"
          >
            {readOnly ? (
              <span className="text-muted-foreground">Empty slot</span>
            ) : (
              <EmptySlot
                number={members.length + i + 1}
                available={available}
                add={add}
                busy={graph.commands.busy}
              />
            )}
          </li>
        ))}
      </ol>
      {!readOnly && lineup.canFill && (
        <Button size="xs" variant="outline" onClick={lineup.fill} data-lineup-action="fill">
          <span className="@max-sm/tray:sr-only">Fill</span>
          <ListPlusIcon className="@sm/tray:hidden" />
        </Button>
      )}
      {/* The seats hold a person's focus. What runs without one is summed up beside them. */}
      <div className="flex shrink-0 items-center border-l border-border/80 pl-3">
        <FactoryStrip stats={flow.factory} index={index} onPick={onPick} />
      </div>
    </section>
  );
}
