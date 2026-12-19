// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { replyAction } from "@t3tools/client-runtime/state/factory-board";
import type { Task } from "@t3tools/client-runtime/state/task-graph";
import {
  ArrowRightIcon,
  BotIcon,
  HandIcon,
  MessageSquareIcon,
  RotateCcwIcon,
  SendIcon,
  SunriseIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { Choice, type GraphCommands } from "../GraphControls";
import { autonomyAction, autonomyOf, type Lane } from "./factory";

export const laneName: Record<Lane, string> = {
  repair: "Repair",
  product: "Product",
  hardening: "Hardening",
};

const stageName: Record<NonNullable<Task["deliveryStage"]>, string> = {
  intent: "Ship intent",
  pr_verified: "PR verified",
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
export function FactoryMeta({ node }: { node: Task }) {
  const { lane, attemptNum, deliveryStage } = node;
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
}: {
  node: Task;
  commands: GraphCommands;
  /** A teammate's question is theirs to answer, even for someone who may edit the graph. */
  locked?: boolean;
  /** Present when the task has a chat to answer in. */
  onOpenChat?: (() => void) | undefined;
}) {
  const [text, setText] = useState("");
  const waiting = node.state === "waiting_human";
  if (!waiting && !node.escalated) return null;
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
  return (
    <section
      data-task-reply={waiting ? "factory" : "chat"}
      aria-label="Needs you"
      className="min-w-0 space-y-3 rounded-lg border border-warning/35 bg-warning/8 p-3"
    >
      <h3 className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-warning-foreground">
        <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
        {autonomyOf(node) === "auto" ? (
          <>
            Auto
            <ArrowRightIcon aria-label="to" className="size-3 shrink-0" />
            Needs you
          </>
        ) : (
          "Needs you"
        )}
      </h3>
      <p dir="auto" className="text-sm leading-snug font-medium wrap-anywhere">
        {node.humanQuestion?.trim() ||
          "The agent stopped and is waiting on your answer in its chat."}
      </p>
      {waiting ? (
        <>
          {options.length ? (
            <div className="flex flex-wrap gap-1.5">
              {options.map((option) => (
                <Button
                  key={option}
                  size="sm-multiline"
                  variant={option === recommended ? "default" : "outline"}
                  data-reply-option={option}
                  data-recommended={option === recommended ? "" : undefined}
                  disabled={commands.busy || readOnly}
                  onClick={() => void reply(option)}
                >
                  <bdi className="wrap-anywhere">{option}</bdi>
                  {option === recommended ? (
                    <span className="text-2xs font-normal opacity-80">Recommended</span>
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
                placeholder={
                  options.length ? "Add a note, or write your own answer" : "Write your answer"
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
        </>
      ) : null}
      {onOpenChat && (!waiting || readOnly) ? (
        <Button size="sm" variant="outline" disabled={commands.busy} onClick={onOpenChat}>
          <MessageSquareIcon />
          Answer in chat
        </Button>
      ) : null}
    </section>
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

const interventions = [
  { value: "evict_mq", label: "Remove from merge queue" },
  { value: "evict_main", label: "Evict from main" },
  { value: "unpause", label: "Unpause" },
] as const;

const reopenReason = "Reopened from the task inspector";

/**
 * Starts another turn on a task that finished or was parked. The Factory records why, so
 * the reason is filled in and stays editable, and an optional brief steers the new turn.
 */
export function ReopenTurn({
  node,
  commands,
  intervene = false,
}: {
  node: Task;
  commands: GraphCommands;
  intervene?: boolean;
}) {
  const [action, setAction] = useState<(typeof interventions)[number]["value"] | null>(null);
  const title = intervene ? "Intervene" : "Reopen turn";
  const initial = intervene ? "" : reopenReason;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState(initial);
  const [brief, setBrief] = useState("");
  if (node.state !== "done" && node.state !== "parked" && node.state !== "waiting_release")
    return null;
  const submit = async () => {
    const interveneAction = intervene ? action : "reopen_turn";
    if (!interveneAction || !reason.trim()) return;
    const result = await commands.submit({
      environmentId: commands.environmentId,
      action: "intervene_task",
      taskId: node.id,
      interveneAction,
      reason: reason.trim(),
      ...(!intervene && brief.trim() ? { brief: brief.trim() } : {}),
    });
    if (!result) return;
    setOpen(false);
    setAction(null);
    setReason(initial);
    setBrief("");
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="outline"
            data-task-reopen={intervene ? undefined : node.id}
            disabled={commands.busy || commands.readOnly}
          />
        }
      >
        {!intervene && <RotateCcwIcon />}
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
          {intervene ? (
            <Choice
              label="Release intervention"
              placeholder="Choose an action"
              value={action}
              options={interventions}
              onChange={setAction}
              disabled={commands.busy}
            />
          ) : (
            <p className="text-muted-foreground">Starts a new turn on this task.</p>
          )}
          <Input
            size="sm"
            value={reason}
            maxLength={500}
            disabled={commands.busy}
            onChange={(event) => setReason(event.currentTarget.value)}
            aria-label="Reason"
            placeholder={intervene ? "Why intervene?" : "Why reopen it?"}
          />
          {!intervene && (
            <Input
              size="sm"
              value={brief}
              maxLength={2000}
              disabled={commands.busy}
              onChange={(event) => setBrief(event.currentTarget.value)}
              aria-label="Brief for the new turn"
              placeholder="Brief for the new turn (optional)"
            />
          )}
          <div className="flex justify-end">
            <Button
              type="submit"
              size="sm"
              variant={intervene && action !== "unpause" ? "destructive" : "default"}
              disabled={
                commands.busy || commands.readOnly || !reason.trim() || (intervene && !action)
              }
            >
              {intervene
                ? (interventions.find((item) => item.value === action)?.label ?? title)
                : title}
            </Button>
          </div>
        </form>
      </PopoverPopup>
    </Popover>
  );
}
