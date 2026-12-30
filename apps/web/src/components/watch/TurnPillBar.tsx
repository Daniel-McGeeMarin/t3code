// oxlint-disable t3code/no-untranslated-copy -- Factory turn labels follow the English task timeline.
import {
  activeTurn,
  isReleasePaused,
  orderedTurns,
  releasePauseReason,
  taskStateName,
  turnLabel,
  waitLabel,
  type TaskRun,
} from "@t3tools/client-runtime/state/factory-board";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryWaitFor } from "@t3tools/contracts/factory";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "../../lib/utils";
import { shownDeliveryPhase, TurnTimeline, useViewedTurn } from "../graph/astra/TaskRun";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { incidentTheme } from "./incidentLook";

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

export function TurnPillBar({
  task,
  environmentId,
  current,
  onOpen,
}: {
  task: Run;
  environmentId: EnvironmentId;
  current?: ScopedThreadRef | undefined;
  onOpen?: (ref: ScopedThreadRef, bookmark?: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const turns = orderedTurns(task);
  const viewed = useViewedTurn(turns, environmentId, current);
  const agent = task.activeAgent;
  const active = activeTurn(task) ?? (agent ? { ...agent, id: agent.turnId } : null);
  const turn = viewed ?? active;
  const human = current && !turns.length;
  const status =
    task.state === "waiting_release"
      ? waitLabel(task)
      : task.state
        ? taskStateName[task.state]
        : null;
  const livePhase = shownDeliveryPhase(task);
  const label =
    task.state === "waiting_release" && status && (livePhase || !viewed)
      ? status
      : human
        ? "Your chat"
        : turn && (viewed || task.state === "running" || !task.state)
          ? turnLabel(turn.id === active?.id ? { ...turn, state: "active" } : turn)
          : (status ?? "Ready");
  const paused = isReleasePaused(task);
  // A turn picked from the timeline takes over the label, so the pause mark follows the label.
  const pausedLabel = paused && label === status;
  // A native title: this pill can be a popover's button, which must not also open a tooltip.
  const marks = {
    "data-turn-bar": "",
    "data-delivery-phase": livePhase,
    title: (paused && releasePauseReason(task)) || undefined,
  };
  const tone =
    task.state === "waiting_human"
      ? "text-status-attention bg-status-attention/12"
      : paused
        ? "text-status-attention bg-status-attention/15"
        : task.state === "running" || task.state === "waiting_release"
          ? "text-(--incident-live) bg-(--incident-live)/12"
          : "text-muted-foreground bg-foreground/5";
  const style = cn(
    incidentTheme,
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
                  ? "h-2.5 bg-current"
                  : item.state === "ended"
                    ? "h-1.5 bg-foreground/45"
                    : "h-1.5 bg-foreground/20",
                item.id === viewed?.id &&
                  "ring-1 ring-current ring-offset-1 ring-offset-background",
              )}
            />
          ))}
        </span>
      ) : null}
      {pausedLabel ? <TriangleAlertIcon aria-hidden className="size-3 shrink-0" /> : null}
      <span className="truncate">{label}</span>
    </>
  );
  if (!onOpen || !turns.length)
    return (
      <span {...marks} className={style}>
        {content}
      </span>
    );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            {...marks}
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
          onOpen={(ref, bookmark) => {
            setOpen(false);
            if (bookmark) onOpen(ref, bookmark);
            else onOpen(ref);
          }}
        />
      </PopoverPopup>
    </Popover>
  );
}
