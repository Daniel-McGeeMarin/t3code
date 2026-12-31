// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  activeTurn,
  activeTurnName,
  isReleasePaused,
  isReviewTurn,
  orderedTurns,
  releasePauseReason,
  reviewTurns,
  starterTurnName,
  taskStateName,
  turnEndingName,
  turnLabel,
  turnsAlert,
  waitLabel,
  waitTargetName,
  workTurnChatInfo,
  workTurns,
  type TaskRun,
  type TurnChatInfo,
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
  EyeIcon,
  EyeOffIcon,
  HandIcon,
  MoonIcon,
  RocketIcon,
  RotateCcwIcon,
  SquareIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { requestThreadMessageJump, useThreadMessageJump } from "../../../lib/threadMessageJump";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { incidentTheme } from "../../watch/incidentLook";

const pill =
  "inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full px-1.5 text-2xs leading-none font-medium whitespace-nowrap";
const quiet = "bg-foreground/5 text-muted-foreground";
const amber = "bg-status-attention/15 font-semibold text-status-attention";
const live = "bg-(--incident-live)/12 text-(--incident-live)";

const stateTone: Record<FactoryTaskState, string> = {
  unstarted: quiet,
  ready: quiet,
  running: live,
  sleeping: "bg-foreground/8 text-foreground/80",
  waiting_release: live,
  waiting_human: amber,
  done: quiet,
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
        ? taskStateName[state]
        : state
          ? taskStateName[state]
          : "No turns";
  const label = running
    ? last
      ? turnLabel({ ...last, state: "active" })
      : task.starterTurn
        ? activeTurnName[task.starterTurn]
        : "Working"
    : state === "done" || !state
      ? total
      : counted
        ? `${total} · ${phase}`
        : phase;
  const color =
    state === "waiting_human" || paused
      ? "text-status-attention"
      : running || state === "waiting_release"
        ? "text-(--incident-live)"
        : "text-muted-foreground";
  const showPhase = state && state !== "done" && state !== "trashed";
  return withPauseReason(
    pauseReason,
    <span
      data-turn-progress={state ?? "unknown"}
      data-delivery-phase={livePhase}
      data-pause-reason={pauseReason ?? undefined}
      className={cn(
        incidentTheme,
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
            className="h-full min-w-0 flex-1 text-foreground/35"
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
      className={cn(incidentTheme, pill, paused ? amber : stateTone[state], className)}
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
    <span data-turns-alert={alert.level} className={cn(pill, amber, "tabular-nums", className)}>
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
  done: quiet,
  ship: quiet,
  wait: quiet,
  handoff: quiet,
  sleep: quiet,
  needs_human: amber,
  approve: quiet,
  repair: amber,
  redesign: amber,
  escalate_human: amber,
  superseded: quiet,
};

function TurnMark({ turn }: { turn: FactoryTurn }) {
  if (turn.state === "active")
    return (
      <span
        aria-hidden
        className={cn(incidentTheme, "size-2 shrink-0 rounded-full bg-(--incident-live)")}
      />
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

/** Reviews stay out of the way until asked for, unless the chat on screen is one. */
export function useShowReviews(viewed: FactoryTurn | undefined) {
  const [chosen, setChosen] = useState<boolean | null>(null);
  const shown = chosen ?? (viewed !== undefined && isReviewTurn(viewed));
  return { shown, toggle: () => setChosen(!shown) };
}

export function ReviewsToggle({
  count,
  shown,
  onToggle,
}: {
  count: number;
  shown: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      type="button"
      size="xs"
      variant="ghost-muted"
      data-toggle-reviews=""
      aria-pressed={shown}
      onClick={onToggle}
    >
      {shown ? <EyeOffIcon /> : <EyeIcon />}
      <span className="tabular-nums">{shown ? "Hide reviews" : `Show reviews (${count})`}</span>
    </Button>
  );
}

export function ReviewBadge() {
  return (
    <span data-turn-role="review" className={cn(pill, quiet)}>
      Review
    </span>
  );
}

/** The work chat a turn ran in, and whether the turn opened it or came back to it. */
export function TurnChatLabel({ chat }: { chat: TurnChatInfo }) {
  return (
    <span
      data-turn-chat={chat.transition}
      className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap tabular-nums"
    >
      {chat.chatNumber === null ? "No chat yet" : `Chat ${chat.chatNumber}`}{" "}
      {chat.transition === "new" ? (
        <span className={cn(pill, "bg-foreground/8 text-foreground/80")}>New chat</span>
      ) : chat.transition === "revived" ? (
        <span className={cn(pill, "bg-info/10 text-info-foreground")}>
          <RotateCcwIcon aria-hidden className="size-3 shrink-0" strokeWidth={2} />
          Revived
        </span>
      ) : null}
    </span>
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
  const reviews = useShowReviews(viewed);
  if (!turns.length) return null;
  const work = workTurns(task);
  const reviewCount = reviewTurns(task).length;
  const foldable = reviewCount > 0 && work.length > 0;
  const listed = foldable && !reviews.shown ? work : turns;
  // Only work turns are sorted into chats. A review always has its own, and its badge says so.
  const chats = workTurnChatInfo(task, environmentId);
  const list = (
    <ol data-turn-timeline="" aria-label="Turns" className="flex flex-col gap-px">
      {listed.map((turn, at) => {
        const here = turn.id === viewed?.id;
        const { threadId } = turn;
        const review = isReviewTurn(turn);
        const chat = chats.get(turn.id);
        return (
          <li key={turn.id}>
            {chat?.startsGroup && chat.totalWorkChats > 0 ? (
              <span
                className={cn(
                  "flex items-center gap-2 px-1.5 pb-0.5 text-2xs text-muted-foreground tabular-nums",
                  at > 0 && "pt-1.5",
                )}
              >
                <TurnChatLabel chat={chat} />
                <span aria-hidden className="h-px flex-1 bg-border/60" />
              </span>
            ) : null}
            <button
              type="button"
              data-turn={turn.turnSeq}
              data-turn-state={turn.state}
              aria-current={here ? "step" : undefined}
              aria-label={`${starterTurnName[turn.role]}, turn ${turn.turnSeq}${
                turn.ending
                  ? `, ${turnEndingName[turn.ending]}`
                  : turn.state === "active"
                    ? ", live"
                    : turn.state === "queued"
                      ? ", queued"
                      : ""
              }${here ? ", this chat" : threadId ? ". Open its chat" : ". No chat yet"}`}
              disabled={!threadId}
              className={cn(
                "flex h-7 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-left text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent",
                review && "ps-5",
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
              {review ? (
                <>
                  <ReviewBadge />
                  <span
                    data-review-turn=""
                    className="me-auto shrink-0 whitespace-nowrap text-muted-foreground tabular-nums"
                  >
                    Turn {turn.turnSeq}
                  </span>
                </>
              ) : (
                <span
                  className={cn(
                    "flex min-w-0 flex-1",
                    turn.state === "active" ? "font-medium text-foreground" : "text-foreground/85",
                  )}
                >
                  <span className="truncate">
                    {turn.state === "active"
                      ? activeTurnName[turn.role]
                      : starterTurnName[turn.role]}
                  </span>
                  <span className="shrink-0 font-normal whitespace-pre text-muted-foreground tabular-nums">
                    {" "}
                    · turn {turn.turnSeq}
                  </span>
                </span>
              )}
              {turn.ending ? (
                <span
                  data-turn-ending={turn.ending}
                  className={cn(pill, endingTone[turn.ending], "min-w-0 shrink")}
                >
                  <span className="truncate">{turnEndingName[turn.ending]}</span>
                </span>
              ) : turn.state !== "ended" ? (
                <span className={cn(incidentTheme, pill, turn.state === "active" ? live : quiet)}>
                  {turn.state === "active" ? "Live" : "Up next"}
                </span>
              ) : null}
            </button>
          </li>
        );
      })}
    </ol>
  );
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      {foldable ? (
        <div className="flex">
          <ReviewsToggle count={reviewCount} shown={reviews.shown} onToggle={reviews.toggle} />
        </div>
      ) : null}
      {list}
    </div>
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
        incidentTheme,
        "min-w-0 space-y-2 rounded-lg border border-(--incident-line) p-3 text-xs",
      )}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="flex items-center gap-1.5 font-semibold">
          <RocketIcon aria-hidden className="size-3.5 shrink-0 text-(--incident-live)" />
          {waiting ? "Finished once it is" : "Ships, and is finished once it is"}
        </h3>
        <span data-wait-target={wait.target} className={cn(pill, live)}>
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
            Rollout checklist
            {wait.afterWaitRole
              ? `, checked in a ${starterTurnName[wait.afterWaitRole].toLowerCase()} turn`
              : ""}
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
        <p className="text-2xs text-muted-foreground">
          Then a {starterTurnName[wait.afterWaitRole].toLowerCase()} turn starts.
        </p>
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
