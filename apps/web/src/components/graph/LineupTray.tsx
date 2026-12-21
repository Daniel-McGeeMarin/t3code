// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { focusTime, rosterHasOpenSlot } from "@t3tools/client-runtime/state/focus";
import { landmark, taskBand, teammate, type Task } from "@t3tools/client-runtime/state/task-graph";
import { rankTaskPickerItems } from "@t3tools/shared/factorySearch";
import { ListOrderedIcon, ListPlusIcon, PanelRightIcon, PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/utils";
import { RosterStepper } from "../sidebar/RosterStepper";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { HighlightedSearchText } from "../ThreadSearchMatch";
import { hasTurnChat, openTurnChat } from "./GraphControls";
import { FactorySearchHintLine } from "./astra/FactorySearchMatch";
import type { AstraGraphViewProps } from "./astra/AstraGraphView";
import { WakeButton } from "./astra/FactoryControls";
import { barChip } from "./astra/FactoryStrip";
import { lineupState, type Flow } from "./astra/flow";
import { RunStateBadge, TurnsBadge } from "./astra/TaskRun";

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
  // Recency only breaks ties here, so the clock is read once, as the picker opens.
  const [now, setNow] = useState(() => Date.now());
  const choices = open ? rankTaskPickerItems(available, query, now) : [];
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setQuery("");
        if (value) setNow(Date.now());
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="xs"
            className="h-full w-full justify-start"
            disabled={busy}
          />
        }
      >
        <PlusIcon />
        Fill slot {number}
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
          {choices.map(({ item: task, ranges, hint }) => (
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
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <bdi className={cn("wrap-anywhere", ranges.length > 0 && "text-foreground/75")}>
                  <HighlightedSearchText text={landmark(task)} ranges={ranges} />
                </bdi>
                {hint ? <FactorySearchHintLine hint={hint} className="text-2xs" /> : null}
              </span>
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

const urgentTone = {
  overdue: "text-destructive-foreground",
  due_soon: "text-warning-foreground",
};

/**
 * The lineup as one chip in the Factory toolbar: how many slots are taken, and a pip per
 * slot that turns with its deadline. It opens the slots themselves, each title in full.
 */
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
  const [open, setOpen] = useState(false);
  const available =
    !readOnly && rosterHasOpenSlot(roster)
      ? flow.candidates.filter((task) => lineupState(task, roster) === "add")
      : [];
  const slots = members.map(({ key, row }) => {
    const task = key.startsWith("node:") ? index.tasks.get(key.slice(5)) : undefined;
    const kind = task && flow.deadlines.get(task.id);
    const urgent = kind === "overdue" || kind === "due_soon" ? kind : undefined;
    const thread = row?.kind === "thread" ? row.thread : null;
    // A teammate's chat is theirs. Their task opens in the inspector like one with no chat.
    const chat =
      !!task && !teammate(task, index) && hasTurnChat(task, graph.commands.environmentId);
    return {
      key,
      task,
      thread,
      chat,
      urgent,
      due:
        task?.deadlineAt && urgent
          ? `${urgent === "overdue" ? "Overdue" : "Due soon"} · ${focusTime(task.deadlineAt, true)}`
          : null,
      title: task
        ? landmark(task)
        : row?.kind === "task"
          ? row.landmark || row.title
          : (thread?.title ?? "Outside this Factory"),
    };
  });
  const count = (kind: keyof typeof urgentTone) =>
    slots.filter((slot) => slot.urgent === kind).length;
  // The pips say this in color alone, so the name says it in words.
  const name = [
    `Factory lineup, ${roster.filled} of ${roster.size} slots filled`,
    ...(count("overdue") ? [`${count("overdue")} overdue`] : []),
    ...(count("due_soon") ? [`${count("due_soon")} due soon`] : []),
  ].join(", ");
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button type="button" data-lineup-trigger="" aria-label={name} className={barChip} />
        }
      >
        {/* Where the bar has no room for the word, an icon keeps the bare count from reading as a riddle. */}
        <ListOrderedIcon aria-hidden className="hidden size-3.5 @max-4xl/bar:block" />
        <span className="font-medium text-foreground @max-4xl/bar:sr-only">Lineup</span>
        <span className="tabular-nums">
          {roster.filled}/{roster.size}
        </span>
        <span aria-hidden className="flex gap-0.5 @max-6xl/bar:hidden">
          {slots.map(({ key, urgent }) => (
            <span
              key={key}
              className={cn(
                "h-3 w-1 rounded-full bg-current",
                urgent ? urgentTone[urgent] : "text-foreground/70",
              )}
            />
          ))}
          {Array.from({ length: roster.emptySlots }, (_, i) => (
            <span
              key={i}
              className="h-3 w-1 rounded-full border border-dashed border-foreground/35"
            />
          ))}
        </span>
      </PopoverTrigger>
      <PopoverPopup align="end" width="lg" aria-label="Factory lineup">
        <section data-lineup-tray="" className="text-xs">
          <div className="mb-2.5 flex items-center gap-2">
            <h2 data-graph-lineup="" className="mr-auto text-sm font-semibold">
              Lineup{" "}
              <span className="font-medium text-muted-foreground tabular-nums">
                {roster.filled}/{roster.size}
              </span>
            </h2>
            {!readOnly && lineup.canFill && (
              <Button size="xs" variant="outline" onClick={lineup.fill} data-lineup-action="fill">
                <ListPlusIcon />
                Fill
              </Button>
            )}
            {!readOnly && <RosterStepper size={roster.size} onResize={lineup.resize} />}
          </div>
          <ol className="space-y-1">
            {slots.map(({ key, task, thread, chat, title, urgent, due }, i) => (
              <li
                key={key}
                data-lineup-slot="filled"
                className="flex min-h-9 items-start rounded-lg border border-border bg-card/80 pr-1.5"
              >
                <button
                  type="button"
                  data-lineup-open={chat ? "chat" : "task"}
                  className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 self-stretch rounded-[inherit] px-2 py-2 text-left hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-default"
                  disabled={(!task && !thread) || (chat && graph.commands.busy)}
                  aria-label={`Slot ${i + 1}: ${title}`}
                  aria-description={due ?? undefined}
                  onClick={() => {
                    setOpen(false);
                    // A task opens the chat of the turn it is on. One without a chat opens its details.
                    if (task && chat) void openTurnChat(task, graph.commands, onOpenChat);
                    else if (task) onPick(task.id);
                    else if (thread)
                      onOpenChat({ environmentId: thread.environmentId, threadId: thread.id });
                  }}
                >
                  <span className="font-mono text-2xs text-info-foreground tabular-nums">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className="min-w-0 flex-1">
                    <bdi className="block text-foreground wrap-anywhere">{title}</bdi>
                    {task?.state || (due && urgent) ? (
                      <span className="mt-1 flex flex-wrap items-center gap-1">
                        {task ? <RunStateBadge task={task} /> : null}
                        {task ? <TurnsBadge task={task} /> : null}
                        {due && urgent && (
                          <span
                            data-deadline={urgent}
                            className={cn("text-2xs", urgentTone[urgent])}
                          >
                            {due}
                          </span>
                        )}
                      </span>
                    ) : null}
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-0.5 pt-1.5">
                  {task && !readOnly && !teammate(task, index) ? (
                    <WakeButton node={task} commands={graph.commands} size="xs" />
                  ) : null}
                  {task && chat && (
                    <Button
                      size="icon-micro"
                      variant="ghost-muted"
                      data-lineup-inspect=""
                      aria-label={`Open task details for ${title}`}
                      onClick={() => {
                        setOpen(false);
                        onPick(task.id);
                      }}
                    >
                      <PanelRightIcon />
                    </Button>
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
                </div>
              </li>
            ))}
            {Array.from({ length: roster.emptySlots }, (_, i) => (
              <li
                key={i}
                data-lineup-slot="empty"
                className="flex h-9 items-center rounded-lg border border-dashed border-foreground/20"
              >
                {readOnly ? (
                  <span className="px-2 text-muted-foreground">Empty slot</span>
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
        </section>
      </PopoverPopup>
    </Popover>
  );
}
