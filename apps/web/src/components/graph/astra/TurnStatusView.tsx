// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  deliveryPipelineSteps,
  deliveryPrLink,
  deliveryStageElapsed,
  isReleasePaused,
  releasePauseReason,
  remainingMs,
  type DeliveryPipelineStep,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import { landmark, type GraphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import {
  CheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  FlagIcon,
  MoonIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import type { GraphCommands } from "../GraphControls";
import { TaskMarkdown } from "../TaskMarkdown";
import { EvictTurn, ReopenTurn, WakeButton } from "./FactoryControls";
import { RunStateBadge, StarterMeta, WaitFor } from "./TaskRun";

const stepTone: Record<DeliveryPipelineStep["status"], string> = {
  completed: "border-success text-success-foreground",
  active: "border-cluster-sky font-medium text-cluster-sky",
  paused: "border-warning font-medium text-warning-foreground",
  pending: "border-border text-muted-foreground",
};
const stepSpoken: Partial<Record<DeliveryPipelineStep["status"], string>> = {
  completed: "Completed",
  paused: "Paused",
};
const externalLink =
  "inline-flex min-w-0 items-center gap-1 rounded-sm underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function StepMark({ step }: { step: DeliveryPipelineStep }) {
  switch (step.status) {
    case "completed":
      return <CheckIcon aria-hidden className="size-3 shrink-0" />;
    case "paused":
      return <TriangleAlertIcon aria-hidden className="size-3 shrink-0" />;
    case "active":
      return (
        <span aria-hidden className="flex size-3 shrink-0 items-center justify-center">
          <span className="size-1.5 rounded-full bg-current" />
        </span>
      );
    case "pending":
      return step.target ? <FlagIcon aria-hidden className="size-3 shrink-0" /> : null;
  }
}

/** How long the release has sat in its stage. It ticks alone so the panel around it does not. */
function StageElapsed({ at }: { at: string }) {
  const elapsed = deliveryStageElapsed(at, useNowSecond());
  if (!elapsed) return null;
  return (
    <SharedTooltipTrigger
      label={`Since ${focusTime(at, true)}`}
      render={
        <time dateTime={at} data-stage-elapsed="" className="text-muted-foreground tabular-nums" />
      }
    >
      In stage · {elapsed}
    </SharedTooltipTrigger>
  );
}

function ReleaseProgress({ node, children }: { node: Task; children: ReactNode }) {
  const { delivery } = node;
  const pr = deliveryPrLink(node);
  const paused = isReleasePaused(node);
  const failed = delivery?.failedChecks ?? [];
  const steps = deliveryPipelineSteps(node);
  // A paused release marks the paused step as current so aria-current stays unique.
  const currentStep =
    steps.find((step) => step.status === "paused") ??
    steps.find((step) => step.status === "active");
  return (
    <section
      data-turn-status={node.state}
      data-delivery-phase={delivery?.phase}
      className="space-y-3 border-y border-border/70 py-4"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
        <h3 className="font-medium">Release progress</h3>
        <RunStateBadge task={node} />
        {(pr || delivery?.stageEnteredAt) && (
          <span className="ms-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {delivery?.stageEnteredAt && <StageElapsed at={delivery.stageEnteredAt} />}
            {pr && (
              <a
                data-delivery-pr=""
                href={pr.url}
                target="_blank"
                rel="noopener noreferrer"
                className={cn(externalLink, "font-medium tabular-nums")}
              >
                {pr.number === null ? "Pull request" : `PR #${pr.number}`}
                <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
              </a>
            )}
          </span>
        )}
      </div>
      <ol aria-label="Release milestones" className="flex gap-1.5 text-xs">
        {steps.map((step) => {
          const pending = step.status === "pending";
          return (
            <li
              key={step.key}
              data-pipeline-step={step.key}
              data-step-status={step.status}
              data-step-target={step.target ? "" : undefined}
              aria-current={step === currentStep ? "step" : undefined}
              className={cn(
                "flex min-w-0 flex-1 flex-col gap-0.5 border-t-2 pt-2",
                stepTone[step.status],
                pending && step.target && "text-foreground/85",
                pending && step.beyondTarget && "opacity-50",
              )}
            >
              <span className="flex min-w-0 items-center gap-1">
                <StepMark step={step} />
                <span className="truncate">{step.label}</span>
                {stepSpoken[step.status] && (
                  <span className="sr-only">{stepSpoken[step.status]}</span>
                )}
                {step.target && <span className="sr-only">Target</span>}
              </span>
              {step.status === "active" && step.detail && (
                <span data-step-detail="" className="truncate text-2xs font-normal opacity-80">
                  {step.detail}
                </span>
              )}
            </li>
          );
        })}
      </ol>
      {paused && (
        <section
          data-release-paused=""
          aria-label="Release paused"
          className="flex min-w-0 items-start gap-2 rounded-lg border border-warning/35 bg-warning/8 p-3 text-xs"
        >
          <TriangleAlertIcon
            aria-hidden
            className="mt-px size-3.5 shrink-0 text-warning-foreground"
          />
          <div className="min-w-0 space-y-0.5">
            <h4 className="font-semibold text-warning-foreground">Release paused</h4>
            <p dir="auto" className="wrap-anywhere text-foreground/85">
              {releasePauseReason(node) ?? "Release promotion is currently paused."}
            </p>
          </div>
        </section>
      )}
      {failed.length > 0 && (
        <section data-failed-checks="" aria-label="Failed checks" className="space-y-1.5 text-xs">
          <h4 className="font-medium text-muted-foreground">
            Failed checks <span className="tabular-nums">{failed.length}</span>
          </h4>
          <ul className="divide-y divide-border/60 rounded-lg border border-border/70">
            {failed.map((check, at) => {
              const conclusion = check.conclusion.replaceAll("_", " ");
              return (
                // oxlint-disable-next-line react/no-array-index-key -- checks have no ids and a name may repeat
                <li key={at} className="flex min-w-0 items-center gap-2 px-2.5 py-1.5">
                  <CircleXIcon
                    aria-hidden
                    className="size-3 shrink-0 text-destructive-foreground"
                  />
                  {check.detailsUrl?.startsWith("https://") ? (
                    <a
                      href={check.detailsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={externalLink}
                    >
                      <bdi className="truncate">{check.name}</bdi>
                      <ExternalLinkIcon
                        aria-hidden
                        className="size-3 shrink-0 text-muted-foreground"
                      />
                    </a>
                  ) : (
                    <bdi className="min-w-0 truncate">{check.name}</bdi>
                  )}
                  <span
                    data-check-conclusion={check.conclusion}
                    className="ms-auto shrink-0 rounded-full bg-destructive/10 px-1.5 py-0.5 text-2xs leading-none font-medium whitespace-nowrap text-destructive-foreground"
                  >
                    {conclusion.slice(0, 1).toUpperCase()}
                    {conclusion.slice(1)}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      {children}
    </section>
  );
}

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
  const evict = locked ? null : <EvictTurn node={node} commands={commands} />;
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
        {evict}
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
      <ReleaseProgress node={node}>
        {node.waitDeadlineAt && <Countdown at={node.waitDeadlineAt} />}
        <WaitFor task={node} compact />
        {evict}
      </ReleaseProgress>
    );
  if (state !== "unstarted" && state !== "ready")
    return (
      <>
        <WaitFor task={node} />
        {evict}
      </>
    );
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
      {evict}
    </section>
  );
}
