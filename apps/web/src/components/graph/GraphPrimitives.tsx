import {
  clusterTone,
  dependencyWaitLabel,
  isDependencyWaitingTask,
  isHumanAttentionTask,
  linkedFactoryLabel,
  taskIcon,
  taskPhase,
  taskStarted,
  taskStatusLabel,
  type ClusterTone,
  type Task,
  type TaskPhase,
} from "@t3tools/client-runtime/state/task-graph";
import { useMessages } from "gt-react";
import {
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  Clock3Icon,
  FlameIcon,
  CircleIcon,
  HandIcon,
  ShieldCheckIcon,
  TargetIcon,
  UserRoundIcon,
  ZapIcon,
  type LucideIcon,
} from "lucide-react";
import { cn } from "../../lib/utils";
import { incidentTheme } from "../watch/incidentLook";
import type { Ownership } from "./astra/factory";

const symbols: Record<ReturnType<typeof taskIcon>, LucideIcon> = {
  target: TargetIcon,
  zap: ZapIcon,
  circle: CircleIcon,
  flame: FlameIcon,
  "shield-check": ShieldCheckIcon,
  "check-circle": CheckCircle2Icon,
  "circle-dot": CircleDotIcon,
};
export function TaskIcon({ node, singleton = false }: { node: Task; singleton?: boolean }) {
  const Icon = symbols[taskIcon(node, singleton)];
  return <Icon strokeWidth={1.8} aria-hidden className="size-4 shrink-0" />;
}
const phaseTone: Record<TaskPhase, string> = {
  completed: "text-success-foreground",
  working: "text-info-foreground",
  proving: "text-info-foreground",
  starting: "text-info-foreground",
  blocked: "text-status-attention",
  review: "text-success-foreground",
  failed: "text-status-critical",
  ready: "text-muted-foreground",
  starter: "text-foreground/80",
  parked: "text-muted-foreground",
  intake: "text-muted-foreground",
};
const live = (phase: TaskPhase) =>
  phase === "working" || phase === "starting" || phase === "proving";

/** One glyph per state, so a running chat never looks like a task nobody has started. */
function StatusMark({
  node,
  phase,
  waiting,
}: {
  node: Task;
  phase: TaskPhase;
  /** Held by other tasks or an outside event, so nothing is wrong and nobody has to act. */
  waiting: boolean;
}) {
  if (phase === "completed") return <CheckIcon aria-hidden className="size-3 shrink-0" />;
  if (live(phase))
    return (
      <span aria-hidden className="relative flex size-2 shrink-0">
        <span className="absolute inset-0 rounded-full bg-current opacity-60 motion-safe:animate-ping" />
        <span className="relative size-2 rounded-full bg-current" />
      </span>
    );
  if (waiting || phase === "parked") return <Clock3Icon aria-hidden className="size-3 shrink-0" />;
  if (phase === "blocked") return <HandIcon aria-hidden className="size-3 shrink-0" />;
  if (!taskStarted(node, phase))
    return <CircleDashedIcon aria-hidden className="size-3 shrink-0" />;
  return <span aria-hidden className="size-2 shrink-0 rounded-full bg-current" />;
}

export function Phase({
  node,
  blockers: blockerCount,
  short = false,
}: {
  node: Task;
  /** Open upstream tasks, without the subtasks nested in the card itself. */
  blockers?: number;
  short?: boolean;
}) {
  const m = useMessages();
  const blockers = blockerCount ?? node.blockedBy.length;
  const phase = taskPhase(node, blockers > 0);
  const waiting = phase === "blocked" && !isHumanAttentionTask(node);
  const dependencyWaiting = waiting && isDependencyWaitingTask(node, blockers);
  const unstarted =
    !taskStarted(node, phase) && phase !== "blocked" && phase !== "parked" && phase !== "completed";
  return (
    <span
      data-task-status={unstarted ? "unstarted" : phase}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 text-2xs font-medium",
        phaseTone[phase],
        (unstarted || waiting) && "text-muted-foreground",
      )}
    >
      <StatusMark node={node} phase={phase} waiting={waiting} />
      <span className="truncate">
        {dependencyWaiting
          ? dependencyWaitLabel(blockers)
          : taskStatusLabel(node, { phase, blockers, short }, m)}
      </span>
    </span>
  );
}

/** How much linked Factory work a personal goal or task still waits on. */
export function FactoryProgress({
  progress,
}: {
  progress: { readonly done: number; readonly total: number };
}) {
  const m = useMessages();
  const ready = progress.done === progress.total;
  return (
    <span
      data-factory-progress={ready ? "ready" : "waiting"}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full bg-foreground/5 px-2 py-0.5 text-2xs font-medium whitespace-nowrap text-muted-foreground tabular-nums",
        ready && "bg-success/10 text-success-foreground",
      )}
    >
      {ready ? <CheckIcon aria-hidden className="size-3" /> : null}
      {linkedFactoryLabel(progress, m)}
    </span>
  );
}

export function OwnerPill({ owner }: { owner: string }) {
  return (
    <bdi className="max-w-[42%] truncate rounded-full bg-warning/15 px-2 py-0.5 text-2xs font-semibold text-warning-foreground">
      {owner}
    </bdi>
  );
}

// The Astra graph speaks English only, like the rest of that skin.
export const ownershipName: Record<Ownership, string> = {
  auto: "Autonomous",
  human: "Yours",
  escalated: "Needs you",
};
const ownershipIcon: Record<Ownership, LucideIcon> = {
  auto: BotIcon,
  human: UserRoundIcon,
  escalated: HandIcon,
};
const ownershipTone: Record<Ownership, string> = {
  auto: "bg-(--incident-live)/12 text-(--incident-live)",
  human: "bg-foreground text-background",
  escalated: "bg-status-attention/15 font-semibold text-status-attention",
};

/**
 * Who moves a task next, beside its progress: the Factory, a person by design,
 * or a person because the Factory stopped and asked.
 */
export function OwnershipPill({
  owner,
  compact = false,
  className,
}: {
  owner: Ownership;
  /** The icon alone, for a row too narrow for the word. */
  compact?: boolean;
  className?: string;
}) {
  const Icon = ownershipIcon[owner];
  return (
    <span
      data-ownership={owner}
      className={cn(
        incidentTheme,
        "inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full text-2xs leading-none font-medium whitespace-nowrap",
        compact ? "w-4.5 justify-center" : "px-1.5",
        ownershipTone[owner],
        className,
      )}
    >
      <Icon aria-hidden className="size-3 shrink-0" strokeWidth={2} />
      <span className={compact ? "sr-only" : undefined}>{ownershipName[owner]}</span>
    </span>
  );
}

// Written out in full so the stylesheet keeps every tone.
const toneClass: Record<ClusterTone, string> = {
  emerald: "bg-cluster-emerald",
  violet: "bg-cluster-violet",
  rose: "bg-cluster-rose",
  amber: "bg-cluster-amber",
  sky: "bg-cluster-sky",
  teal: "bg-cluster-teal",
  indigo: "bg-cluster-indigo",
  orange: "bg-cluster-orange",
};

/** The color of a Factory cluster, the same on its filter chip and on the header of every card in it. */
export function ClusterDot({ name, className }: { name: string; className?: string }) {
  const tone = clusterTone(name);
  return tone ? (
    <span
      aria-hidden
      data-cluster-tone={tone}
      className={cn("size-1.5 shrink-0 rounded-full", toneClass[tone], className)}
    />
  ) : null;
}
