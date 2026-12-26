// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryBoard,
  FactoryDeliveryPhase,
  FactoryFounderOverride,
  FactoryGraphAction,
  FactoryGraphNode,
  FactoryLineupHistoryItem,
  FactoryBoardProviderHealth,
  FactoryTaskSnapshot,
  FactoryTaskState,
  FactoryTurn,
  FactoryTurnEnding,
  FactoryTurnRole,
  FactoryWaitFor,
} from "@t3tools/contracts/factory";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { threadKey } from "./entities.ts";
import type { FocusServer } from "./focusServer.ts";
import { watchClock } from "./warRoom.ts";

/**
 * The run fields of a v3 Factory task. A board snapshot carries all of them and a
 * graph node any of them, so every reader here takes both.
 */
export type TaskRun = Partial<
  Pick<
    FactoryTaskSnapshot,
    | "state"
    | "turns"
    | "activeAgent"
    | "turnsTotal"
    | "turnsWarning"
    | "hardStopLimit"
    | "waitFor"
    | "waitOnTasks"
    | "delivery"
    | "deliveryStage"
    | "prUrl"
    | "prNumber"
    | "alarmState"
    | "alarmFireAt"
  >
>;

export function taskRing(
  rings: ReadonlyMap<string, string>,
  task: TaskRun &
    Partial<{ threadId: ScopedThreadRef["threadId"] | null; environmentId: EnvironmentId | null }>,
  environmentId: EnvironmentId,
) {
  if (!rings.size) return;
  for (const turn of [task.activeAgent, task, ...(task.turns ?? [])]) {
    if (!turn?.threadId) continue;
    const at = rings.get(
      threadKey({ threadId: turn.threadId, environmentId: turn.environmentId ?? environmentId }),
    );
    if (at) return at;
  }
}

export function evictionAction(
  task: Pick<
    Partial<FactoryTaskSnapshot>,
    "state" | "waitOnTasks" | "deliveryStage" | "mergedSha" | "doneOutcome" | "deliveryIntentId"
  >,
) {
  if (
    task.waitOnTasks?.length ||
    task.state === "trashed" ||
    task.deliveryStage === "evicted" ||
    task.deliveryStage === "superseded"
  )
    return null;
  // A reopened task retains the previous merge SHA. A new delivery in queue takes precedence.
  if (task.deliveryStage && task.deliveryStage !== "merged") return "evict_mq";
  if (task.mergedSha || task.deliveryStage === "merged" || task.doneOutcome === "merged")
    return "evict_main";
  return task.state === "waiting_release" || task.deliveryIntentId ? "evict_mq" : null;
}

export const taskStateName: Record<FactoryTaskState, string> = {
  unstarted: "Not started",
  ready: "Ready",
  running: "Running",
  sleeping: "Sleeping",
  waiting_release: "Waiting on release",
  waiting_human: "Needs you",
  done: "Done",
  parked: "Parked",
  trashed: "Trashed",
};

export type FactoryHistoryTone = "success" | "info" | "warning" | "muted";
/** The pill a history or log row leads with, the same on every client. */
export interface FactoryHistoryStatus {
  readonly label: string;
  readonly tone: FactoryHistoryTone;
  /** How a finished task ended, such as Merged. */
  readonly detail?: string;
}

const sentence = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1).replace(/_/g, " ");

/** The pill for a task that left the lineup. Every v3 task state has one. */
export function lineupHistoryStatus(
  row: Pick<FactoryLineupHistoryItem, "state" | "doneOutcome" | "lastReason">,
): FactoryHistoryStatus {
  // A task that can still start says why it sits here when it was taken out by hand.
  const idle = (label: string): FactoryHistoryStatus => ({
    label: row.lastReason === "removed" ? "Removed" : label,
    tone: "muted",
  });
  switch (row.state) {
    case "done":
      return {
        label: "Done",
        tone: "success",
        ...(row.doneOutcome ? { detail: sentence(row.doneOutcome) } : {}),
      };
    case "running":
      return { label: "Running", tone: "info" };
    case "waiting_release":
      return { label: "Shipped", tone: "info" };
    case "waiting_human":
      return { label: "Waiting", tone: "warning" };
    case "sleeping":
      return { label: "Sleeping", tone: "muted" };
    case "parked":
      return { label: "Parked", tone: "warning" };
    case "trashed":
      return { label: "Trashed", tone: "muted" };
    case "unstarted":
      return idle("Unstarted");
    case "ready":
      return idle("Ready");
  }
  // A state added to the contract fails to compile here until it has a pill above.
  return { label: sentence(row.state satisfies never), tone: "muted" };
}

/** The pill for a Factory log row. A v3 server sends a state; an older ledger only a status. */
export function factoryLogStatus(
  node: Pick<FactoryGraphNode, "state" | "status" | "triageState" | "deliveryStage">,
): FactoryHistoryStatus {
  const state = node.state ?? node.status;
  if (state === "done")
    return { label: node.deliveryStage === "merged" ? "Merged" : "Done", tone: "success" };
  if (state === "trashed") return { label: "Trashed", tone: "muted" };
  if (state === "parked" || node.triageState === "parked")
    return { label: "Parked", tone: "warning" };
  if (state === "running") return { label: "Running", tone: "info" };
  if (state === "waiting_release" || state === "shipped") return { label: "Shipped", tone: "info" };
  if (state === "waiting_human") return { label: "Waiting", tone: "warning" };
  if (state === "sleeping") return { label: "Sleeping", tone: "muted" };
  if (state === "unstarted") return { label: "Unstarted", tone: "muted" };
  if (state === "ready") return { label: "Ready", tone: "muted" };
  if (state === "received" || node.triageState === "intake")
    return { label: "Intake", tone: "muted" };
  return { label: sentence(state), tone: "muted" };
}

/** The Factory logs filter, in the order its chips show. */
export const factoryLogFilters = [
  { status: "all", label: "All" },
  { status: "done", label: "Done" },
  { status: "open", label: "Active" },
] as const;
export type FactoryLogFilter = (typeof factoryLogFilters)[number]["status"];

export const turnEndingName: Record<FactoryTurnEnding, string> = {
  done: "Done",
  ship: "Shipped",
  wait: "Waited for tasks",
  handoff: "Handed off",
  sleep: "Slept",
  needs_human: "Asked you",
  approve: "Approved",
  repair: "Changes requested",
  redesign: "Redesign requested",
  escalate_human: "Escalated to you",
  superseded: "Superseded",
};

export const waitTargetName: Record<FactoryWaitFor["target"], string> = {
  merged: "Merged",
  dev_live: "Live on Dev",
  prod_live: "Live on Prod",
};

const destinations = { merged: "Merge", dev_live: "Dev", prod_live: "Prod" };

export const deliveryPhaseLabel: Record<FactoryDeliveryPhase, string> = {
  review: "Shipping · In Review",
  ci_checks: "Shipping · CI Checks",
  queueing: "Shipping · Queueing",
  merge_queue: "Shipping · Merge Queue",
  rolling_dev: "Shipping · Dev",
  rolling_prod: "Shipping · Prod",
  release_paused: "Shipping · Release Paused",
};

export function waitLabel(
  task: Partial<Pick<FactoryTaskSnapshot, "delivery" | "waitFor" | "waitOnTasks">>,
) {
  if (task.waitOnTasks?.length) return "Waiting on tasks";
  const phase = task.delivery?.phase;
  if (phase) return deliveryPhaseLabel[phase];
  return task.waitFor ? `Shipping → ${destinations[task.waitFor.target]}` : "Shipping";
}

export function isReleasePaused(
  task: Partial<Pick<FactoryTaskSnapshot, "state" | "delivery" | "waitOnTasks">>,
) {
  return (
    task.state === "waiting_release" &&
    !task.waitOnTasks?.length &&
    task.delivery?.phase === "release_paused"
  );
}

export function releasePauseReason(
  task: Partial<Pick<FactoryTaskSnapshot, "delivery">>,
): string | null {
  const reason = task.delivery?.releasePauseReason?.trim();
  return reason ? reason : null;
}

export function deliveryPrLink(
  task: Partial<Pick<FactoryTaskSnapshot, "delivery" | "prUrl" | "prNumber">> & {
    readonly factoryTask?: Partial<Pick<FactoryTaskSnapshot, "delivery" | "prUrl" | "prNumber">>;
  },
): { readonly url: string; readonly number: number | null } | null {
  const rawUrl =
    task.delivery?.prUrl ??
    task.prUrl ??
    task.factoryTask?.delivery?.prUrl ??
    task.factoryTask?.prUrl;
  if (!rawUrl || !rawUrl.startsWith("https://")) return null;
  const number =
    task.delivery?.prNumber ??
    task.prNumber ??
    task.factoryTask?.delivery?.prNumber ??
    task.factoryTask?.prNumber ??
    null;
  return { url: rawUrl, number };
}

export type DeliveryPipelineStepKey = "review" | "ci_mq" | "merged" | "dev_live" | "prod_live";
export type DeliveryPipelineStepStatus = "completed" | "active" | "paused" | "pending";

export interface DeliveryPipelineStep {
  readonly key: DeliveryPipelineStepKey;
  readonly label: string;
  readonly status: DeliveryPipelineStepStatus;
  readonly target: boolean;
  readonly beyondTarget: boolean;
  /** Optional sub-stage detail for the active step (e.g. "CI Checks", "Merge Queue"). */
  readonly detail?: string;
}

const pipelineOrder: readonly (readonly [DeliveryPipelineStepKey, string])[] = [
  ["review", "Review"],
  ["ci_mq", "CI / MQ"],
  ["merged", "Merged"],
  ["dev_live", "Dev live"],
  ["prod_live", "Prod live"],
];

const targetStepIndex: Record<FactoryWaitFor["target"], number> = {
  merged: 2,
  dev_live: 3,
  prod_live: 4,
};

const ciMqDetail: Partial<Record<FactoryDeliveryPhase, string>> = {
  ci_checks: "CI Checks",
  queueing: "Queueing",
  merge_queue: "Merge Queue",
};

/**
 * Projects Factory's live delivery phase (with backwards-compatible fallback to `deliveryStage`)
 * into the 5-step shipping pipeline shared by Web and Mobile.
 */
export function deliveryPipelineSteps(
  task: Partial<Pick<FactoryTaskSnapshot, "delivery" | "deliveryStage" | "waitFor">>,
): readonly DeliveryPipelineStep[] {
  const targetKey = task.waitFor?.target;
  const maxTargetIdx = targetKey ? targetStepIndex[targetKey] : null;
  const phase = task.delivery?.phase;
  const stage = task.deliveryStage;
  const devLive = Boolean(task.delivery?.devLiveAt);

  const statusFor = (key: DeliveryPipelineStepKey): DeliveryPipelineStepStatus => {
    if (phase) {
      switch (phase) {
        case "review":
          return key === "review" ? "active" : "pending";
        case "ci_checks":
        case "queueing":
        case "merge_queue":
          return key === "review" ? "completed" : key === "ci_mq" ? "active" : "pending";
        case "rolling_dev":
          return key === "review" || key === "ci_mq" || key === "merged"
            ? "completed"
            : key === "dev_live"
              ? "active"
              : "pending";
        case "rolling_prod":
          return key === "prod_live" ? "active" : "completed";
        case "release_paused":
          if (key === "review" || key === "ci_mq" || key === "merged") return "completed";
          if (key === "dev_live") return devLive ? "completed" : "active";
          return "paused";
      }
    }
    // Backwards-compatible fallback when Factory has not sent structured `delivery`.
    if (stage === "awaiting_review") return key === "review" ? "active" : "pending";
    if (stage === "enqueue_pending" || stage === "enqueued") {
      return key === "review" ? "completed" : key === "ci_mq" ? "active" : "pending";
    }
    if (stage === "merged") {
      if (key === "review" || key === "ci_mq" || key === "merged") return "completed";
      if (key === "dev_live" && (targetKey === "dev_live" || targetKey === "prod_live"))
        return "active";
      return "pending";
    }
    return "pending";
  };

  return pipelineOrder.map(([key, label], index) => {
    const status = statusFor(key);
    const detail = key === "ci_mq" && phase ? ciMqDetail[phase] : undefined;
    return {
      key,
      label,
      status,
      target: targetKey === key,
      beyondTarget: maxTargetIdx !== null && index > maxTargetIdx,
      ...(detail ? { detail } : {}),
    };
  });
}

export const starterTurnName: Record<FactoryTurnRole | "blank", string> = {
  execute: "Execute",
  plan: "Plan",
  emergency: "Emergency",
  review: "Review",
  rollout: "Rollout",
  repair: "Repair",
  custom: "Custom",
  blank: "Blank",
};

/** Emergencies still on the HUD. A person clears one; the task's own state never does. */
export function activeEmergencies(board: Pick<FactoryBoard, "emergencies"> | null | undefined) {
  return (board?.emergencies ?? []).filter(
    (task) => task.isEmergency && !task.emergencyDismissedAt,
  );
}

/** Servers whose board can be shown, the live ones first. */
function boardServers(servers: readonly FocusServer[]) {
  return servers
    .filter((server) => server.board && (server.status === "live" || server.status === "stale"))
    .sort((a, b) => Number(b.status === "live") - Number(a.status === "live"));
}

/**
 * Every emergency across the connected servers. Several servers can watch one Factory,
 * so a task is listed once, from a live server when one reports it.
 */
export function fleetEmergencies(servers: readonly FocusServer[]) {
  const seen = new Set<string>();
  return boardServers(servers).flatMap(({ environmentId, board }) =>
    activeEmergencies(board?.board).flatMap((task) => {
      if (seen.has(task.id)) return [];
      seen.add(task.id);
      return [{ environmentId, task }];
    }),
  );
}

export function emergencyPhaseLabel(task: FactoryTaskSnapshot) {
  switch (task.emergencyPhase) {
    case "contained":
      return "Contained";
    case "non_fire":
      return "Non-fire";
    case "resolved":
      return "Resolved";
    default:
      return null;
  }
}

export function emergencySummary(emergencies: ReturnType<typeof fleetEmergencies>) {
  let next: FactoryTaskSnapshot | undefined;
  let deadline = Infinity;
  for (const { task } of emergencies) {
    if (task.alarmState === "firing") return { calm: false, alarm: task, phase: null };
    if (task.alarmState !== "armed") continue;
    const at = task.alarmFireAt ? Date.parse(task.alarmFireAt) : NaN;
    if (!next || at < deadline) {
      next = task;
      deadline = Number.isFinite(at) ? at : Infinity;
    }
  }
  const first = emergencies[0]?.task;
  const calm = !!first && emergencies.every(({ task }) => emergencyPhaseLabel(task) !== null);
  const samePhase =
    calm && emergencies.every(({ task }) => task.emergencyPhase === first.emergencyPhase);
  return { calm, alarm: next, phase: samePhase ? emergencyPhaseLabel(first) : null };
}

export function compactAlarmLabel(task: FactoryTaskSnapshot, now: number) {
  if (task.alarmState === "firing") return "Ringing";
  const remaining = remainingMs(task.alarmFireAt, now);
  if (remaining === null) return "Armed";
  return remaining === 0 ? "Due" : watchClock(remaining);
}

/** Every pending founder override across the connected servers, each listed once. */
export function fleetOverrides(servers: readonly FocusServer[]) {
  const seen = new Set<string>();
  return boardServers(servers).flatMap(({ environmentId, board }) =>
    pendingOverrides(board?.founderOverrides ?? board?.board?.founderOverrides).flatMap(
      (override) => {
        const key = override.id ?? JSON.stringify([environmentId, override]);
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ environmentId, override, key }];
      },
    ),
  );
}

export function orderedTurns(task: TaskRun): readonly FactoryTurn[] {
  return [...(task.turns ?? [])].sort((a, b) => a.turnSeq - b.turnSeq);
}

/** The turn an agent holds now: the one the Factory names, or the last one still open. */
export function activeTurn(task: TaskRun): FactoryTurn | null {
  const turns = orderedTurns(task);
  const agent = task.activeAgent;
  return (
    (agent ? turns.find((turn) => turn.id === agent.turnId) : undefined) ??
    turns.findLast((turn) => turn.state === "active") ??
    null
  );
}

/** The chat to open for a task: its active turn's, or the latest turn that had one. */
export function turnThread(task: TaskRun, fallback: EnvironmentId): ScopedThreadRef | null {
  const agent = task.activeAgent;
  if (agent?.threadId)
    return { environmentId: agent.environmentId ?? fallback, threadId: agent.threadId };
  const active = activeTurn(task);
  const turn = active?.threadId ? active : orderedTurns(task).findLast((entry) => entry.threadId);
  return turn?.threadId
    ? { environmentId: turn.environmentId ?? fallback, threadId: turn.threadId }
    : null;
}

export function turnLabel(turn: Pick<FactoryTurn, "turnSeq" | "role">) {
  return `#${turn.turnSeq} ${turn.role}`;
}

/** Where the work stands, such as `Turn 2: execute`. Null before the first turn. */
export function taskTurnLabel(task: TaskRun): string | null {
  const turn = task.activeAgent ?? activeTurn(task) ?? orderedTurns(task).at(-1);
  return turn ? `Turn ${turn.turnSeq}: ${turn.role}` : null;
}

export interface TurnsAlert {
  /** `hard_stop` once the Factory will start no further turn without a person. */
  readonly level: "warning" | "hard_stop";
  readonly label: string;
}

/** A task that has taken many turns. It warns and never blocks. */
export function turnsAlert(task: TaskRun): TurnsAlert | null {
  const total = task.turnsTotal ?? 0;
  const limit = task.hardStopLimit;
  if (limit !== undefined && total >= limit)
    return { level: "hard_stop", label: `${total}/${limit} turns · hard stop` };
  return task.turnsWarning ? { level: "warning", label: `${total} turns` } : null;
}

/** Milliseconds until a deadline, never below zero. Null without a readable time. */
export function remainingMs(at: string | null | undefined, now: number): number | null {
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(time) ? Math.max(0, time - now) : null;
}

/** Milliseconds elapsed since a timestamp, never below zero. Null without a readable time. */
function elapsedMs(at: string | null | undefined, now: number): number | null {
  const time = at ? Date.parse(at) : Number.NaN;
  return Number.isFinite(time) ? Math.max(0, now - time) : null;
}

/** Compact elapsed time in the current delivery stage (e.g. `<1m`, `14m`, `2h 12m`, `1d 3h`). */
export function deliveryStageElapsed(at: string | null | undefined, now: number): string | null {
  const ms = elapsedMs(at, now);
  if (ms === null) return null;
  const totalSeconds = Math.floor(ms / 1000);
  if (totalSeconds < 60) return "<1m";
  const days = Math.floor(totalSeconds / 86_400);
  const hours = Math.floor((totalSeconds % 86_400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/** The alarm in words. Null when the task has none. */
export function alarmLabel(task: Pick<TaskRun, "alarmState" | "alarmFireAt">, now: number) {
  switch (task.alarmState) {
    case "armed": {
      const remaining = remainingMs(task.alarmFireAt, now);
      if (remaining === null) return "Alarm armed";
      return remaining === 0 ? "Alarm due" : `Alarm in ${watchClock(remaining)}`;
    }
    case "firing":
      return "Alarm ringing";
    case "cancelled":
      return "Alarm cancelled";
    case "acked":
      return "Alarm acknowledged";
    default:
      return null;
  }
}

const providerRank: Record<FactoryBoardProviderHealth["status"], number> = {
  exhausted: 0,
  throttled: 1,
  paused: 2,
  healthy: 3,
};

/** Providers the fleet cannot fully use, worst first. Empty while every provider is healthy. */
export function troubledProviders(
  providers: readonly FactoryBoardProviderHealth[] | null | undefined,
): readonly FactoryBoardProviderHealth[] {
  return (providers ?? [])
    .filter((provider) => provider.status !== "healthy")
    .sort(
      (a, b) =>
        providerRank[a.status] - providerRank[b.status] || a.providerId.localeCompare(b.providerId),
    );
}

type ProviderCommand = Extract<FactoryGraphAction, { action: "provider_action" }>["providerAction"];

/** A paused provider resumes; any other troubled one can be paused. Reset clears either. */
export function providerCommands(
  status: FactoryBoardProviderHealth["status"],
): readonly ProviderCommand[] {
  return status === "paused" ? ["resume", "reset"] : ["pause", "reset"];
}

/** Overrides a person has yet to answer. */
export function pendingOverrides(
  overrides: readonly FactoryFounderOverride[] | null | undefined,
): readonly FactoryFounderOverride[] {
  return (overrides ?? []).filter((override) =>
    override.status ? override.status === "pending" : !override.approved,
  );
}

export interface OverrideMutation {
  /** What the mutation does, in the requester's own word. */
  readonly verb: string;
  /** Every other field of the mutation, exactly as requested. */
  readonly fields: readonly (readonly [key: string, value: string])[];
}

const verbKeys = ["action", "kind", "type", "op"] as const;

/** One row per requested mutation. Nothing is summarized away: approval covers all of it. */
export function overrideMutations(
  override: Pick<FactoryFounderOverride, "actions">,
): readonly OverrideMutation[] {
  return override.actions.map((action) => {
    const verbKey = verbKeys.find((key) => typeof action[key] === "string" && action[key]);
    return {
      verb: verbKey ? String(action[verbKey]) : "mutation",
      fields: Object.entries(action)
        .filter(([key]) => key !== verbKey)
        .map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]),
    };
  });
}

/** Whether an override names this task in any of its mutations. */
export function overrideTouches(
  override: Pick<FactoryFounderOverride, "actions" | "requestedByTaskId">,
  taskId: string,
) {
  return (
    override.requestedByTaskId === taskId ||
    override.actions.some((action) => Object.values(action).includes(taskId))
  );
}

/**
 * The answer to a waiting task. A chosen option goes as itself, and typed text beside it
 * rides along as the message. Null when there is nothing to send.
 */
export function replyAction(
  environmentId: EnvironmentId,
  taskId: string,
  reply: { readonly option?: string | undefined; readonly text?: string | undefined },
): Extract<FactoryGraphAction, { action: "reply_task" }> | null {
  const message = reply.text?.trim() || reply.option;
  if (!message) return null;
  return {
    environmentId,
    action: "reply_task",
    taskId,
    message,
    ...(reply.option ? { options: [reply.option] } : {}),
  };
}
