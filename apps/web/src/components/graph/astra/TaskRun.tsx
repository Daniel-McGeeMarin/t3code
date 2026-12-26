// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  activeTurn,
  isReleasePaused,
  orderedTurns,
  releasePauseReason,
  starterTurnName,
  taskStateName,
  turnEndingName,
  turnLabel,
  turnsAlert,
  waitLabel,
  waitTargetName,
  type TaskRun,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryTaskSnapshot,
  FactoryTaskState,
  FactoryTurn,
  FactoryTurnEnding,
} from "@t3tools/contracts/factory";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  CheckIcon,
  CircleDashedIcon,
  HandIcon,
  MoonIcon,
  RocketIcon,
  SquareIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import type { ReactElement, ReactNode } from "react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump, useThreadMessageJump } from "../../../lib/threadMessageJump";
import { cn } from "../../../lib/utils";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";

const pill =
  "inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full px-1.5 text-2xs leading-none font-medium whitespace-nowrap";
const quiet = "bg-foreground/5 text-muted-foreground";
const amber = "bg-warning/15 font-semibold text-warning-foreground";

const stateTone: Record<FactoryTaskState, string> = {
  unstarted: quiet,
  ready: quiet,
  running: "bg-info/10 text-info-foreground",
  sleeping: "bg-foreground/8 text-foreground/80",
  waiting_release: "bg-info/10 text-info-foreground",
  waiting_human: amber,
  done: "bg-success/10 text-success-foreground",
  parked: quiet,
  trashed: quiet,
};
const stateIcon: Partial<Record<FactoryTaskState, LucideIcon>> = {
  sleeping: MoonIcon,
  waiting_release: RocketIcon,
  waiting_human: HandIcon,
  done: CheckIcon,
};

type RunState = TaskRun & Partial<Pick<FactoryTaskSnapshot, "sleepUntil" | "waitFor">>;

/** The live delivery phase a surface names. A task waiting on other tasks names those instead. */
export function shownDeliveryPhase(task: TaskRun) {
  return task.state === "waiting_release" && !task.waitOnTasks?.length
    ? task.delivery?.phase
    : undefined;
}

/** Says on hover why a release stopped. An unpaused release renders as it was. */
function withPauseReason(reason: string | null, element: ReactElement<{ children?: ReactNode }>) {
  if (!reason) return element;
  return (
    <SharedTooltipTrigger render={element} label={reason}>
      {element.props.children}
    </SharedTooltipTrigger>
  );
}

export function TurnProgressBar({
  task,
  compact = false,
  className,
}: {
  task: RunState & Partial<Pick<FactoryTaskSnapshot, "starterTurn">>;
  compact?: boolean;
  className?: string;
}) {
  const { state } = task;
  const turns = orderedTurns(task);
  const current = task.activeAgent ?? activeTurn(task);
  const last = current ?? turns.findLast((turn) => turn.state !== "queued");
  const running = state === "running";
  const count = Math.max(task.turnsTotal ?? 0, last?.turnSeq ?? 0, running ? 1 : 0);
  const completed = Math.max(0, count - (running || (current && state !== "done") ? 1 : 0));
  const total = count === 1 ? "1 turn" : `${count} turns`;
  const livePhase = shownDeliveryPhase(task);
  const paused = isReleasePaused(task);
  const pauseReason = paused ? releasePauseReason(task) : null;
  // A compact row has no room for the count beside a live phase, and its dashes already count.
  const counted = count > 0 && !(compact && livePhase);
  const phase =
    state === "waiting_release"
      ? waitLabel(task)
      : state === "waiting_human"
        ? "Needs you"
        : state
          ? taskStateName[state]
          : "No turns";
  const label = running
    ? `Turn ${last?.turnSeq ?? count} · ${last?.role ?? task.starterTurn ?? "Running"}`
    : state === "done" || !state
      ? total
      : counted
        ? `${total} · ${phase}`
        : phase;
  const color =
    state === "waiting_human" || paused
      ? "text-warning-foreground"
      : state === "waiting_release"
        ? "text-cluster-sky"
        : running
          ? "text-info-foreground"
          : "text-muted-foreground";
  const showPhase = state && state !== "done" && state !== "trashed";
  return withPauseReason(
    pauseReason,
    <span
      data-turn-progress={state ?? "unknown"}
      data-delivery-phase={livePhase}
      data-pause-reason={pauseReason ?? undefined}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 tabular-nums",
        compact ? "text-2xs" : "text-xs font-medium",
        color,
        className,
      )}
    >
      <span className="flex min-w-0 items-center gap-1">
        {state === "sleeping" && <MoonIcon aria-hidden className="size-3 shrink-0" />}
        {paused && <TriangleAlertIcon aria-hidden className="size-3 shrink-0" strokeWidth={2} />}
        <span className="truncate">{label}</span>
      </span>
      <span
        aria-hidden
        className={cn(
          "flex items-stretch gap-0.5 overflow-hidden rounded-full bg-foreground/6",
          compact ? "h-1" : "h-1.5",
        )}
      >
        {completed > 0 && (
          <svg
            viewBox="0 0 100 1"
            preserveAspectRatio="none"
            className="h-full min-w-0 flex-1 text-success-foreground/60"
            data-completed-turns={completed}
          >
            <path
              d="M0 .5H100"
              stroke="currentColor"
              pathLength={completed}
              strokeDasharray=".93 .07"
            />
          </svg>
        )}
        {showPhase && (
          <span
            className={cn(
              "min-w-5 rounded-full bg-current",
              running && "motion-safe:animate-pulse",
              !running && state !== "waiting_release" && state !== "waiting_human" && "opacity-45",
            )}
            style={{
              width: `${100 / (completed + 1)}%`,
              animationIterationCount: running ? 3 : undefined,
            }}
          />
        )}
      </span>
    </span>,
  );
}

/**
 * The Factory's own state of a task, with what it waits on: the hour a sleeper wakes, or
 * how far the release of a shipped task has got. Renders nothing for a task the Factory
 * does not run.
 */
export function RunStateBadge({ task, className }: { task: RunState; className?: string }) {
  const { state } = task;
  if (!state) return null;
  const releasing = state === "waiting_release";
  const tasks = releasing && task.waitOnTasks?.length;
  const paused = isReleasePaused(task);
  const pauseReason = paused ? releasePauseReason(task) : null;
  const Icon = tasks ? CircleDashedIcon : paused ? TriangleAlertIcon : stateIcon[state];
  const wakes = state === "sleeping" && task.sleepUntil ? focusTime(task.sleepUntil, true) : "";
  return withPauseReason(
    pauseReason,
    <span
      data-run-state={state}
      data-delivery-phase={shownDeliveryPhase(task)}
      data-pause-reason={pauseReason ?? undefined}
      className={cn(pill, paused ? amber : stateTone[state], className)}
    >
      {Icon ? <Icon aria-hidden className="size-3 shrink-0" strokeWidth={2} /> : null}
      {releasing ? waitLabel(task) : taskStateName[state]}
      {wakes ? (
        <time dateTime={task.sleepUntil ?? undefined} className="font-normal tabular-nums">
          until {wakes}
        </time>
      ) : null}
    </span>,
  );
}

/** The amber mark of a task that keeps taking turns. It warns; nothing stops because of it. */
export function TurnsBadge({ task, className }: { task: TaskRun; className?: string }) {
  const alert = turnsAlert(task);
  if (!alert) return null;
  return (
    <span
      data-turns-alert={alert.level}
      className={cn(pill, "bg-warning/15 text-warning-foreground tabular-nums", className)}
    >
      <TriangleAlertIcon aria-hidden className="size-3 shrink-0" strokeWidth={2} />
      {alert.label}
      <span className="sr-only">
        {alert.level === "hard_stop"
          ? ". The Factory starts no further turn on its own."
          : ". The task keeps running."}
      </span>
    </span>
  );
}

const endingTone: Record<FactoryTurnEnding, string> = {
  done: "bg-success/10 text-success-foreground",
  ship: "bg-success/10 text-success-foreground",
  wait: quiet,
  handoff: quiet,
  sleep: quiet,
  needs_human: "bg-warning/15 text-warning-foreground",
  approve: "bg-success/10 text-success-foreground",
  repair: "bg-warning/15 text-warning-foreground",
  redesign: "bg-warning/15 text-warning-foreground",
  escalate_human: "bg-warning/15 text-warning-foreground",
  superseded: quiet,
};

function TurnMark({ turn }: { turn: FactoryTurn }) {
  if (turn.state === "active")
    return (
      <span aria-hidden className="relative flex size-2 shrink-0 text-info-foreground">
        <span className="absolute inset-0 rounded-full bg-current opacity-60 motion-safe:animate-ping" />
        <span className="relative size-2 rounded-full bg-current" />
      </span>
    );
  if (turn.state === "queued")
    return <CircleDashedIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />;
  return <CheckIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />;
}

export function useViewedTurn(
  turns: readonly FactoryTurn[],
  environmentId: EnvironmentId,
  current?: ScopedThreadRef,
) {
  const key = current && scopedThreadKey(current);
  const viewed = useThreadMessageJump((state) =>
    state.viewed?.threadKey === key ? state.viewed : null,
  );
  // A newly claimed turn supersedes a previous selection in the same chat.
  const bookmark =
    viewed?.latestTurn === undefined || viewed.latestTurn === turns.at(-1)?.turnSeq
      ? viewed?.messageId
      : undefined;
  if (!current) return;
  const here = (turn: FactoryTurn) =>
    turn.threadId === current.threadId &&
    (turn.environmentId ?? environmentId) === current.environmentId;
  return (
    (bookmark && turns.find((turn) => here(turn) && turn.threadBookmarkMsgId === bookmark)) ||
    turns.findLast(here)
  );
}

export function TurnTimeline({
  task,
  environmentId,
  current,
  onOpen,
  className,
}: {
  task: TaskRun;
  /** The server the task came from, for a turn that names no machine of its own. */
  environmentId: EnvironmentId;
  /** The chat on screen, when the timeline sits beside one. */
  current?: ScopedThreadRef | undefined;
  onOpen: (ref: ScopedThreadRef, bookmark?: string | null) => void;
  className?: string;
}) {
  const turns = orderedTurns(task);
  const viewed = useViewedTurn(turns, environmentId, current);
  if (!turns.length) return null;
  return (
    <ol data-turn-timeline="" aria-label="Turns" className={cn("flex flex-col gap-px", className)}>
      {turns.map((turn) => {
        const here = turn.id === viewed?.id;
        const { threadId } = turn;
        return (
          <li key={turn.id}>
            <button
              type="button"
              data-turn={turn.turnSeq}
              data-turn-state={turn.state}
              aria-current={here ? "step" : undefined}
              aria-label={`Turn ${turnLabel(turn)}${
                turn.ending
                  ? `, ${turnEndingName[turn.ending]}`
                  : turn.state === "active"
                    ? ", active"
                    : turn.state === "queued"
                      ? ", queued"
                      : ""
              }${here ? ", this chat" : threadId ? ". Open its chat" : ". No chat yet"}`}
              disabled={!threadId}
              className={cn(
                "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent",
                here && "bg-accent",
              )}
              onClick={() => {
                if (!threadId) return;
                const ref = { environmentId: turn.environmentId ?? environmentId, threadId };
                const bookmark = turn.threadBookmarkMsgId;
                if (!bookmark) return onOpen(ref);
                requestThreadMessageJump(scopedThreadKey(ref), bookmark, turns.at(-1)?.turnSeq);
                onOpen(ref, bookmark);
              }}
            >
              <TurnMark turn={turn} />
              <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                #{turn.turnSeq}
              </span>
              <span
                className={cn(
                  "min-w-0 flex-1 truncate",
                  turn.state === "active" ? "font-medium text-foreground" : "text-foreground/85",
                )}
              >
                {turn.role}
              </span>
              {turn.ending ? (
                <span data-turn-ending={turn.ending} className={cn(pill, endingTone[turn.ending])}>
                  {turnEndingName[turn.ending]}
                </span>
              ) : turn.state !== "ended" ? (
                <span className={cn(pill, turn.state === "active" ? stateTone.running : quiet)}>
                  {turn.state === "active" ? "Active" : "Queued"}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ol>
  );
}

/** The turn timeline under its own heading, for a panel of labeled sections. */
export function TurnHistory(props: Parameters<typeof TurnTimeline>[0]) {
  const count = props.task.turns?.length ?? 0;
  const total = Math.max(count, props.task.turnsTotal ?? 0);
  if (!total && !props.task.state) return null;
  return (
    <section className="min-w-0 space-y-2">
      <h3 className="text-xs font-medium text-muted-foreground">
        Turns <span className="tabular-nums">{total}</span>
      </h3>
      {count ? (
        <TurnTimeline {...props} className="-mx-1.5" />
      ) : (
        <p className="text-xs text-muted-foreground">
          {props.task.turnsTotal ? "Turn details unavailable." : "No turns yet."}
        </p>
      )}
    </section>
  );
}

type WaitTask = Partial<Pick<FactoryTaskSnapshot, "state" | "waitFor" | "waitDeadlineAt">>;

/**
 * What a shipped task waits for before it counts as finished: the release it watches, how
 * long it will wait, and the checks the next turn runs once the release lands.
 */
export function WaitFor({ task, compact = false }: { task: WaitTask; compact?: boolean }) {
  const wait = task.waitFor;
  if (!wait) return null;
  const waiting = task.state === "waiting_release";
  const deadline = !compact && task.waitDeadlineAt ? focusTime(task.waitDeadlineAt, true) : "";
  const items = wait.afterWaitItems ?? [];
  return (
    <section
      data-task-wait={wait.target}
      aria-label="Release wait"
      className={cn(
        "min-w-0 space-y-2 rounded-lg border p-3 text-xs",
        waiting ? "border-info/25 bg-info/5" : "border-border/70",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="flex items-center gap-1.5 font-semibold">
          <RocketIcon aria-hidden className="size-3.5 shrink-0 text-info-foreground" />
          {waiting ? "Waiting on release" : "After shipping, waits for"}
        </h3>
        <span
          data-wait-target={wait.target}
          className={cn(pill, "bg-info/10 text-info-foreground")}
        >
          {waitTargetName[wait.target]}
        </span>
        {deadline ? (
          <time
            dateTime={task.waitDeadlineAt ?? undefined}
            className="ms-auto text-2xs text-muted-foreground tabular-nums"
          >
            Deadline {deadline}
          </time>
        ) : !task.waitDeadlineAt && wait.deadlineHours !== undefined ? (
          <span className="ms-auto text-2xs text-muted-foreground tabular-nums">
            Up to {wait.deadlineHours}h
          </span>
        ) : null}
      </div>
      {items.length ? (
        <div className="space-y-1">
          <p className="text-2xs font-medium text-muted-foreground">
            Rollout checklist{wait.afterWaitRole ? `, in a ${wait.afterWaitRole} turn` : ""}
          </p>
          <ul className="space-y-1">
            {items.map((item, at) => (
              // oxlint-disable-next-line react/no-array-index-key -- the checks have no ids and one may repeat
              <li key={at} className="flex min-w-0 items-start gap-2">
                <SquareIcon aria-hidden className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
                <span dir="auto" className="min-w-0 wrap-anywhere">
                  {item}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : wait.afterWaitRole ? (
        <p className="text-2xs text-muted-foreground">Then a {wait.afterWaitRole} turn starts.</p>
      ) : null}
    </section>
  );
}

type StartTask = Partial<Pick<FactoryTaskSnapshot, "state" | "starterTurn" | "autoStart">>;

/** How a task begins: the role of its first turn, and whether the Factory starts it unasked. */
export function StarterMeta({ task }: { task: StartTask }) {
  if (!task.state || (task.autoStart === undefined && !task.starterTurn)) return null;
  const starter = task.starterTurn ?? "blank";
  return (
    <>
      <span data-starter-turn={starter} className={cn(pill, quiet)}>
        Starts with {starterTurnName[starter].toLowerCase()}
      </span>
      {task.autoStart !== undefined && (
        <span
          data-auto-start={task.autoStart ? "on" : "off"}
          className={cn(pill, task.autoStart ? "bg-info/10 text-info-foreground" : quiet)}
        >
          Auto-start {task.autoStart ? "on" : "off"}
        </span>
      )}
    </>
  );
}
