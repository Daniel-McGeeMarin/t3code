// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import type { FactoryTaskSnapshot } from "@t3tools/contracts/factory";
import {
  canInterruptWait,
  canReopenTask,
  deliveryPrLink,
  deliveryStageElapsed,
  evictionAction,
  isParkablePlanTask,
  isReleasePaused,
  releasePauseReason,
  replyAction,
  taskProgress,
} from "@t3tools/client-runtime/state/factory-board";
import { taskAnswers, taskStopKey } from "@t3tools/client-runtime/state/factory-overview";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import type { Task } from "@t3tools/client-runtime/state/task-graph";
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CirclePauseIcon,
  HandIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  SendIcon,
  SunriseIcon,
  UserRoundIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { RunStateBadge, shownDeliveryPhase } from "./TaskRun";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Textarea } from "../../ui/textarea";
import { Input } from "../../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import type { GraphCommands } from "../GraphControls";
import { incidentTheme, ToneDot, toneText } from "../../watch/incidentLook";
import { autonomyAction, autonomyOf, type Lane, type Ownership } from "./factory";

export const laneName: Record<Lane, string> = {
  repair: "Repair",
  product: "Product",
  hardening: "Hardening",
};

const stageName: Record<NonNullable<Task["deliveryStage"]>, string> = {
  intent: "Ship intent",
  pr_verified: "PR verified",
  awaiting_review: "Awaiting review",
  enqueue_pending: "Queueing",
  enqueued: "In merge queue",
  merged: "Merged",
  evicted: "Evicted from queue",
  superseded: "Superseded",
};

type OwnedTask = Pick<Task, "id" | "autonomy"> & Partial<Pick<Task, "mode" | "revision">>;

/** Hands a task to the Factory or takes it back. The change is the task's own, so it saves at once. */
export function AutonomyToggle({
  node,
  commands,
  dense = false,
}: {
  node: OwnedTask;
  commands: GraphCommands;
  /** Tighter sides, for a card as narrow as the thread details. */
  dense?: boolean;
}) {
  const value = autonomyOf(node);
  return (
    <ToggleGroup
      aria-label="Who runs this task"
      data-task-autonomy={value}
      className="shrink-0"
      size={dense ? "segmented-dense" : "segmented"}
      value={[value]}
      disabled={commands.busy || commands.readOnly}
      onValueChange={(values) => {
        const next = values[0];
        if ((next === "auto" || next === "human") && next !== value)
          void commands.submit(autonomyAction(commands.environmentId, node, next));
      }}
    >
      <Toggle value="auto" aria-label="Auto: the Factory runs and ships it">
        Auto
      </Toggle>
      <Toggle value="human" aria-label="Human: it waits for you">
        Human
      </Toggle>
    </ToggleGroup>
  );
}

const ownerCopy: Record<Ownership, { title: string; icon: typeof BotIcon; tone: string }> = {
  auto: {
    title: "Autonomous",
    icon: BotIcon,
    tone: "bg-(--incident-live)/15 text-(--incident-live)",
  },
  human: { title: "Yours", icon: UserRoundIcon, tone: "bg-foreground text-background" },
  escalated: {
    title: "Needs you",
    icon: HandIcon,
    tone: "bg-status-attention/15 text-status-attention",
  },
};

/** Who has this task, in words and one color, with the switch that hands it over. */
export function OwnerPanel({
  node,
  owner,
  commands,
  editable = true,
}: {
  node: OwnedTask;
  owner: Ownership;
  commands: GraphCommands;
  editable?: boolean;
}) {
  const { title, icon: Icon, tone } = ownerCopy[owner];
  const auto = autonomyOf(node) === "auto";
  const body =
    owner === "escalated"
      ? auto
        ? "The Factory stopped to ask you"
        : "It is waiting for your answer"
      : auto
        ? "The Factory runs and ships it"
        : "It moves when you move it";
  return (
    <section
      aria-label="Who has this task"
      data-task-owner-panel={owner}
      className="@container/owner min-w-0 rounded-lg border border-(--incident-line) bg-(--incident-well) py-1.5 ps-2 pe-1.5"
    >
      <div className="flex min-w-0 items-center gap-2.5 @max-2xs/owner:gap-2">
        <span
          aria-hidden
          className={cn(
            "flex size-7 shrink-0 items-center justify-center rounded-md @max-2xs/owner:size-6",
            tone,
          )}
        >
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs/4 font-semibold">{title}</p>
          <p className="text-2xs/4 text-secondary-label @max-2xs/owner:sr-only">{body}</p>
        </div>
        {editable ? <AutonomyToggle node={node} commands={commands} /> : null}
      </div>
    </section>
  );
}

/** What is happening to a task right now, in one sentence, with what the agent was asked to do. */
export function ProgressLine({
  task,
  blockers = 0,
  detail: explained = true,
  className,
}: {
  task: Parameters<typeof taskProgress>[0];
  blockers?: number;
  /** Off where the section below already explains it. */
  detail?: boolean;
  className?: string;
}) {
  const { headline, detail, tone, since } = taskProgress(task, blockers);
  return (
    <div data-task-progress={tone} className={cn("min-w-0 space-y-0.5", className)}>
      <p className="flex min-w-0 items-baseline gap-2 text-sm/5 font-medium">
        <ToneDot tone={tone} className="self-center" />
        <span className="min-w-0 flex-1 wrap-anywhere">{headline}</span>
        {since ? <Elapsed at={since} /> : null}
      </p>
      {explained && detail ? (
        <p
          dir="auto"
          className="line-clamp-2 ps-3.5 text-xs/4.5 wrap-anywhere text-secondary-label"
        >
          {detail}
        </p>
      ) : null}
    </div>
  );
}

/** It ticks alone, so the panel around it does not render every second. */
function Elapsed({ at }: { at: string }) {
  const elapsed = deliveryStageElapsed(at, useNowSecond());
  return elapsed ? (
    <SharedTooltipTrigger
      label={`Since ${focusTime(at, true)}`}
      render={
        <time
          dateTime={at}
          className="shrink-0 font-mono text-xs font-normal text-secondary-label tabular-nums"
        />
      }
    >
      {elapsed}
    </SharedTooltipTrigger>
  ) : null;
}

const pill = "rounded-full bg-foreground/5 px-2 py-0.5 text-2xs font-medium whitespace-nowrap";

/** Where the Factory has a task: its lane, which attempt this is, and how far delivery got. */
export function FactoryMeta({
  node,
}: {
  node: Pick<Task, "lane" | "attemptNum" | "deliveryStage" | "state" | "delivery" | "waitOnTasks">;
}) {
  const { lane, attemptNum } = node;
  // A live phase is on the task's state badge. The older stage pill would say it twice.
  const deliveryStage = shownDeliveryPhase(node) ? null : node.deliveryStage;
  return (
    <>
      {lane ? (
        <span data-task-lane={lane} className={pill}>
          {laneName[lane]} lane
        </span>
      ) : null}
      {attemptNum ? (
        <span
          data-task-attempt={attemptNum}
          className={cn(pill, "tabular-nums", attemptNum > 1 && "text-foreground")}
        >
          Attempt {attemptNum}
        </span>
      ) : null}
      {deliveryStage ? (
        <span
          data-task-delivery={deliveryStage}
          className={cn(
            pill,
            deliveryStage === "merged" && "bg-success/10 text-success-foreground",
            deliveryStage === "evicted" && "bg-warning/15 text-warning-foreground",
          )}
        >
          {stageName[deliveryStage]}
        </span>
      ) : null}
    </>
  );
}

/**
 * The question a task stopped on, answered in place. A Factory task takes the reply
 * itself: one of the answers it offered, typed text, or both. Any other task that raised
 * its hand is answered in its chat.
 */
export function NeedsYouCard({
  node,
  commands,
  locked = false,
  title,
  onOpenTask,
  onOpenChat,
  onSent,
  collapsible = false,
  collapsed: controlledCollapsed,
  onCollapsedChange,
}: {
  node: Task | FactoryTaskSnapshot;
  commands: GraphCommands;
  /** A teammate's question is theirs to answer, even for someone who may edit the graph. */
  locked?: boolean;
  /** The task by name, where the page around the card does not say which one stopped. */
  title?: string | undefined;
  onOpenTask?: (() => void) | undefined;
  /** The Factory can take the task back at once, and the card goes with it. A page can keep word of it. */
  onSent?: (answer: string) => void;
  /** Present when the task has a chat to answer in. */
  onOpenChat?: (() => void) | undefined;
  collapsible?: boolean;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}) {
  const [draft, setDraft] = useState<{ stop: string; text: string } | null>(null);
  const [sent, setSent] = useState<{ stop: string; answer: string } | null>(null);
  const [collapsedState, setCollapsedState] = useState<{ stop: string; collapsed: boolean } | null>(
    null,
  );
  const stop = taskStopKey(node);
  const text = draft?.stop === stop ? draft.text : "";
  const localCollapsed = collapsedState?.stop === stop ? collapsedState.collapsed : false;
  const collapsed = collapsible && (controlledCollapsed ?? localCollapsed);
  const contentId = useId();
  const waiting = node.state === "waiting_human";
  const mess = waiting && node.pauseKind === "mess_report";
  if (!waiting && !("escalated" in node && node.escalated)) return null;
  const readOnly = locked || commands.readOnly;
  const recommended = node.humanRecommended?.trim() || null;
  // The recommended answer leads, so it is the first thing a keyboard reaches.
  const answers = taskAnswers(node);
  const reply = async (option?: string) => {
    const action = replyAction(commands.environmentId, node.id, { option, text });
    if (!action || !(await commands.submit(action))) return;
    const answer = option ?? text.trim();
    setSent({ stop, answer });
    onSent?.(answer);
    setDraft(null);
  };
  const question =
    node.humanQuestion?.trim() || "The agent stopped and is waiting on your answer in its chat.";
  const tone = mess ? "critical" : "attention";
  const heading = (
    <span className={cn("flex shrink-0 items-center gap-2 whitespace-nowrap", toneText[tone])}>
      <ToneDot tone={tone} />
      {mess ? "Mess report" : "Needs you"}
      {("mode" in node ? autonomyOf(node) : node.autonomy) === "auto" ? (
        <span className="font-normal text-secondary-label @max-sm/decision:sr-only">
          from an autonomous task
        </span>
      ) : null}
    </span>
  );
  const damage = mess
    ? [
        ["What broke", node.whatBroke?.trim() || node.messSummary?.trim()],
        ["Blast radius", node.blastRadius?.trim()],
      ].filter(([, value]) => value)
    : [];
  const answered = sent?.stop === stop ? sent : null;
  return (
    <section
      data-task-reply={waiting ? "factory" : "chat"}
      data-pause-kind={node.pauseKind ?? undefined}
      aria-label="Needs you"
      className={cn(
        incidentTheme,
        "@container/decision min-w-0 rounded-lg border bg-(--incident-panel)",
        answered
          ? "border-(--incident-line)"
          : mess
            ? "border-status-critical/50"
            : "border-status-attention/45",
      )}
    >
      <h3 className="text-xs font-semibold">
        {collapsible ? (
          <button
            type="button"
            className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-left hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            aria-expanded={!collapsed}
            aria-controls={contentId}
            onClick={() => {
              if (controlledCollapsed === undefined)
                setCollapsedState({ stop, collapsed: !collapsed });
              onCollapsedChange?.(!collapsed);
            }}
          >
            {heading}
            {collapsed && (
              <bdi className="min-w-0 flex-1 truncate font-normal text-foreground">
                {title ?? question}
              </bdi>
            )}
            <span className="ms-auto flex shrink-0 items-center gap-1 font-medium text-secondary-label">
              {collapsed ? "Expand" : "Collapse"}
              {collapsed ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronUpIcon className="size-3.5" />
              )}
            </span>
          </button>
        ) : (
          <span className="flex min-w-0 items-center gap-2 px-3.5 pt-3 pb-2">
            {heading}
            {onOpenChat && waiting && !readOnly ? (
              <span className="-my-1 ms-auto flex shrink-0">
                <Button
                  size="xs"
                  variant="ghost-muted"
                  disabled={commands.busy}
                  onClick={onOpenChat}
                >
                  <MessageSquareIcon />
                  Open chat
                </Button>
              </span>
            ) : null}
          </span>
        )}
      </h3>
      <div
        id={contentId}
        hidden={collapsed}
        className={cn("space-y-3", collapsible ? "px-3 pb-3" : "px-3.5 pb-3.5")}
      >
        <div className="space-y-1">
          {title ? (
            onOpenTask ? (
              <button
                type="button"
                className="max-w-full cursor-pointer truncate rounded-sm text-start text-xs text-secondary-label underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                onClick={onOpenTask}
              >
                <bdi>{title}</bdi>
              </button>
            ) : (
              <p dir="auto" className="truncate text-xs text-secondary-label">
                {title}
              </p>
            )
          ) : null}
          <p dir="auto" className="max-w-[72ch] text-sm/5 font-semibold wrap-anywhere">
            {question}
          </p>
        </div>
        {damage.length ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 border-y @max-sm/decision:grid-cols-1 border-(--incident-line) py-2.5 text-xs/4.5">
            {damage.map(([name, value]) => (
              <div
                key={name}
                className="col-span-2 grid grid-cols-subgrid @max-sm/decision:col-span-1"
              >
                <dt className="text-secondary-label">{name}</dt>
                <dd dir="auto" className="wrap-anywhere">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {answered ? (
          <div
            data-reply-sent=""
            className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs/4.5"
          >
            <p role="status" className="flex min-w-0 flex-1 basis-48 items-start gap-2">
              <CheckIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", toneText.live)} />
              <span className="min-w-0 wrap-anywhere">
                Sent: <bdi className="font-medium">{answered.answer}</bdi>
                <span className="text-secondary-label"> The agent picks it up from here.</span>
              </span>
            </p>
            <Button size="xs" variant="ghost-muted" onClick={() => setSent(null)}>
              Change answer
            </Button>
          </div>
        ) : waiting ? (
          <>
            {answers.length ? (
              <ol aria-label="Answers" className="space-y-1.5">
                {answers.map(({ option, letter, recommended: best }) => (
                  <li key={option}>
                    <button
                      type="button"
                      data-reply-option={option}
                      data-recommended={best ? "" : undefined}
                      disabled={commands.busy || readOnly}
                      className={cn(
                        "flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 text-start text-sm/5 transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-60",
                        best
                          ? "border-primary bg-primary font-medium text-primary-foreground not-disabled:hover:bg-primary/90"
                          : "border-(--incident-line) not-disabled:hover:border-foreground/30 not-disabled:hover:bg-(--incident-well)",
                      )}
                      onClick={() => void reply(option)}
                    >
                      <span aria-hidden className="shrink-0 font-mono opacity-70">
                        {letter}
                      </span>
                      {/* A long answer takes the whole line, and the mark drops under it. */}
                      <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3">
                        <bdi className="max-w-full min-w-0 wrap-anywhere">{option}</bdi>
                        {best ? (
                          <span className="shrink-0 text-2xs/5 font-semibold">Recommended</span>
                        ) : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            ) : null}
            {recommended && !answers.some(({ option }) => option === recommended) ? (
              <p dir="auto" className="text-xs wrap-anywhere text-secondary-label">
                The agent recommends: <bdi className="text-foreground">{recommended}</bdi>
              </p>
            ) : null}
            {readOnly ? null : (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  void reply();
                }}
              >
                <Input
                  size="sm"
                  value={text}
                  disabled={commands.busy}
                  onChange={(event) => setDraft({ stop, text: event.currentTarget.value })}
                  aria-label="Reply to the agent"
                  placeholder={
                    answers.length ? "Add a note, or answer in your words" : "Your answer"
                  }
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  disabled={commands.busy || !text.trim()}
                >
                  <SendIcon />
                  Reply
                </Button>
              </form>
            )}
            {!readOnly && isParkablePlanTask(node) ? (
              <Button
                size="sm"
                variant="outline"
                data-park-plan={node.id}
                disabled={commands.busy}
                onClick={() =>
                  void commands.submit({
                    environmentId: commands.environmentId,
                    nodeId: node.id,
                    action: "park",
                    ...("revision" in node && typeof node.revision === "number"
                      ? { expectedRevision: node.revision }
                      : {}),
                  })
                }
              >
                <CirclePauseIcon />
                Park plan
              </Button>
            ) : null}
          </>
        ) : null}
        {onOpenChat && (!waiting || readOnly) ? (
          <Button size="sm" variant="outline" disabled={commands.busy} onClick={onOpenChat}>
            <MessageSquareIcon />
            Answer in chat
          </Button>
        ) : null}
      </div>
    </section>
  );
}

export function FactoryThreadStatus({
  task,
  commands,
  scopeKey,
}: {
  task: Task | FactoryTaskSnapshot | null;
  commands: GraphCommands;
  scopeKey?: string;
}) {
  const [collapsedQuestions, setCollapsedQuestions] = useState(() => new Set<string>());
  if (!task) return null;
  if (task.state === "waiting_human") {
    const questionKey = `${scopeKey ?? ""}\0${taskStopKey(task)}`;
    const collapsed = collapsedQuestions.has(questionKey);
    return (
      <div className="max-h-[35dvh] space-y-1 overflow-y-auto rounded-lg bg-background pb-1">
        <NeedsYouCard
          key={questionKey}
          node={task}
          commands={commands}
          collapsible
          collapsed={collapsed}
          onCollapsedChange={(next) => {
            setCollapsedQuestions((previous) => {
              const updated = new Set(previous);
              if (next) updated.add(questionKey);
              else updated.delete(questionKey);
              return updated;
            });
          }}
        />
        {!collapsed && !commands.readOnly && (
          <p className="text-xs text-muted-foreground">
            Answer here or in the chat below. Either one starts the next turn.
          </p>
        )}
      </div>
    );
  }
  if (task.state !== "waiting_release" && task.state !== "done" && task.state !== "parked")
    return null;
  const pr = deliveryPrLink(task);
  const pauseReason = isReleasePaused(task) ? releasePauseReason(task) : null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-background py-1 text-xs">
      <RunStateBadge task={task} />
      <FactoryMeta node={task} />
      {pr && (
        <a
          className="underline tabular-nums"
          href={pr.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          {pr.number === null ? "View pull request" : `PR #${pr.number}`}
        </a>
      )}
      {pauseReason && (
        <span
          data-pause-reason=""
          dir="auto"
          className="line-clamp-2 min-w-0 wrap-anywhere text-warning-foreground"
        >
          {pauseReason}
        </span>
      )}
      {canInterruptWait(task) ? (
        <>
          <ReopenTurn node={task} commands={commands} title="Resume turn" />
          {!commands.readOnly && (
            <span className="text-muted-foreground">
              {task.waitOnTasks?.length
                ? "Type below to start a new leased Factory turn (linked tasks keep running)."
                : "Type below to start a new leased emergency turn (supersedes unmerged PR wait)."}
            </span>
          )}
        </>
      ) : task.state === "waiting_release" ? (
        !commands.readOnly && (
          <span className="text-muted-foreground">
            Shipping continues while you chat (Q&A only; release stays active).
          </span>
        )
      ) : (
        <>
          <ReopenTurn node={task} commands={commands} title="Start follow-up turn" />
          {!commands.readOnly && (
            <span className="text-muted-foreground">
              Type below to continue in a new Factory turn.
            </span>
          )}
        </>
      )}
    </div>
  );
}

/** Wakes a sleeping task now instead of at the hour it set for itself. */
export function WakeButton({
  node,
  commands,
  size = "sm",
  primary = false,
}: {
  primary?: boolean;
  node: Pick<Task, "id" | "state" | "title">;
  commands: GraphCommands;
  size?: "sm" | "xs";
}) {
  if (node.state !== "sleeping") return null;
  return (
    <Button
      size={size}
      variant={primary ? "default" : "outline"}
      data-task-wake={node.id}
      aria-label={primary ? "Wake now" : `Wake ${node.title}`}
      disabled={commands.busy || commands.readOnly}
      onClick={() =>
        void commands.submit({
          environmentId: commands.environmentId,
          action: "wake_task",
          taskId: node.id,
        })
      }
    >
      <SunriseIcon />
      {primary ? "Wake now" : "Wake"}
    </Button>
  );
}

export function NewTurnButton({
  taskId,
  commands,
  onOpen,
  iconOnly = false,
}: {
  /** For a row whose title needs the room. The menu still spells it out. */
  iconOnly?: boolean;
  taskId: string;
  commands: GraphCommands;
  onOpen: () => void;
}) {
  const [open, setOpen] = useState(false);
  if (commands.readOnly) return null;
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <MenuTrigger
        render={
          <Button
            size={iconOnly ? "icon-xs" : "xs-multiline"}
            variant={iconOnly ? "ghost-muted" : "outline"}
            type="button"
            className="min-w-0"
            aria-label={iconOnly ? "New turn + Lineup" : undefined}
            disabled={commands.busy}
          />
        }
      >
        {iconOnly ? <RotateCcwIcon /> : "New turn + Lineup"}
      </MenuTrigger>
      <MenuPopup align="start" width="content" aria-label="New turn + Lineup">
        <MenuItem
          closeOnClick={false}
          disabled={commands.busy}
          onClick={async () => {
            if (
              await commands.submit({
                action: "reopen_in_lineup",
                taskId,
                environmentId: commands.environmentId,
                reuse_thread: true,
              })
            ) {
              setOpen(false);
              onOpen();
            }
          }}
        >
          Continue from last turn's chat
        </MenuItem>
        <MenuItem
          closeOnClick={false}
          disabled={commands.busy}
          onClick={async () => {
            if (
              await commands.submit({
                action: "reopen_in_lineup",
                taskId,
                environmentId: commands.environmentId,
                reuse_thread: false,
              })
            ) {
              setOpen(false);
              onOpen();
            }
          }}
        >
          Start new turn in new chat
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function ThreadReuseChoices({
  disabled,
  value = true,
  onSelect,
}: {
  disabled: boolean;
  value?: boolean;
  onSelect: (reuseThread: boolean) => void | Promise<void>;
}) {
  const options = [
    [true, "Continue from last turn's chat"],
    [false, "Start new turn in new chat"],
  ] as const;
  return (
    <div role="radiogroup" aria-label="Chat for the new turn" className="grid gap-1">
      {options.map(([reuseThread, label]) => (
        <button
          key={label}
          type="button"
          role="radio"
          aria-checked={value === reuseThread}
          disabled={disabled}
          className={cn(
            "flex min-h-9 items-center gap-2 rounded-md px-2.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            value === reuseThread
              ? "bg-foreground/10 text-foreground"
              : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
          )}
          onClick={() => void onSelect(reuseThread)}
        >
          <CheckIcon
            aria-hidden
            className={cn("size-3.5 shrink-0", value !== reuseThread && "opacity-0")}
          />
          {label}
        </button>
      ))}
    </div>
  );
}

export function EvictTurn({ node, commands }: { node: Task; commands: GraphCommands }) {
  const action = evictionAction(node);
  if (!action || commands.readOnly) return null;
  return (
    <EvictionForm key={node.id + action} action={action} taskId={node.id} commands={commands} />
  );
}

function EvictionForm({
  action,
  taskId,
  commands,
}: {
  action: "evict_main" | "evict_mq";
  taskId: string;
  commands: GraphCommands;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("A fix is needed before release.");
  const [brief, setBrief] = useState(
    "Investigate the issue, fix it and verify the change before shipping again.",
  );
  const main = action === "evict_main";
  if (!open)
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={commands.busy}
        onClick={() => setOpen(true)}
      >
        <RotateCcwIcon />
        Evict + follow-up turn
      </Button>
    );
  return (
    <form
      className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs"
      onSubmit={async (event) => {
        event.preventDefault();
        if (commands.busy || !reason.trim() || !brief.trim()) return;
        if (
          await commands.submit({
            action: "intervene_task",
            taskId,
            environmentId: commands.environmentId,
            interveneAction: action,
            reason: reason.trim(),
            brief: brief.trim(),
          })
        )
          setOpen(false);
      }}
    >
      <h4 className="font-medium">
        {main
          ? "Revert from main and start a repair turn"
          : "Remove from the merge queue and start a repair turn"}
      </h4>
      <label className="grid gap-1">
        Reason
        <Input
          size="sm"
          maxLength={500}
          disabled={commands.busy}
          value={reason}
          onChange={(e) => setReason(e.currentTarget.value)}
        />
      </label>
      <label className="grid gap-1">
        Follow-up message
        <Textarea
          rows={3}
          maxLength={2000}
          disabled={commands.busy}
          value={brief}
          onChange={(e) => setBrief(e.currentTarget.value)}
        />
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          size="sm"
          variant="ghost"
          type="button"
          disabled={commands.busy}
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
        <Button
          size="sm"
          variant="destructive"
          type="submit"
          disabled={commands.busy || !reason.trim() || !brief.trim()}
        >
          {main ? "Revert from main + start turn" : "Evict from MQ + start turn"}
        </Button>
      </div>
    </form>
  );
}

const reopenReason = "Reopened from the task inspector";
/**
 * Starts another turn on a task that finished, was parked, or waits in a way a person may
 * interrupt. The Factory records why, so the reason is filled in and stays editable, and an
 * optional brief steers the new turn.
 */
export function ReopenTurn({
  node,
  commands,
  title = "Reopen turn",
}: {
  node: Pick<Task, "id" | "state" | "isEmergency" | "waitOnTasks">;
  commands: GraphCommands;
  title?: string;
}) {
  const initial = reopenReason;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(initial);
  const [brief, setBrief] = useState("");
  const [reuseThread, setReuseThread] = useState(true);
  if (!canReopenTask(node)) return null;
  const submit = async () => {
    if (!reason.trim()) return;
    const result = await commands.submit({
      environmentId: commands.environmentId,
      action: "intervene_task",
      taskId: node.id,
      interveneAction: "reopen_turn",
      reason: reason.trim(),
      reuse_thread: reuseThread,
      ...(brief.trim() ? { brief: brief.trim() } : {}),
    });
    if (!result) return;
    setOpen(false);
    setReason(initial);
    setBrief("");
    setReuseThread(true);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            data-task-reopen={node.id}
            disabled={commands.busy || commands.readOnly}
          />
        }
      >
        <RotateCcwIcon />
        {title}
      </PopoverTrigger>
      <PopoverPopup align="start" width="md" aria-label={title}>
        <form
          className="space-y-2.5 text-xs"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <p className="text-muted-foreground">Starts a new turn on this task.</p>
          <ThreadReuseChoices
            value={reuseThread}
            disabled={commands.busy}
            onSelect={setReuseThread}
          />
          <Input
            size="sm"
            value={reason}
            maxLength={500}
            disabled={commands.busy}
            onChange={(event) => setReason(event.currentTarget.value)}
            aria-label="Reason"
            placeholder="Why reopen it?"
          />
          <Input
            size="sm"
            value={brief}
            maxLength={2000}
            disabled={commands.busy}
            onChange={(event) => setBrief(event.currentTarget.value)}
            aria-label="Brief for the new turn"
            placeholder="Brief for the new turn (optional)"
          />
          <div className="flex justify-end">
            <Button
              type="submit"
              size="sm"
              disabled={commands.busy || commands.readOnly || !reason.trim()}
            >
              {title}
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}
