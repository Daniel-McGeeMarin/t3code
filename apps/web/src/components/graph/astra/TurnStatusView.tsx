// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { remainingMs } from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import { landmark, type GraphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import { CheckIcon, MoonIcon } from "lucide-react";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import type { GraphCommands } from "../GraphControls";
import { TaskMarkdown } from "../TaskMarkdown";
import { ReopenTurn, WakeButton } from "./FactoryControls";
import { StarterMeta, WaitFor } from "./TaskRun";

const stages = [
  ["merged", "Merged"],
  ["dev_live", "Dev live"],
  ["prod_live", "Prod live"],
] as const;

function Countdown({ at, wake = false }: { at: string; wake?: boolean }) {
  const now = useNowSecond();
  const remaining = remainingMs(at, now);
  if (remaining === null) return null;
  return (
    <time
      dateTime={at}
      className="flex flex-wrap items-baseline justify-between gap-2 text-xs tabular-nums"
    >
      <span className="text-muted-foreground">
        {wake ? "Wake" : "Deadline"} · {focusTime(at, true)}
      </span>
      <strong className={cn("text-sm font-medium", remaining === 0 && "text-warning-foreground")}>
        {remaining ? `in ${watchClock(remaining)}` : wake ? "Wake due" : "Deadline reached"}
      </strong>
    </time>
  );
}

export function TurnStatusView({
  node,
  commands,
  locked,
  blockers,
  index,
  onPick,
}: {
  node: Task;
  commands: GraphCommands;
  locked: boolean;
  blockers: readonly string[];
  index: GraphIndex;
  onPick: (id: string) => void;
}) {
  const { state } = node;
  if (state === "sleeping")
    return (
      <section data-turn-status={state} className="space-y-3 border-y border-border/70 py-4">
        <h3 className="flex items-center gap-2 font-medium">
          <MoonIcon className="size-4 text-muted-foreground" />
          Sleeping
        </h3>
        {node.sleepReason && (
          <p dir="auto" className="wrap-anywhere text-foreground/85">
            {node.sleepReason}
          </p>
        )}
        {node.sleepUntil && <Countdown at={node.sleepUntil} wake />}
        {!locked && <WakeButton node={node} commands={commands} primary />}
      </section>
    );
  if (state === "waiting_release" && node.waitOnTasks?.length)
    return (
      <section data-turn-status={state} className="space-y-3 border-y border-border/70 py-4">
        <h3 className="font-medium">Waiting for all tasks to finish</h3>
        <div className="flex flex-wrap gap-1.5">
          {node.waitOnTasks.map((id) => {
            const task = index.tasks.get(id);
            return task ? (
              <Button key={id} variant="secondary" size="xs-multiline" onClick={() => onPick(id)}>
                <bdi className="line-clamp-2 wrap-anywhere">{landmark(task)}</bdi>
              </Button>
            ) : (
              <bdi key={id} className="text-xs wrap-anywhere">
                {id}
              </bdi>
            );
          })}
        </div>
        {!locked && <ReopenTurn node={node} commands={commands} />}
      </section>
    );
  if (state === "waiting_release")
    return (
      <section data-turn-status={state} className="space-y-3 border-y border-border/70 py-4">
        <h3 className="font-medium">Release progress</h3>
        <ol aria-label="Release milestones" className="flex gap-1.5 text-xs">
          {stages.map(([key, label]) => {
            const target = key === node.waitFor?.target;
            const confirmed = key === "merged" && node.deliveryStage === "merged";
            return (
              <li
                key={key}
                aria-current={target ? "step" : undefined}
                className={cn(
                  "flex flex-1 items-center gap-1 border-t-2 border-border pt-2 text-muted-foreground",
                  target && "border-cluster-sky font-medium text-cluster-sky",
                  confirmed && "border-success text-success-foreground",
                )}
              >
                {confirmed && <CheckIcon className="size-3" />}
                {label}
                {target && <span className="sr-only">Target</span>}
              </li>
            );
          })}
        </ol>
        {node.waitDeadlineAt && <Countdown at={node.waitDeadlineAt} />}
        <WaitFor task={node} compact />
        {!locked && (
          <div className="flex flex-wrap gap-2">
            <ReopenTurn node={node} commands={commands} />
            <ReopenTurn node={node} commands={commands} intervene />
          </div>
        )}
      </section>
    );
  if (state !== "unstarted" && state !== "ready") return <WaitFor task={node} />;
  const brief = node.factoryTask?.brief || node.description || node.starterPrompt;
  const acceptance = node.acceptance || node.factoryTask?.acceptance;
  return (
    <section data-turn-status={state} className="space-y-3 border-y border-border/70 py-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-medium">{state === "ready" ? "Ready" : "Not started"}</h3>
        <StarterMeta task={node} />
      </div>
      <div className="space-y-1">
        <h4 className="text-xs font-medium text-muted-foreground">Brief</h4>
        {brief ? (
          <TaskMarkdown text={brief} environmentId={commands.environmentId} />
        ) : (
          <p className="text-xs text-muted-foreground">No brief yet.</p>
        )}
      </div>
      {acceptance && (
        <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">Acceptance criteria</h4>
          <TaskMarkdown text={acceptance} environmentId={commands.environmentId} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        {blockers.length ? "Depends on" : "No open dependencies"}
        {blockers.map((id) => {
          const task = index.tasks.get(id);
          return (
            <Button key={id} variant="secondary" size="xs-multiline" onClick={() => onPick(id)}>
              <bdi className="line-clamp-2 wrap-anywhere">{task ? landmark(task) : id}</bdi>
            </Button>
          );
        })}
      </div>
      <WaitFor task={node} />
    </section>
  );
}
