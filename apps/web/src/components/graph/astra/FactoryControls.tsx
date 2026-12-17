// oxlint-disable t3code/no-untranslated-copy -- Astra graph uses English copy.
import { focusTime } from "@t3tools/client-runtime/state/focus";
import type { Task } from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGate } from "@t3tools/contracts";
import {
  ArrowRightIcon,
  BotIcon,
  HandIcon,
  MessageSquareIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState } from "react";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import type { GraphCommands } from "../GraphControls";
import { autonomyAction, autonomyOf, gateAction, optionName, type Lane } from "./factory";

export const gateKindName: Record<FactoryGate["kind"], string> = {
  plan_approval: "Plan approval",
  review: "Review",
  triage: "Triage",
  retry_limit: "Retry limit",
  andon: "Andon cord",
};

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
 * The stop a task is waiting at, with the answers it offers. An escalation is the Factory
 * pulling the cord on work it was running itself, so that one reads as a warning.
 */
export function GateCard({
  node,
  commands,
  locked = false,
  onOpenChat,
}: {
  node: Task;
  commands: GraphCommands;
  /** A teammate's gate is theirs to answer, even for someone who may edit the graph. */
  locked?: boolean;
  /** Present when the task has a chat to answer in. */
  onOpenChat?: (() => void) | undefined;
}) {
  const [note, setNote] = useState("");
  const readOnly = locked || commands.readOnly;
  const gate = node.gate ?? null;
  const escalated = !!node.escalated;
  if (!gate && !escalated) return null;
  const handedOver = escalated && autonomyOf(node) === "auto";
  const resolve = async (optionId: string) => {
    const action = gateAction(commands.environmentId, node, optionId, note);
    if (action && (await commands.submit(action))) setNote("");
  };
  // The recommended answer leads, so it is the first thing a keyboard reaches.
  const options = gate?.options.toSorted(
    (a, b) => Number(!!b.recommended) - Number(!!a.recommended),
  );
  return (
    <section
      data-task-gate={gate?.kind ?? "alert"}
      data-escalated={escalated || undefined}
      aria-label={escalated ? "Escalation" : "Gate"}
      className={cn(
        "min-w-0 space-y-3 rounded-lg border p-3",
        escalated ? "border-warning/35 bg-warning/8" : "border-info/25 bg-info/5",
      )}
    >
      <div className="flex items-center gap-2 text-xs">
        <h3
          className={cn(
            "flex min-w-0 items-center gap-1.5 font-semibold",
            escalated ? "text-warning-foreground" : "text-info-foreground",
          )}
        >
          {escalated ? (
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <HandIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          {handedOver ? (
            <>
              Auto
              <ArrowRightIcon aria-label="to" className="size-3 shrink-0" />
              Needs you
            </>
          ) : escalated ? (
            "Needs you"
          ) : (
            "Waiting on you"
          )}
        </h3>
        {gate ? (
          <span className="truncate text-muted-foreground">{gateKindName[gate.kind]}</span>
        ) : null}
        {gate && focusTime(gate.raisedAt, true) ? (
          <time
            dateTime={gate.raisedAt}
            className="ms-auto shrink-0 text-2xs text-muted-foreground tabular-nums"
          >
            {focusTime(gate.raisedAt, true)}
          </time>
        ) : null}
      </div>
      <p dir="auto" className="text-sm leading-snug font-medium wrap-anywhere">
        {gate?.question.trim() || "The agent stopped and is waiting on your answer in its chat."}
      </p>
      {gate && options?.length ? (
        <>
          {readOnly ? null : (
            <Input
              size="sm"
              value={note}
              maxLength={500}
              disabled={commands.busy}
              onChange={(e) => setNote(e.currentTarget.value)}
              aria-label="Note for the agent"
              placeholder="Add a note for the agent (optional)"
            />
          )}
          <div className="flex flex-wrap gap-1.5">
            {options.map((option) => (
              <Button
                key={option.id}
                size="sm"
                variant={option.recommended ? "default" : "outline"}
                data-gate-option={option.id}
                data-gate-effect={option.effect}
                data-recommended={option.recommended ? "" : undefined}
                disabled={commands.busy || readOnly}
                onClick={() => void resolve(option.id)}
              >
                {optionName(option)}
                {option.recommended ? (
                  <span className="text-2xs font-normal opacity-80">Recommended</span>
                ) : null}
              </Button>
            ))}
          </div>
        </>
      ) : onOpenChat ? (
        <Button size="sm" variant="outline" disabled={commands.busy} onClick={onOpenChat}>
          <MessageSquareIcon />
          Answer in chat
        </Button>
      ) : null}
    </section>
  );
}
