// oxlint-disable t3code/no-untranslated-copy -- Factory turn labels follow the English task timeline.
import {
  activeTurn,
  orderedTurns,
  taskStateName,
  type TaskRun,
} from "@t3tools/client-runtime/state/factory-board";
import type { EnvironmentId, FactoryWaitFor, ScopedThreadRef } from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/utils";
import { TurnTimeline } from "../graph/astra/TaskRun";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

type Run = TaskRun & {
  readonly waitFor?: FactoryWaitFor | null;
  readonly threadId?: ScopedThreadRef["threadId"] | null;
  readonly environmentId?: EnvironmentId | null;
};

export function factoryTaskSearch(env: EnvironmentId, task: string) {
  return { env, task };
}

/** A release or sleep can retain a thread link long after the agent gave it up. */
export function currentTurnChat(task: Run, environmentId: EnvironmentId): ScopedThreadRef | null {
  if (task.state && task.state !== "running" && task.state !== "waiting_human") return null;
  const active = activeTurn(task);
  const last = task.state === "waiting_human" ? orderedTurns(task).at(-1) : null;
  const turn = task.activeAgent?.threadId
    ? task.activeAgent
    : (active ?? (last?.ending === "needs_human" ? last : null));
  if (turn?.threadId)
    return { environmentId: turn.environmentId ?? environmentId, threadId: turn.threadId };
  if (!task.turns?.length && !task.activeAgent && task.threadId) {
    return { environmentId: task.environmentId ?? environmentId, threadId: task.threadId };
  }
  return null;
}

const destination = { prod_live: "Prod", dev_live: "Dev", merged: "Merge" } as const;

export function TurnPillBar({
  task,
  environmentId,
  current,
  onOpen,
}: {
  task: Run;
  environmentId: EnvironmentId;
  current?: ScopedThreadRef | undefined;
  onOpen?: (ref: ScopedThreadRef) => void;
}) {
  const [open, setOpen] = useState(false);
  const turns = orderedTurns(task);
  const viewed =
    current &&
    turns.findLast(
      (turn) =>
        turn.threadId === current.threadId &&
        (turn.environmentId ?? environmentId) === current.environmentId,
    );
  const active = task.activeAgent ?? activeTurn(task);
  const turn = viewed ?? active;
  const human = current && !turns.length;
  const status =
    task.state === "waiting_release"
      ? task.waitFor
        ? `Shipping → ${destination[task.waitFor.target]}`
        : "Shipping"
      : task.state
        ? taskStateName[task.state]
        : null;
  const label = human
    ? "Active turn · Human"
    : turn && (viewed || task.state === "running" || !task.state)
      ? `T${turn.turnSeq} · ${turn.role}`
      : (status ?? "Ready");
  const tone =
    task.state === "waiting_human"
      ? "text-warning-foreground bg-warning/10"
      : task.state === "running" || task.state === "waiting_release"
        ? "text-info-foreground bg-info/10"
        : "text-muted-foreground bg-foreground/5";
  const style = cn(
    "inline-flex h-5 min-w-0 max-w-full items-center gap-1.5 rounded-md px-1.5 text-2xs font-medium whitespace-nowrap tabular-nums",
    tone,
  );
  const content = (
    <>
      {turns.length ? (
        <span aria-hidden className="flex h-2.5 shrink-0 items-center gap-0.5">
          {turns.slice(-8).map((item) => (
            <span
              key={item.id}
              className={cn(
                "w-1 rounded-full",
                item.state === "active"
                  ? "h-2.5 bg-info-foreground"
                  : item.state === "ended"
                    ? "h-1.5 bg-success-foreground/70"
                    : "h-1.5 bg-foreground/20",
                item.id === viewed?.id &&
                  "ring-1 ring-current ring-offset-1 ring-offset-background",
              )}
            />
          ))}
        </span>
      ) : null}
      <span className="truncate">{label}</span>
    </>
  );
  if (!onOpen || !turns.length)
    return (
      <span data-turn-bar="" className={style}>
        {content}
      </span>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-turn-bar=""
            data-thread-selection-safe
            aria-label={`${label}. Show all turns`}
            className={cn(
              style,
              "cursor-pointer outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-foreground/10",
            )}
          />
        }
      >
        {content}
        <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
      </PopoverTrigger>
      <PopoverPopup width="sm" align="start" padding="compact" aria-label="Task turns">
        <TurnTimeline
          task={task}
          environmentId={environmentId}
          current={current}
          className="-mx-1 max-h-[min(50dvh,22rem)] overflow-y-auto"
          onOpen={(ref) => {
            setOpen(false);
            onOpen(ref);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}
