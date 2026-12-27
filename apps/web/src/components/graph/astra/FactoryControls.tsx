// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import type { FactoryTaskSnapshot } from "@t3tools/contracts/factory";
import {
  deliveryPrLink,
  evictionAction,
  isParkablePlanTask,
  isReleasePaused,
  releasePauseReason,
  replyAction,
} from "@t3tools/client-runtime/state/factory-board";
import type { Task } from "@t3tools/client-runtime/state/task-graph";
import {
  ArrowRightIcon,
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
  TriangleAlertIcon,
} from "lucide-react";
import { useId, useState } from "react";
import { RunStateBadge, shownDeliveryPhase } from "./TaskRun";
import { cn } from "../../../lib/utils";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Textarea } from "../../ui/textarea";
import { Input } from "../../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import type { GraphCommands } from "../GraphControls";
import { autonomyAction, autonomyOf, type Lane } from "./factory";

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

/** Hands a task to the Factory or takes it back. The change is the task's own, so it saves at once. */
export function AutonomyToggle({ node, commands }: { node: Task; commands: GraphCommands }) {
  const value = autonomyOf(node);
  return (
    <ToggleGroup
      aria-label="Who runs this task"
      data-task-autonomy={value}
      className="shrink-0"
      value={[value]}
      disabled={commands.busy}
      onValueChange={(values) => {
        const next = values[0];
        if ((next === "auto" || next === "human") && next !== value)
          void commands.submit(autonomyAction(commands.environmentId, node, next));
      }}
    >
      <Toggle value="auto" aria-label="Auto: the Factory runs and ships it">
        <BotIcon className="size-3.5" />
        Auto
      </Toggle>
      <Toggle value="human" aria-label="Human: it waits for you">
        <HandIcon className="size-3.5" />
        Human
      </Toggle>
    </ToggleGroup>
  );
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
  onOpenChat,
  collapsible = false,
  collapsed: controlledCollapsed,
  onCollapsedChange,
}: {
  node: Task | FactoryTaskSnapshot;
  commands: GraphCommands;
  /** A teammate's question is theirs to answer, even for someone who may edit the graph. */
  locked?: boolean;
  /** Present when the task has a chat to answer in. */
  onOpenChat?: (() => void) | undefined;
  collapsible?: boolean;
  collapsed?: boolean;
  onCollapsedChange?: (collapsed: boolean) => void;
}) {
  const [text, setText] = useState("");
  const [localCollapsed, setLocalCollapsed] = useState(false);
  const collapsed = collapsible && (controlledCollapsed ?? localCollapsed);
  const contentId = useId();
  const waiting = node.state === "waiting_human";
  const mess = waiting && node.pauseKind === "mess_report";
  if (!waiting && !("escalated" in node && node.escalated)) return null;
  const readOnly = locked || commands.readOnly;
  const recommended = node.humanRecommended?.trim() || null;
  // The recommended answer leads, so it is the first thing a keyboard reaches.
  const options = (node.humanOptions ?? []).toSorted(
    (a, b) => Number(b === recommended) - Number(a === recommended),
  );
  const reply = async (option?: string) => {
    const action = replyAction(commands.environmentId, node.id, { option, text });
    if (action && (await commands.submit(action))) setText("");
  };
  const question =
    node.humanQuestion?.trim() || "The agent stopped and is waiting on your answer in its chat.";
  const title = (
    <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
      <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
      {("mode" in node ? autonomyOf(node) : node.autonomy) === "auto" && (
        <>
          Auto
          <ArrowRightIcon aria-label="to" className="size-3 shrink-0" />
        </>
      )}
      Needs you
      {mess ? (
        <Badge size="sm" variant="destructive">
          Mess Report
        </Badge>
      ) : null}
    </span>
  );
  const damage = mess
    ? [
        ["What broke", node.whatBroke?.trim() || node.messSummary?.trim()],
        ["Blast radius", node.blastRadius?.trim()],
      ].filter(([, value]) => value)
    : [];
  return (
    <section
      data-task-reply={waiting ? "factory" : "chat"}
      data-pause-kind={node.pauseKind ?? undefined}
      aria-label="Needs you"
      className={cn(
        "min-w-0 rounded-lg border",
        mess ? "border-destructive/40 bg-destructive/8" : "border-warning/35 bg-warning/8",
      )}
    >
      <h3
        className={cn(
          "text-xs font-semibold",
          mess ? "text-destructive-foreground" : "text-warning-foreground",
        )}
      >
        {collapsible ? (
          <button
            type="button"
            className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-left hover:bg-foreground/5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            aria-expanded={!collapsed}
            aria-controls={contentId}
            onClick={() => {
              if (controlledCollapsed === undefined) setLocalCollapsed(!collapsed);
              onCollapsedChange?.(!collapsed);
            }}
          >
            {title}
            {collapsed && (
              <>
                <span aria-hidden>·</span>
                <bdi className="min-w-0 flex-1 truncate font-normal text-foreground">
                  {question}
                </bdi>
              </>
            )}
            <span className="ms-auto flex shrink-0 items-center gap-1 font-medium">
              {collapsed ? "Expand" : "Collapse"}
              {collapsed ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronUpIcon className="size-3.5" />
              )}
            </span>
          </button>
        ) : (
          <span className="block p-3">{title}</span>
        )}
      </h3>
      <div id={contentId} hidden={collapsed} className="space-y-3 px-3 pb-3">
        <p dir="auto" className="text-sm leading-snug font-medium wrap-anywhere">
          {question}
        </p>
        {damage.length ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {damage.map(([name, value]) => (
              <div key={name} className="col-span-2 grid grid-cols-subgrid">
                <dt className="text-muted-foreground">{name}</dt>
                <dd dir="auto" className="wrap-anywhere">
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        {waiting ? (
          <>
            {options.length ? (
              <div className="flex flex-wrap gap-1.5">
                {options.map((option) => (
                  <Button
                    key={option}
                    size="sm-multiline"
                    className="max-w-full justify-start text-left"
                    variant={option === recommended ? "default" : "outline"}
                    data-reply-option={option}
                    data-recommended={option === recommended ? "" : undefined}
                    disabled={commands.busy || readOnly}
                    onClick={() => void reply(option)}
                  >
                    <bdi className="min-w-0 wrap-anywhere">{option}</bdi>
                    {option === recommended ? (
                      <span className="shrink-0 text-2xs font-normal opacity-80">Recommended</span>
                    ) : null}
                  </Button>
                ))}
              </div>
            ) : null}
            {recommended && !options.includes(recommended) ? (
              <p dir="auto" className="text-xs wrap-anywhere text-muted-foreground">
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
                  onChange={(event) => setText(event.currentTarget.value)}
                  aria-label="Reply to the agent"
                  placeholder={options.length ? "Note or reply" : "Write your answer"}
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
  focusComposer,
  scopeKey,
}: {
  task: Task | FactoryTaskSnapshot | null;
  commands: GraphCommands;
  focusComposer?: () => void;
  scopeKey?: string;
}) {
  const [collapsedQuestions, setCollapsedQuestions] = useState(() => new Set<string>());
  if (!task) return null;
  if (task.state === "waiting_human") {
    const questionKey = `${scopeKey ?? ""}\0${task.id}\0${task.humanQuestion?.trim() ?? ""}`;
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
            Reply here or send a message in chat to resume the next Factory turn.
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
      {task.state === "waiting_release" ? (
        focusComposer &&
        !commands.readOnly && (
          <>
            <Button type="button" size="xs" variant="outline" onClick={focusComposer}>
              Start follow-up turn
            </Button>
            <span className="text-muted-foreground">
              Send a chat message while delivery continues.
            </span>
          </>
        )
      ) : (
        <ReopenTurn node={task} commands={commands} title="Start follow-up turn" />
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
}: {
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
            size="xs-multiline"
            variant="outline"
            type="button"
            className="min-w-0"
            disabled={commands.busy}
          />
        }
      >
        New turn + Lineup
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
 * Starts another turn on a task that finished or was parked. The Factory records why, so
 * the reason is filled in and stays editable, and an optional brief steers the new turn.
 */
export function ReopenTurn({
  node,
  commands,
  title = "Reopen turn",
}: {
  node: Pick<Task, "id" | "state">;
  commands: GraphCommands;
  title?: string;
}) {
  const initial = reopenReason;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(initial);
  const [brief, setBrief] = useState("");
  const [reuseThread, setReuseThread] = useState(true);
  if (node.state !== "done" && node.state !== "parked") return null;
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
