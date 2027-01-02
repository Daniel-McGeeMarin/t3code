// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryBoard,
  FactoryDeliveryPhase,
  FactoryDigest,
  FactoryDigestMess,
  FactoryDigestOp,
  FactoryDigestShipped,
  FactoryFounderOverride,
  FactoryGraphAction,
  FactoryGraphNode,
  FactoryIncident,
  FactoryIncidentChat,
  FactoryIncidentFeed,
  FactoryIncidentFix,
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
import { cleanEmergencyTitle } from "@t3tools/shared/emergencyTitle";
import { scopedThreadKey } from "../environment/scoped.ts";
import { threadKey } from "./entities.ts";
import type { FocusServer } from "./focusServer.ts";
import { selectLiveIncidentFix, sortAffectedCustomers } from "./incidentCommand.ts";
import { selectCustomerWatch, watchClock } from "./warRoom.ts";

export { cleanEmergencyTitle };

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
  waiting_release: "Shipping",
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
      return { label: "Needs you", tone: "warning" };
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
  if (state === "waiting_human") return { label: "Needs you", tone: "warning" };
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

/** A turn's step as a thing that is done or still to do. The wire roles are Factory jargon. */
export const starterTurnName: Record<FactoryTurnRole | "blank", string> = {
  execute: "Build",
  plan: "Plan",
  emergency: "Incident response",
  review: "Review",
  rollout: "Rollout",
  repair: "Fix",
  custom: "Custom work",
  blank: "Blank",
};

/** The same step while an agent is on it. */
export const activeTurnName: Record<FactoryTurnRole, string> = {
  execute: "Building",
  plan: "Planning",
  emergency: "Responding",
  review: "Reviewing",
  rollout: "Rolling out",
  repair: "Fixing",
  custom: "Working",
};

const activeTurnSentence: Record<FactoryTurnRole, string> = {
  execute: "Building the change",
  plan: "Writing the plan",
  emergency: "Responding to the incident",
  review: "Reviewing the change",
  rollout: "Watching the rollout",
  repair: "Fixing what the last check found",
  custom: "Working on it",
};

const deliverySentence: Record<FactoryDeliveryPhase, string> = {
  review: "In code review",
  ci_checks: "Running CI checks",
  queueing: "Joining the merge queue",
  merge_queue: "In the merge queue",
  rolling_dev: "Rolling out to Dev",
  rolling_prod: "Rolling out to Prod",
  release_paused: "Release paused",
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

/** A task that broke something, or a release that stopped rolling out. */
export interface FleetMessAlert {
  readonly environmentId: EnvironmentId;
  readonly task: FactoryTaskSnapshot;
  readonly kind: "mess_report" | "release_paused";
  readonly summary: string | null;
  readonly blastRadius: string | null;
}

/** Tasks stopped on a mess report. Older Factory servers list them only in `needsYou`. */
function activeMessReports(
  board: Pick<FactoryBoard, "messReports" | "needsYou"> | null | undefined,
): FactoryTaskSnapshot[] {
  const byId = new Map<string, FactoryTaskSnapshot>();
  for (const task of [
    ...(board?.messReports ?? []),
    ...(board?.needsYou ?? []).filter(({ pauseKind }) => pauseKind === "mess_report"),
  ])
    if (!byId.has(task.id)) byId.set(task.id, task);
  return [...byId.values()];
}

/** Every mess across the connected servers, each task once from a live server first. */
export function fleetMessReports(servers: readonly FocusServer[]): FleetMessAlert[] {
  const seen = new Set<string>();
  const alerts = boardServers(servers).flatMap(({ environmentId, board }): FleetMessAlert[] => {
    const messes = activeMessReports(board?.board).map((task) => ({
      environmentId,
      task,
      kind: "mess_report" as const,
      summary: task.whatBroke ?? task.messSummary ?? task.humanQuestion ?? null,
      blastRadius: task.blastRadius ?? null,
    }));
    const paused = (board?.board?.waitingRelease ?? []).filter(isReleasePaused).map((task) => ({
      environmentId,
      task,
      kind: "release_paused" as const,
      summary: releasePauseReason(task),
      blastRadius: null,
    }));
    return [...messes, ...paused].filter(({ task }) => {
      if (seen.has(task.id)) return false;
      seen.add(task.id);
      return true;
    });
  });
  return [
    ...alerts.filter(({ kind }) => kind === "mess_report"),
    ...alerts.filter(({ kind }) => kind === "release_paused"),
  ];
}

export type EmergencyLivePhase =
  | "active_fire"
  | "hotfixing"
  | "contained"
  | "recovered"
  | "non_fire";

export interface EmergencyPhaseBadge {
  readonly phase: EmergencyLivePhase;
  readonly label: string;
  readonly tone: "critical" | "hotfixing" | "calm" | "recovered";
  /** True when the emergency is no longer actively burning production. */
  readonly calm: boolean;
}

const hotfixingFixStages = new Set<FactoryIncidentFix["stage"]>([
  "patching",
  "reviewing",
  "deploying",
  "converging",
]);

/** Crisp at-a-glance phase for a unified incident: Active Fire, Hotfixing, Contained, or Recovered. */
export function incidentLivePhase(incident: FactoryIncident): EmergencyPhaseBadge {
  if (incident.status === "recovered") {
    return { phase: "recovered", label: "Recovered", tone: "recovered", calm: true };
  }
  if (incident.status === "contained") {
    return { phase: "contained", label: "Contained", tone: "calm", calm: true };
  }
  const activeFix = incidentActiveFix(incident);
  const hasActiveHotfix =
    (activeFix !== null && activeFix.stage !== "closed" && activeFix.stage !== "live") ||
    incident.coordination.fixes.some(
      (fix) =>
        hotfixingFixStages.has(fix.stage) ||
        (fix.active && fix.stage !== "closed" && fix.stage !== "live"),
    );
  if (hasActiveHotfix) {
    return { phase: "hotfixing", label: "Hotfixing", tone: "hotfixing", calm: false };
  }
  return { phase: "active_fire", label: "Active Fire", tone: "critical", calm: false };
}

/** Crisp at-a-glance phase for a task-only emergency fallback when no incident feed is present. */
export function taskEmergencyLivePhase(
  task: TaskRun & Partial<Pick<FactoryTaskSnapshot, "emergencyPhase" | "emergencyDismissedAt">>,
): EmergencyPhaseBadge {
  switch (task.emergencyPhase) {
    case "resolved":
      return { phase: "recovered", label: "Resolved", tone: "recovered", calm: true };
    case "non_fire":
      return { phase: "non_fire", label: "Non-fire", tone: "calm", calm: true };
    case "contained":
      return { phase: "contained", label: "Contained", tone: "calm", calm: true };
    default: {
      if (task.state === "done" && task.emergencyDismissedAt) {
        return { phase: "recovered", label: "Resolved", tone: "recovered", calm: true };
      }
      const role = task.activeAgent?.role ?? activeTurn(task)?.role;
      const hotfixing =
        role === "repair" ||
        role === "rollout" ||
        (task.state === "waiting_release" && !task.waitOnTasks?.length);
      return hotfixing
        ? { phase: "hotfixing", label: "Hotfixing", tone: "hotfixing", calm: false }
        : { phase: "active_fire", label: "Active Fire", tone: "critical", calm: false };
    }
  }
}

export function emergencyPhaseLabel(task: Partial<Pick<FactoryTaskSnapshot, "emergencyPhase">>) {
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

type AlarmRun = Pick<TaskRun, "alarmState" | "alarmFireAt">;

/** The alarm a collapsed group shows: any that rings, or the armed one that rings first. */
function loudestAlarm<T>(entries: readonly T[], alarmOf: (entry: T) => AlarmRun): T | undefined {
  let next: T | undefined;
  let deadline = Infinity;
  for (const entry of entries) {
    const { alarmState, alarmFireAt } = alarmOf(entry);
    if (alarmState === "firing") return entry;
    if (alarmState !== "armed") continue;
    const at = alarmFireAt ? Date.parse(alarmFireAt) : NaN;
    if (!next || at < deadline) {
      next = entry;
      deadline = Number.isFinite(at) ? at : Infinity;
    }
  }
  return next;
}

export function emergencySummary(
  emergencies: readonly {
    readonly environmentId: EnvironmentId;
    readonly task: EmergencyTaskRecord;
  }[],
) {
  const next = loudestAlarm(emergencies, ({ task }) => task)?.task;
  if (next?.alarmState === "firing") return { calm: false, alarm: next, phase: null };
  const first = emergencies[0]?.task;
  const calm = !!first && emergencies.every(({ task }) => emergencyPhaseLabel(task) !== null);
  if (calm) {
    const samePhase = emergencies.every(({ task }) => task.emergencyPhase === first.emergencyPhase);
    return { calm, alarm: next, phase: samePhase ? emergencyPhaseLabel(first) : null };
  }
  if (!first || next) return { calm: false, alarm: next, phase: null };
  const phases = emergencies.map(({ task }) => taskEmergencyLivePhase(task));
  const phase = phases.some((item) => item.phase === "active_fire")
    ? "Active Fire"
    : phases.some((item) => item.phase === "hotfixing")
      ? "Hotfixing"
      : null;
  return { calm: false, alarm: undefined, phase };
}

export function compactAlarmLabel(task: AlarmRun, now: number) {
  if (task.alarmState === "firing") return "Ringing";
  const remaining = remainingMs(task.alarmFireAt, now);
  if (remaining === null) return "Armed";
  return remaining === 0 ? "Due" : watchClock(remaining);
}

/** One outage as Factory reports it. Factory groups the fires; a client only lists them. */
export interface FleetIncident {
  readonly environmentId: EnvironmentId;
  readonly incident: FactoryIncident;
  readonly serverTime: string;
}

/** Whether Factory reports outages itself. Its feed then replaces the emergency tasks everywhere. */
export function hasFactoryIncidentFeed(servers: readonly FocusServer[]): boolean {
  return boardServers(servers).some(({ board }) => !!board?.incidentFeed);
}

/** The Factory owns the War Room once any reachable server carries its incidents or its board. */
export function hasFactoryRoom(servers: readonly FocusServer[]): boolean {
  return boardServers(servers).some(
    ({ board }) =>
      !!board?.incidentFeed || (!!board?.board && board.factoryHealth?.connected !== false),
  );
}

const onIncidentHud = (incident: FactoryIncident) => !incident.emergencyDismissedAt;

/** Outages still on the HUD. A person clears one; recovery alone never does. */
export function activeIncidents(feed: FactoryIncidentFeed | null | undefined): FactoryIncident[] {
  return (feed?.incidents ?? []).filter(onIncidentHud);
}

const incidentTaskIds = ({ coordination }: FactoryIncident) => [
  coordination.commander.taskId,
  ...coordination.supporting.map(({ taskId }) => taskId),
  ...coordination.fixes.flatMap((fix) => [fix.taskId, ...(fix.audit ? [fix.audit.taskId] : [])]),
];

/** Incident-feed servers ordered live first, then newest serverTime first. */
function incidentFeedServers(servers: readonly FocusServer[]) {
  const feedTime = (server: FocusServer) => {
    const parsed = Date.parse(server.board?.incidentFeed?.serverTime ?? "");
    return Number.isFinite(parsed) ? parsed : -Infinity;
  };
  return boardServers(servers)
    .filter(({ board }) => !!board?.incidentFeed)
    .sort(
      (a, b) =>
        Number(b.status === "live") - Number(a.status === "live") || feedTime(b) - feedTime(a),
    );
}

/**
 * Every outage in the connected servers' feeds, dismissed and recovered ones included.
 * Several servers can watch one Factory, so an outage is listed once, from the freshest
 * live server first. A lagging server can still list a fire on its own after another
 * reported it absorbed; that fire stays with its owner.
 */
export function fleetAllIncidents(servers: readonly FocusServer[]): FleetIncident[] {
  const seen = new Set<string>();
  return incidentFeedServers(servers).flatMap(({ environmentId, board }) => {
    const feed = board?.incidentFeed;
    if (!feed) return [];
    const fresh = feed.incidents.filter(({ id }) => !seen.has(id));
    for (const incident of fresh)
      for (const id of [incident.id, ...incidentTaskIds(incident)]) seen.add(id);
    return fresh.map((incident) => ({ environmentId, incident, serverTime: feed.serverTime }));
  });
}

/** The outages on the HUD. The first server's word on a dismissal holds for every other copy. */
export function fleetIncidents(servers: readonly FocusServer[]): FleetIncident[] {
  return fleetAllIncidents(servers).filter(({ incident }) => onIncidentHud(incident));
}

export interface FleetHudIncident extends FleetIncident {
  /** False when the outage was dismissed from the HUD and is shown only because its chat is open. */
  readonly pinned: boolean;
}

/**
 * Outages to show under the sidebar Emergency section: every pinned HUD outage, plus the
 * owning outage of the currently open chat if it was dismissed so the active agent never vanishes.
 */
export function fleetHudIncidents(
  servers: readonly FocusServer[],
  activeThreadRef?: ScopedThreadRef | null,
): FleetHudIncident[] {
  const pinned = fleetIncidents(servers).map((entry) => ({ ...entry, pinned: true }));
  if (!activeThreadRef) return pinned;
  const active = findIncidentForTaskOrThread(servers, undefined, activeThreadRef);
  if (!active || pinned.some((entry) => entry.incident.id === active.incident.id)) return pinned;
  return [...pinned, { ...active, pinned: false }];
}

export type EmergencyTaskRecord = FactoryTaskSnapshot | FactoryGraphNode;

/** Structural view of `factoryTasksAtom` (`{ byId, byThread }`) so dismissed tasks stay indexed. */
export interface FactoryTaskLookup {
  readonly byId: ReadonlyMap<
    string,
    { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord }
  >;
  readonly byThread: ReadonlyMap<
    string,
    { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord }
  >;
}

export interface FleetHudEmergency {
  readonly environmentId: EnvironmentId;
  readonly task: EmergencyTaskRecord;
  readonly pinned: boolean;
}

function mergeTaskHistory(
  base: { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord },
  richer: { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord } | undefined,
): { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord } {
  if (!richer) return base;
  const baseTurns = base.task.turns?.length ?? 0;
  const richerTurns = richer.task.turns;
  if (richerTurns && richerTurns.length > baseTurns) {
    return { ...base, task: { ...base.task, turns: richerTurns } };
  }
  return base;
}

function allEmergencyTasks(
  servers: readonly FocusServer[],
  taskLookup?: FactoryTaskLookup,
): Array<{ readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord }> {
  const byId = new Map<
    string,
    { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord }
  >();
  for (const { environmentId, board } of boardServers(servers)) {
    const snapshot = board?.board;
    if (!snapshot) continue;
    for (const bucket of [
      snapshot.emergencies,
      snapshot.running,
      snapshot.needsYou,
      snapshot.waitingRelease,
      snapshot.sleeping,
      snapshot.ready,
      snapshot.turnsWarnings,
      snapshot.messReports,
    ]) {
      for (const task of bucket ?? []) {
        if (!task.isEmergency || byId.has(task.id)) continue;
        byId.set(task.id, { environmentId, task });
      }
    }
  }
  if (taskLookup) {
    for (const entry of taskLookup.byId.values()) {
      if (!entry.task.isEmergency) continue;
      const existing = byId.get(entry.task.id);
      byId.set(entry.task.id, existing ? mergeTaskHistory(existing, entry) : entry);
    }
  }
  return [...byId.values()];
}

/** Task-only emergency HUD entries, preserving richer turn history and active dismissed tasks. */
export function fleetHudEmergencies(
  servers: readonly FocusServer[],
  activeThreadRef?: ScopedThreadRef | null,
  taskLookup?: FactoryTaskLookup,
): FleetHudEmergency[] {
  const pinned: FleetHudEmergency[] = fleetEmergencies(servers).map((entry) => ({
    ...mergeTaskHistory(entry, taskLookup?.byId.get(entry.task.id)),
    pinned: true,
  }));
  if (!activeThreadRef) return pinned;
  const target = threadKey(activeThreadRef);
  if (pinned.some((entry) => taskThreadKeys(entry, servers).includes(target))) return pinned;
  const seen = new Set(pinned.map((entry) => entry.task.id));
  const indexed =
    taskLookup?.byThread.get(scopedThreadKey(activeThreadRef)) ?? taskLookup?.byThread.get(target);
  if (indexed && indexed.task.isEmergency && !seen.has(indexed.task.id)) {
    return [...pinned, { ...indexed, pinned: false }];
  }
  for (const candidate of allEmergencyTasks(servers, taskLookup)) {
    if (seen.has(candidate.task.id)) continue;
    if (taskThreadKeys(candidate, servers).includes(target)) {
      return [...pinned, { ...candidate, pinned: false }];
    }
  }
  return pinned;
}

/**
 * Active task-only emergency fallback when an incident feed is present (even empty or lagging)
 * and the currently open chat belongs to an emergency task not owned by any incident in the feed.
 */
export function fleetUnmatchedActiveEmergencies(
  servers: readonly FocusServer[],
  activeThreadRef?: ScopedThreadRef | null,
  taskLookup?: FactoryTaskLookup,
): FleetHudEmergency[] {
  if (!activeThreadRef) return [];
  if (findIncidentForTaskOrThread(servers, undefined, activeThreadRef)) return [];
  const target = threadKey(activeThreadRef);
  return fleetHudEmergencies(servers, activeThreadRef, taskLookup).filter((entry) =>
    taskThreadKeys(entry, servers).includes(target),
  );
}

/** Whether the currently open chat belongs to this outage (lead, fix, audit, or folded fire). */
export function incidentHasActiveThread(
  { environmentId, incident }: FleetIncident,
  activeThreadRef: ScopedThreadRef | null | undefined,
  servers?: readonly FocusServer[],
): boolean {
  if (!activeThreadRef) return false;
  return incidentThreadKeys(incident, environmentId, servers).includes(threadKey(activeThreadRef));
}

/** Whether the currently open chat belongs to this task-only emergency. */
export function taskEmergencyHasActiveThread(
  entry: { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord },
  activeThreadRef: ScopedThreadRef | null | undefined,
  servers?: readonly FocusServer[],
): boolean {
  if (!activeThreadRef) return false;
  return taskThreadKeys(entry, servers).includes(threadKey(activeThreadRef));
}

function emergencyRoleForTurnRole(turnRole: FactoryTurnRole | null | undefined): {
  readonly role: EmergencyAgentRole;
  readonly roleLabel: string;
} {
  switch (turnRole) {
    case "repair":
    case "rollout":
      return { role: "active_fix", roleLabel: "Active Fix" };
    case "review":
      return { role: "audit", roleLabel: "Review" };
    default:
      return { role: "lead", roleLabel: "Lead Commander" };
  }
}

function matchingTaskTurn(
  entry: { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord },
  targetKey: string,
): {
  readonly role: FactoryTurnRole;
  readonly turnSeq: number | null;
  readonly active: boolean;
} | null {
  const agent = entry.task.activeAgent;
  if (
    agent?.threadId &&
    threadKey({
      environmentId: agent.environmentId ?? entry.environmentId,
      threadId: agent.threadId,
    }) === targetKey
  ) {
    return { role: agent.role, turnSeq: agent.turnSeq, active: true };
  }
  const turns = orderedTurns(entry.task);
  for (let index = turns.length - 1; index >= 0; index -= 1) {
    const turn = turns[index]!;
    if (!turn.threadId) continue;
    const key = threadKey({
      environmentId: turn.environmentId ?? entry.environmentId,
      threadId: turn.threadId,
    });
    if (key === targetKey) {
      return { role: turn.role, turnSeq: turn.turnSeq, active: turn.state === "active" };
    }
  }
  return null;
}

/**
 * Child row for a task-only emergency when the open chat is an older turn or secondary linked
 * thread distinct from `taskPrimaryChat`, so the open chat stays selectable with its own role
 * and destination rather than highlighting a card that opens a different thread.
 */
export function taskEmergencyChildChats(
  entry: { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord },
  activeThreadRef: ScopedThreadRef | null | undefined,
  servers?: readonly FocusServer[],
): readonly IncidentChildChat[] {
  if (!activeThreadRef) return [];
  const activeKey = threadKey(activeThreadRef);
  if (!taskThreadKeys(entry, servers).includes(activeKey)) return [];
  const primary = taskPrimaryChat(entry.task, entry.environmentId, servers);
  if (primary && threadKey(primary) === activeKey) return [];
  const matchedTurn = matchingTaskTurn(entry, activeKey);
  const turnRole =
    matchedTurn?.role ?? entry.task.activeAgent?.role ?? activeTurn(entry.task)?.role;
  const { role, roleLabel } = emergencyRoleForTurnRole(turnRole);
  const kind: IncidentChildChat["kind"] =
    role === "active_fix" ? "active_fix" : role === "audit" ? "audit" : "supporting";
  const stageLabel = matchedTurn?.turnSeq != null ? `Turn ${matchedTurn.turnSeq}` : "Earlier turn";
  return [
    {
      key: `turn:${entry.task.id}:${activeKey}`,
      taskId: entry.task.id,
      kind,
      roleLabel,
      title: cleanEmergencyTitle(entry.task.title),
      stageLabel,
      prNumber: null,
      active: matchedTurn?.active ?? false,
      blocked: false,
      isCurrent: true,
      ref: activeThreadRef,
    },
  ];
}

/** The repair Factory is pushing for an outage now. */
export function incidentActiveFix({
  coordination,
}: Pick<FactoryIncident, "coordination">): FactoryIncidentFix | null {
  if (!coordination.activeFixTaskId) return null;
  return coordination.fixes.find((fix) => fix.taskId === coordination.activeFixTaskId) ?? null;
}

/** An active, non-closed repair that should be advertised as the Active Fix. */
function liveActiveFix(incident: Pick<FactoryIncident, "coordination">): FactoryIncidentFix | null {
  return selectLiveIncidentFix(incident.coordination);
}

/** How long the outage has lasted: Factory's total once recovered, a running clock until then. */
export function incidentDowntimeMs(incident: FactoryIncident, nowMs: number): number {
  const reported = Math.max(0, Math.round(incident.downtimeSeconds * 1000));
  if (incident.recoveredAt !== null) return reported;
  return elapsedMs(incident.startedAt, nowMs) ?? reported;
}

const incidentStatusName: Record<FactoryIncident["status"], string> = {
  stalled: "Stalled",
  degraded: "Degraded",
  contained: "Contained",
  recovered: "Recovered",
};
export function incidentStatusLabel(status: FactoryIncident["status"]): string {
  return incidentStatusName[status];
}

const incidentFixStageName: Record<FactoryIncidentFix["stage"], string> = {
  queued: "Queued",
  patching: "Patching",
  reviewing: "Reviewing",
  deploying: "Deploying",
  converging: "Converging",
  live: "Live",
  merged: "Merged",
  blocked: "Blocked",
  closed: "Closed",
};
export function incidentFixStageLabel(stage: FactoryIncidentFix["stage"]): string {
  return incidentFixStageName[stage];
}

/** Such as `8 customers`. Null when no customer is affected. */
export function incidentCustomersLabel(incident: FactoryIncident): string | null {
  const count = incident.affectedCustomers.length;
  return count ? `${count} ${count === 1 ? "customer" : "customers"}` : null;
}

export interface AffectedCustomersSummary {
  readonly total: number;
  readonly names: readonly string[];
  readonly overflow: number;
  readonly stalledCount: number;
  /** Compact list for emergency cards, e.g. `Org Alpha, Org Beta +3`. */
  readonly label: string;
}

/** Unified affected customers ordered worst-first so an outage card names who is hit in <1s. */
export function incidentAffectedCustomersSummary(
  incident: FactoryIncident,
  maxNames = 2,
): AffectedCustomersSummary | null {
  const valid = incident.affectedCustomers.filter((item) => item.customer.trim().length > 0);
  if (!valid.length) return null;
  const sorted = sortAffectedCustomers(valid);
  const names = sorted.slice(0, Math.max(1, maxNames)).map((item) => item.customer.trim());
  const overflow = Math.max(0, sorted.length - names.length);
  const stalledCount = sorted.filter((item) => item.status === "stalled").length;
  return {
    total: sorted.length,
    names,
    overflow,
    stalledCount,
    label: overflow > 0 ? `${names.join(", ")} +${overflow}` : names.join(", "),
  };
}

export interface IncidentChildChat {
  readonly key: string;
  readonly taskId: string;
  readonly kind: "active_fix" | "fix" | "audit" | "supporting";
  /** Plain-English role label for the row, e.g. "Active Fix", "Fix", "Post-Hoc Audit", "Related Fire". */
  readonly roleLabel: string;
  readonly title: string;
  readonly stageLabel: string;
  readonly prNumber: number | null;
  readonly active: boolean;
  readonly blocked: boolean;
  /** True when the user is currently talking in this exact agent thread. */
  readonly isCurrent: boolean;
  readonly ref: ScopedThreadRef | null;
}

export interface IncidentLeadFixMeta {
  readonly taskId: string;
  readonly title: string;
  readonly stageLabel: string;
  readonly prNumber: number | null;
  readonly blocked: boolean;
}

/**
 * When the primary card click opens the active fix's own thread (either because the commander
 * ships its own fix or because no commander thread exists yet), surface the fix's deploy stage
 * and PR number inline on the primary card instead of dropping or duplicating it.
 */
export function incidentLeadFixMeta(
  incident: FactoryIncident,
  fallbackEnvId: EnvironmentId,
  servers?: readonly FocusServer[],
): IncidentLeadFixMeta | null {
  const activeFix = liveActiveFix(incident);
  if (!activeFix) return null;
  const primaryRef = incidentPrimaryChat(incident, fallbackEnvId, servers);
  const fixRef = resolvedFixThread(activeFix, fallbackEnvId, servers, incident, false);
  if (!primaryRef || !fixRef || threadKey(primaryRef) !== threadKey(fixRef)) return null;
  return {
    taskId: activeFix.taskId,
    title: cleanEmergencyTitle(activeFix.title),
    stageLabel: incidentFixStageLabel(activeFix.stage),
    prNumber: activeFix.delivery?.prNumber ?? null,
    blocked: activeFix.stage === "blocked",
  };
}

/**
 * Child repair/audit/supporting rows for an outage card, excluding the primary card's thread.
 * Audits are deduplicated by scoped thread key, and any open chat belonging to the outage is
 * always included with `isCurrent: true` so the active agent stays under Emergency.
 */
export function incidentChildChats(
  incident: FactoryIncident,
  fallbackEnvId: EnvironmentId,
  servers?: readonly FocusServer[],
  activeThreadRef?: ScopedThreadRef | null,
): readonly IncidentChildChat[] {
  const primaryRef = incidentPrimaryChat(incident, fallbackEnvId, servers);
  const primaryKey = primaryRef ? threadKey(primaryRef) : null;
  const activeKey = activeThreadRef ? threadKey(activeThreadRef) : null;
  const activeFix = liveActiveFix(incident);
  const orderedFixes = [
    ...(activeFix ? [activeFix] : []),
    ...incident.coordination.fixes.filter(
      (fix) =>
        fix.taskId !== activeFix?.taskId &&
        (fix.active || (fix.stage !== "closed" && fix.stage !== "live")),
    ),
  ];
  const seenThreads = new Set<string>();
  const seenKeys = new Set<string>();
  const results: IncidentChildChat[] = [];

  for (const fix of orderedFixes) {
    const ref = resolvedFixThread(fix, fallbackEnvId, servers, incident, false);
    const tKey = ref ? threadKey(ref) : null;
    const kind = fix.taskId === activeFix?.taskId ? "active_fix" : "fix";
    const rowKey = `${kind}:${fix.taskId}:${tKey ?? "no-thread"}`;
    if (tKey && tKey === primaryKey) continue;
    if ((tKey && seenThreads.has(tKey)) || seenKeys.has(rowKey)) continue;
    seenKeys.add(rowKey);
    if (tKey) seenThreads.add(tKey);
    results.push({
      key: rowKey,
      taskId: fix.taskId,
      kind,
      roleLabel: kind === "active_fix" ? "Active Fix" : "Fix",
      title: cleanEmergencyTitle(fix.title),
      stageLabel: incidentFixStageLabel(fix.stage),
      prNumber: fix.delivery?.prNumber ?? null,
      active: fix.active,
      blocked: fix.stage === "blocked",
      isCurrent: activeKey !== null && tKey === activeKey,
      ref,
    });
  }

  for (const fix of incident.coordination.fixes) {
    const audit = fix.audit;
    if (!audit) continue;
    const auditRef =
      incidentChatThread(audit, fallbackEnvId) ??
      (servers
        ? taskLinkThread(
            servers,
            audit.taskId,
            fallbackEnvId,
            false,
            directKeysExcluding(incident, fallbackEnvId, audit),
          )
        : null);
    if (!audit.active && !auditRef) continue;
    const auditKey = auditRef ? threadKey(auditRef) : null;
    const rowKey = `audit:${audit.taskId}:${auditKey ?? "no-thread"}`;
    if (auditKey && auditKey === primaryKey) continue;
    if ((auditKey && seenThreads.has(auditKey)) || seenKeys.has(rowKey)) continue;
    seenKeys.add(rowKey);
    if (auditKey) seenThreads.add(auditKey);
    results.push({
      key: rowKey,
      taskId: audit.taskId,
      kind: "audit",
      roleLabel: "Post-Hoc Audit",
      title: cleanEmergencyTitle(audit.title),
      stageLabel: "Audit",
      prNumber: null,
      active: audit.active,
      blocked: false,
      isCurrent: activeKey !== null && auditKey === activeKey,
      ref: auditRef,
    });
  }

  // Guarantee the exact agent thread the user is currently talking in shows up under Emergency.
  if (activeKey && activeKey !== primaryKey && !seenThreads.has(activeKey)) {
    const activeFixMatch = incident.coordination.fixes.find((fix) => {
      const ref = resolvedFixThread(fix, fallbackEnvId, servers, incident, false);
      return ref !== null && threadKey(ref) === activeKey;
    });
    if (activeFixMatch) {
      const rowKey = `fix:${activeFixMatch.taskId}:${activeKey}`;
      results.push({
        key: rowKey,
        taskId: activeFixMatch.taskId,
        kind: activeFixMatch.taskId === activeFix?.taskId ? "active_fix" : "fix",
        roleLabel: activeFixMatch.taskId === activeFix?.taskId ? "Active Fix" : "Fix",
        title: cleanEmergencyTitle(activeFixMatch.title),
        stageLabel: incidentFixStageLabel(activeFixMatch.stage),
        prNumber: activeFixMatch.delivery?.prNumber ?? null,
        active: activeFixMatch.active,
        blocked: activeFixMatch.stage === "blocked",
        isCurrent: true,
        ref: activeThreadRef!,
      });
    } else {
      const supportingMatch = incident.coordination.supporting.find((chat) => {
        const ref =
          incidentChatThread(chat, fallbackEnvId) ??
          (servers
            ? taskLinkThread(
                servers,
                chat.taskId,
                fallbackEnvId,
                false,
                directKeysExcluding(incident, fallbackEnvId, chat),
              )
            : null);
        return ref !== null && threadKey(ref) === activeKey;
      });
      if (supportingMatch) {
        const rowKey = `supporting:${supportingMatch.taskId}:${activeKey}`;
        results.push({
          key: rowKey,
          taskId: supportingMatch.taskId,
          kind: "supporting",
          roleLabel: "Related Fire",
          title: cleanEmergencyTitle(supportingMatch.title),
          stageLabel: "Related Fire",
          prNumber: null,
          active: supportingMatch.active,
          blocked: false,
          isCurrent: true,
          ref: activeThreadRef!,
        });
      } else if (incidentThreadKeys(incident, fallbackEnvId, servers).includes(activeKey)) {
        const rowKey = `supporting:${incident.id}:${activeKey}`;
        results.push({
          key: rowKey,
          taskId: incident.id,
          kind: "supporting",
          roleLabel: "Emergency Chat",
          title: cleanEmergencyTitle(incident.title),
          stageLabel: "Active Chat",
          prNumber: null,
          active: true,
          blocked: false,
          isCurrent: true,
          ref: activeThreadRef!,
        });
      }
    }
  }
  return results;
}

/** Such as `24 alerts`. Null before the first alert. */
export function incidentAlertsLabel({ alertCount }: FactoryIncident): string | null {
  return alertCount > 0 ? `${alertCount} ${alertCount === 1 ? "alert" : "alerts"}` : null;
}

/** Whether production no longer suffers from the outage, though it may not be over. */
export function incidentIsCalm({ status }: FactoryIncident): boolean {
  return status === "contained" || status === "recovered";
}

/** An outage's one alarm, in the shape every alarm label reads. */
export function incidentAlarmTarget({ alarmState, ringAt }: FactoryIncident) {
  return { alarmState, alarmFireAt: ringAt };
}

export function incidentAlarmLabel(incident: FactoryIncident, now: number): string | null {
  return alarmLabel(incidentAlarmTarget(incident), now);
}

export function compactIncidentAlarmLabel(incident: FactoryIncident, now: number): string {
  return compactAlarmLabel(incidentAlarmTarget(incident), now);
}

/** What a collapsed group of outages says for all of them, as `emergencySummary` does for tasks. */
export function incidentSummary(entries: readonly FleetIncident[]) {
  const alarm = loudestAlarm(entries, ({ incident }) => incidentAlarmTarget(incident))?.incident;
  const first = entries[0]?.incident;
  const calm =
    !!first &&
    alarm?.alarmState !== "firing" &&
    entries.every(({ incident }) => incidentIsCalm(incident));
  if (calm) {
    const sameStatus = entries.every(({ incident }) => incident.status === first.status);
    return { calm, alarm, statusLabel: sameStatus ? incidentStatusLabel(first.status) : null };
  }
  if (!first || alarm) return { calm: false, alarm, statusLabel: null };
  const phases = entries.map(({ incident }) => incidentLivePhase(incident));
  const statusLabel = phases.some((item) => item.phase === "active_fire")
    ? "Active Fire"
    : phases.some((item) => item.phase === "hotfixing")
      ? "Hotfixing"
      : null;
  return { calm: false, alarm: undefined, statusLabel };
}

/** What a HUD group's header says for the alerts under it. A ringing chat still speaks over it. */
export interface HudGroupSummary {
  readonly calm: boolean;
  /** The alarm to count down to, if any. */
  readonly alarm: AlarmRun | undefined;
  /** What the alerts have in common, shown while no alarm is pending. */
  readonly label: string | null;
  /** Every alert was dismissed, and is listed only because its chat is open. */
  readonly dismissedOnly: boolean;
}

const dismissedHudSummary: HudGroupSummary = {
  calm: true,
  alarm: undefined,
  label: "Dismissed",
  dismissedOnly: true,
};

/** The header speaks for the pinned emergencies. A dismissed one never sets its urgency or clock. */
export function summarizeHudEmergencyGroup(entries: readonly FleetHudEmergency[]): HudGroupSummary {
  const pinned = entries.filter((entry) => entry.pinned);
  if (entries.length && !pinned.length) return dismissedHudSummary;
  const { calm, alarm, phase } = emergencySummary(pinned);
  return { calm, alarm, label: phase, dismissedOnly: false };
}

/** `summarizeHudEmergencyGroup` for the outages of an incident feed. */
export function summarizeHudIncidentGroup(entries: readonly FleetHudIncident[]): HudGroupSummary {
  const pinned = entries.filter((entry) => entry.pinned);
  if (entries.length && !pinned.length) return dismissedHudSummary;
  const { calm, alarm, statusLabel } = incidentSummary(pinned);
  return {
    calm,
    alarm: alarm && incidentAlarmTarget(alarm),
    label: statusLabel,
    dismissedOnly: false,
  };
}

/** Whether any connected server currently has an uncontained fire or firing alarm across feeds. */
export function incidentHasActiveAlert(servers: readonly FocusServer[]): boolean {
  if (
    selectCustomerWatch(servers).some((item) => item.tone === "red" || item.phase === "active_fire")
  ) {
    return true;
  }
  if (hasFactoryIncidentFeed(servers)) {
    return fleetIncidents(servers).some(
      ({ incident }) => !incidentIsCalm(incident) || incident.alarmState === "firing",
    );
  }
  return fleetEmergencies(servers).some(
    ({ task }) => !taskEmergencyLivePhase(task).calm || task.alarmState === "firing",
  );
}

/** Direct thread keys claimed by other chat roles on this incident, so taskLinks never steal them. */
function directKeysExcluding(
  incident: Pick<FactoryIncident, "coordination">,
  fallbackEnvId: EnvironmentId,
  ownChat: FactoryIncidentChat | null | undefined,
): Set<string> {
  const keys = new Set<string>();
  const chats: readonly (FactoryIncidentChat | null)[] = [
    incident.coordination.commander,
    ...incident.coordination.fixes.flatMap((fix) => [fix, fix.audit]),
    ...incident.coordination.supporting,
  ];
  for (const chat of chats) {
    if (!chat || chat === ownChat) continue;
    const ref = incidentChatThread(chat, fallbackEnvId);
    if (ref) keys.add(threadKey(ref));
  }
  return keys;
}

function taskLinkThread(
  servers: readonly FocusServer[],
  taskId: string,
  fallbackEnvId: EnvironmentId,
  primaryOnly = false,
  excludeKeys?: ReadonlySet<string>,
): ScopedThreadRef | null {
  let secondary: ScopedThreadRef | null = null;
  for (const server of boardServers(servers)) {
    const links = server.board?.taskLinks;
    if (!links?.length) continue;
    for (const link of links) {
      if (link.nodeId !== taskId) continue;
      const ref: ScopedThreadRef = {
        environmentId: link.environmentId ?? server.environmentId ?? fallbackEnvId,
        threadId: link.threadId,
      };
      if (excludeKeys?.has(threadKey(ref))) continue;
      if (link.primary !== false) return ref;
      if (!primaryOnly) secondary ??= ref;
    }
  }
  return primaryOnly ? null : secondary;
}

function taskLinkThreadKeys(
  servers: readonly FocusServer[] | undefined,
  taskIds: readonly string[],
  fallbackEnvId: EnvironmentId,
): string[] {
  if (!servers?.length || !taskIds.length) return [];
  const wanted = new Set(taskIds);
  const keys: string[] = [];
  for (const server of boardServers(servers)) {
    const links = server.board?.taskLinks;
    if (!links?.length) continue;
    for (const link of links) {
      if (!wanted.has(link.nodeId)) continue;
      keys.push(
        threadKey({
          environmentId: link.environmentId ?? server.environmentId ?? fallbackEnvId,
          threadId: link.threadId,
        }),
      );
    }
  }
  return keys;
}

/**
 * Primary chat destination for clicking an outage HUD card: commander thread -> commander
 * primary task link -> active fix chat/primary link -> other fixes/supporting chats -> any
 * secondary task link. Null only when no chat exists.
 */
export function incidentPrimaryChat(
  incident: FactoryIncident,
  fallbackEnvId: EnvironmentId,
  servers?: readonly FocusServer[],
): ScopedThreadRef | null {
  const commander = incidentCommanderThread(incident, fallbackEnvId);
  if (commander) return commander;
  const commanderIds =
    incident.id !== incident.coordination.commander.taskId
      ? [incident.coordination.commander.taskId, incident.id]
      : [incident.coordination.commander.taskId];
  if (servers) {
    const excludeCommander = directKeysExcluding(
      incident,
      fallbackEnvId,
      incident.coordination.commander,
    );
    for (const id of commanderIds) {
      const ref = taskLinkThread(servers, id, fallbackEnvId, true, excludeCommander);
      if (ref) return ref;
    }
  }
  const activeFix = liveActiveFix(incident);
  if (activeFix) {
    const ref = resolvedFixThread(activeFix, fallbackEnvId, servers, incident, true);
    if (ref) return ref;
  }
  for (const fix of incident.coordination.fixes) {
    const ref = resolvedFixThread(fix, fallbackEnvId, servers, incident, true);
    if (ref) return ref;
    if (fix.audit) {
      const auditRef =
        incidentChatThread(fix.audit, fallbackEnvId) ??
        (servers
          ? taskLinkThread(
              servers,
              fix.audit.taskId,
              fallbackEnvId,
              true,
              directKeysExcluding(incident, fallbackEnvId, fix.audit),
            )
          : null);
      if (auditRef) return auditRef;
    }
  }
  for (const chat of incident.coordination.supporting) {
    const ref =
      incidentChatThread(chat, fallbackEnvId) ??
      (servers
        ? taskLinkThread(
            servers,
            chat.taskId,
            fallbackEnvId,
            true,
            directKeysExcluding(incident, fallbackEnvId, chat),
          )
        : null);
    if (ref) return ref;
  }
  if (servers) {
    for (const id of [
      ...commanderIds,
      ...(activeFix ? [activeFix.taskId] : []),
      ...incidentTaskIds(incident),
    ]) {
      const ref = taskLinkThread(servers, id, fallbackEnvId, false);
      if (ref) return ref;
    }
  }
  return null;
}

/** Primary chat destination for a task-only emergency HUD card: latest work chat, then task link. */
export function taskPrimaryChat(
  task: WorkChatTask & { readonly id: string },
  fallbackEnvId: EnvironmentId,
  servers?: readonly FocusServer[],
): ScopedThreadRef | null {
  return (
    latestWorkChat(task, fallbackEnvId) ??
    (servers ? taskLinkThread(servers, task.id, fallbackEnvId) : null)
  );
}

/** Finds the specific incident chat node (commander, fix, audit, or supporting) backing an open thread. */
export function incidentChatForThread(
  { environmentId, incident }: FleetIncident,
  threadRef: ScopedThreadRef,
): FactoryIncidentChat | null {
  const target = threadKey(threadRef);
  const candidates: readonly (FactoryIncidentChat | null)[] = [
    incident.coordination.commander,
    ...incident.coordination.fixes.flatMap((fix) => [fix, fix.audit]),
    ...incident.coordination.supporting,
  ];
  for (const chat of candidates) {
    const ref = incidentChatThread(chat, environmentId);
    if (chat && ref && threadKey(ref) === target) return chat;
  }
  return null;
}

export interface IncidentChatJump {
  readonly kind: "lead" | "active_fix";
  readonly label: string;
  readonly ref: ScopedThreadRef;
}

function resolvedCommanderThread(
  incident: Pick<FactoryIncident, "coordination"> & Partial<Pick<FactoryIncident, "id">>,
  fallbackEnvId: EnvironmentId,
  servers?: readonly FocusServer[],
): ScopedThreadRef | null {
  const direct = incidentCommanderThread(incident, fallbackEnvId);
  if (direct) return direct;
  if (!servers) return null;
  const exclude = directKeysExcluding(incident, fallbackEnvId, incident.coordination.commander);
  return (
    taskLinkThread(servers, incident.coordination.commander.taskId, fallbackEnvId, true, exclude) ??
    (incident.id && incident.id !== incident.coordination.commander.taskId
      ? taskLinkThread(servers, incident.id, fallbackEnvId, true, exclude)
      : null)
  );
}

function resolvedFixThread(
  fix: FactoryIncidentFix,
  fallbackEnvId: EnvironmentId,
  servers?: readonly FocusServer[],
  incident?: Pick<FactoryIncident, "coordination">,
  primaryOnly = true,
): ScopedThreadRef | null {
  return (
    incidentFixThread(fix, fallbackEnvId) ??
    (servers
      ? taskLinkThread(
          servers,
          fix.taskId,
          fallbackEnvId,
          primaryOnly,
          incident ? directKeysExcluding(incident, fallbackEnvId, fix) : undefined,
        )
      : null)
  );
}

/**
 * Shared 1-click navigation destinations inside a chat's emergency context strip (Web & Mobile):
 * shows Lead Chat and Active Fix Chat, excluding the chat currently open and deduplicating by
 * scoped thread identity.
 */
export function incidentContextChatLinks(
  { environmentId, incident }: FleetIncident,
  currentRef?: ScopedThreadRef | null,
  servers?: readonly FocusServer[],
): readonly IncidentChatJump[] {
  const currentKey = currentRef ? threadKey(currentRef) : null;
  const seen = new Set<string>(currentKey ? [currentKey] : []);
  const links: IncidentChatJump[] = [];
  const leadRef = resolvedCommanderThread(incident, environmentId, servers);
  if (leadRef) {
    const key = threadKey(leadRef);
    if (!seen.has(key)) {
      seen.add(key);
      links.push({ kind: "lead", label: "Lead Chat", ref: leadRef });
    }
  }
  const activeFix = liveActiveFix(incident);
  if (activeFix) {
    const fixRef = resolvedFixThread(activeFix, environmentId, servers, incident);
    if (fixRef) {
      const key = threadKey(fixRef);
      if (!seen.has(key)) {
        seen.add(key);
        links.push({
          kind: "active_fix",
          label: `Active Fix · ${incidentFixStageLabel(activeFix.stage)}`,
          ref: fixRef,
        });
      }
    }
  }
  return links;
}

export interface IncidentHeaderChatButtons {
  readonly primary: {
    readonly kind: "fix" | "lead";
    readonly label: string;
    readonly ref: ScopedThreadRef;
  } | null;
  readonly secondary: {
    readonly kind: "lead";
    readonly label: string;
    readonly ref: ScopedThreadRef;
  } | null;
}

/**
 * War Room header chat actions shared by Web & Mobile: compares scoped thread identity so
 * cross-environment chats with matching thread IDs never collapse into one button. Never
 * advertises a closed historical repair as the Active Fix.
 */
export function incidentHeaderChatButtons(
  incident: Pick<FactoryIncident, "coordination"> & Partial<Pick<FactoryIncident, "id">>,
  fallbackEnvId: EnvironmentId,
  servers?: readonly FocusServer[],
): IncidentHeaderChatButtons {
  const activeFix = liveActiveFix(incident);
  const fixRef = activeFix ? resolvedFixThread(activeFix, fallbackEnvId, servers, incident) : null;
  const leadRef = resolvedCommanderThread(incident, fallbackEnvId, servers);
  if (fixRef) {
    const showLead = leadRef !== null && threadKey(leadRef) !== threadKey(fixRef);
    return {
      primary: { kind: "fix", label: "Jump to Active Fix Chat", ref: fixRef },
      secondary: showLead ? { kind: "lead", label: "Open Lead Chat", ref: leadRef } : null,
    };
  }
  if (leadRef) {
    return {
      primary: { kind: "lead", label: "Open Lead Chat", ref: leadRef },
      secondary: null,
    };
  }
  return { primary: null, secondary: null };
}

export type EmergencyAgentRole = "lead" | "active_fix" | "fix" | "audit" | "supporting";

export interface EmergencyThreadDisplay {
  readonly incidentId: string;
  readonly role: EmergencyAgentRole;
  /** Plain-English role label, e.g. "Lead Commander", "Active Fix", "Post-Hoc Audit", "Related Fire". */
  readonly roleLabel: string;
  /** Clean live plain-English title for this chat (never stale raw pager/detector noise). */
  readonly title: string;
  /** Clean live plain-English title of the parent emergency. */
  readonly incidentTitle: string;
  /** True when multiple agents belong to this emergency so role labels distinguish them clearly. */
  readonly hasMultipleAgents: boolean;
  /** Single-line display title for sidebar/list rows, including role when needed. */
  readonly sidebarTitle: string;
}

function indexTaskLinksByTaskId(servers: readonly FocusServer[]): Map<string, string[]> {
  const byTaskId = new Map<string, string[]>();
  for (const server of boardServers(servers)) {
    const links = server.board?.taskLinks;
    if (!links?.length) continue;
    for (const link of links) {
      const key = threadKey({
        environmentId: link.environmentId ?? server.environmentId,
        threadId: link.threadId,
      });
      const existing = byTaskId.get(link.nodeId);
      if (existing) {
        if (!existing.includes(key)) existing.push(key);
      } else {
        byTaskId.set(link.nodeId, [key]);
      }
    }
  }
  return byTaskId;
}

function buildEmergencyDisplayRecord(
  incidentId: string,
  incidentTitle: string,
  role: EmergencyAgentRole,
  roleLabel: string,
  rawChatTitle: string | undefined,
  hasMultipleAgents: boolean,
): EmergencyThreadDisplay {
  const cleaned = cleanEmergencyTitle(rawChatTitle || "");
  const title = role === "lead" ? incidentTitle : cleaned || incidentTitle;
  const sidebarTitle = hasMultipleAgents ? `${roleLabel} · ${title}` : title;
  return {
    incidentId,
    role,
    roleLabel,
    title,
    incidentTitle,
    hasMultipleAgents,
    sidebarTitle,
  };
}

/**
 * Builds a single O(incidents + emergencies + taskLinks) scoped-thread display index per fleet
 * snapshot. Exact scoped thread matches across all roles take priority over task-link fallback
 * (preventing an audit sharing a repair's task ID from being mislabeled as Active Fix), while
 * preserving a combined label when the commander genuinely ships its own active fix.
 */
export function buildEmergencyThreadDisplayIndex(
  servers: readonly FocusServer[],
  taskLookup?: FactoryTaskLookup,
): ReadonlyMap<string, EmergencyThreadDisplay> {
  const index = new Map<string, EmergencyThreadDisplay>();
  const linksByTaskId = indexTaskLinksByTaskId(servers);

  const setIfMissing = (key: string, entry: EmergencyThreadDisplay) => {
    if (!index.has(key)) index.set(key, entry);
  };

  for (const { environmentId, incident } of fleetAllIncidents(servers)) {
    const incidentTitle = cleanEmergencyTitle(incident.title || "");
    const activeFix = liveActiveFix(incident);

    const directKeyOf = (chat: FactoryIncidentChat | null | undefined): string | null => {
      const ref = incidentChatThread(chat ?? null, environmentId);
      return ref ? threadKey(ref) : null;
    };

    const commanderKey = directKeyOf(incident.coordination.commander);
    const activeFixKey = directKeyOf(activeFix);
    const allThreadKeys = new Set<string>();
    const collectKeys = (chat: FactoryIncidentChat | null | undefined, taskId?: string) => {
      const direct = directKeyOf(chat);
      if (direct) allThreadKeys.add(direct);
      const id = taskId ?? chat?.taskId;
      if (id) {
        for (const key of linksByTaskId.get(id) ?? []) allThreadKeys.add(key);
      }
    };
    collectKeys(incident.coordination.commander);
    if (incident.id !== incident.coordination.commander.taskId) {
      for (const key of linksByTaskId.get(incident.id) ?? []) allThreadKeys.add(key);
    }
    for (const fix of incident.coordination.fixes) {
      collectKeys(fix);
      if (fix.audit) collectKeys(fix.audit);
    }
    for (const supporting of incident.coordination.supporting) {
      collectKeys(supporting);
    }

    const hasMultipleAgents =
      allThreadKeys.size > 1 ||
      incident.coordination.fixes.length > 0 ||
      incident.coordination.supporting.length > 0;

    const commanderIsAlsoActiveFix =
      activeFix !== null &&
      ((commanderKey !== null && activeFixKey === commanderKey) ||
        (activeFixKey === null &&
          (activeFix.taskId === incident.coordination.commander.taskId ||
            activeFix.taskId === incident.id)));

    const leadLabel = commanderIsAlsoActiveFix ? "Lead Commander · Active Fix" : "Lead Commander";

    const makeDisplay = (
      role: EmergencyAgentRole,
      roleLabel: string,
      rawChatTitle: string | undefined,
    ) =>
      buildEmergencyDisplayRecord(
        incident.id,
        incidentTitle,
        role,
        roleLabel,
        rawChatTitle,
        hasMultipleAgents,
      );

    // Pass 1: exact scoped thread matches across every role take priority over task-link fallback.
    if (commanderKey) {
      setIfMissing(commanderKey, makeDisplay("lead", leadLabel, incident.title));
    }
    if (activeFix && activeFixKey) {
      setIfMissing(activeFixKey, makeDisplay("active_fix", "Active Fix", activeFix.title));
    }
    for (const fix of incident.coordination.fixes) {
      const fixKey = directKeyOf(fix);
      if (fixKey) {
        const isActive = activeFix !== null && fix.taskId === activeFix.taskId;
        setIfMissing(
          fixKey,
          makeDisplay(isActive ? "active_fix" : "fix", isActive ? "Active Fix" : "Fix", fix.title),
        );
      }
      const auditKey = directKeyOf(fix.audit);
      if (fix.audit && auditKey) {
        setIfMissing(auditKey, makeDisplay("audit", "Post-Hoc Audit", fix.audit.title));
      }
    }
    for (const supporting of incident.coordination.supporting) {
      const supportingKey = directKeyOf(supporting);
      if (supportingKey) {
        setIfMissing(supportingKey, makeDisplay("supporting", "Related Fire", supporting.title));
      }
    }

    // Pass 2: task-link fallback only for threads with no direct chat match in the incident feed.
    const applyTaskLinks = (taskId: string, display: EmergencyThreadDisplay) => {
      for (const key of linksByTaskId.get(taskId) ?? []) {
        setIfMissing(key, display);
      }
    };
    const leadDisplay = makeDisplay("lead", leadLabel, incident.title);
    applyTaskLinks(incident.coordination.commander.taskId, leadDisplay);
    if (incident.id !== incident.coordination.commander.taskId) {
      applyTaskLinks(incident.id, leadDisplay);
    }
    if (activeFix) {
      applyTaskLinks(activeFix.taskId, makeDisplay("active_fix", "Active Fix", activeFix.title));
    }
    for (const fix of incident.coordination.fixes) {
      const isActive = activeFix !== null && fix.taskId === activeFix.taskId;
      applyTaskLinks(
        fix.taskId,
        makeDisplay(isActive ? "active_fix" : "fix", isActive ? "Active Fix" : "Fix", fix.title),
      );
      if (fix.audit) {
        applyTaskLinks(fix.audit.taskId, makeDisplay("audit", "Post-Hoc Audit", fix.audit.title));
      }
    }
    for (const supporting of incident.coordination.supporting) {
      applyTaskLinks(
        supporting.taskId,
        makeDisplay("supporting", "Related Fire", supporting.title),
      );
    }
  }

  for (const { environmentId, task } of allEmergencyTasks(servers, taskLookup)) {
    const title = cleanEmergencyTitle(task.title || "");
    const distinctThreadKeys = new Set<string>();
    const agent = task.activeAgent;
    if (agent?.threadId) {
      distinctThreadKeys.add(
        threadKey({
          environmentId: agent.environmentId ?? environmentId,
          threadId: agent.threadId,
        }),
      );
    }
    const turns = orderedTurns(task);
    for (const turn of turns) {
      if (turn.threadId) {
        distinctThreadKeys.add(
          threadKey({
            environmentId: turn.environmentId ?? environmentId,
            threadId: turn.threadId,
          }),
        );
      }
    }
    for (const key of linksByTaskId.get(task.id) ?? []) distinctThreadKeys.add(key);
    const hasMultipleAgents = distinctThreadKeys.size > 1;

    const recordTurn = (key: string, turnRole: FactoryTurnRole | null | undefined) => {
      const { role, roleLabel } = emergencyRoleForTurnRole(turnRole);
      setIfMissing(
        key,
        buildEmergencyDisplayRecord(task.id, title, role, roleLabel, task.title, hasMultipleAgents),
      );
    };

    if (agent?.threadId) {
      recordTurn(
        threadKey({
          environmentId: agent.environmentId ?? environmentId,
          threadId: agent.threadId,
        }),
        agent.role,
      );
    }
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const turn = turns[i]!;
      if (!turn.threadId) continue;
      recordTurn(
        threadKey({ environmentId: turn.environmentId ?? environmentId, threadId: turn.threadId }),
        turn.role,
      );
    }
    const fallbackRole = agent?.role ?? activeTurn(task)?.role;
    for (const key of linksByTaskId.get(task.id) ?? []) {
      recordTurn(key, fallbackRole);
    }
  }

  return index;
}

/**
 * Resolves the live plain-English title and agent role for any thread working a Factory
 * emergency (lead commander, active fix, secondary fix, audit, folded fire, or task-only
 * emergency including historical turns and dismissed tasks). Returns null for ordinary chats.
 */
export function resolveEmergencyThreadDisplay(
  servers: readonly FocusServer[],
  threadRef: ScopedThreadRef,
  fallbackTitle?: string,
  taskLookup?: FactoryTaskLookup,
): EmergencyThreadDisplay | null {
  const entry = buildEmergencyThreadDisplayIndex(servers, taskLookup).get(threadKey(threadRef));
  if (!entry) return null;
  if (entry.title || !fallbackTitle) return entry;
  const fallback = cleanEmergencyTitle(fallbackTitle);
  if (!fallback) return entry;
  return {
    ...entry,
    title: fallback,
    incidentTitle: entry.incidentTitle || fallback,
    sidebarTitle: entry.hasMultipleAgents ? `${entry.roleLabel} · ${fallback}` : fallback,
  };
}

/** Finds the unified incident that owns a Factory task or open chat thread, if any. */
export function findIncidentForTaskOrThread(
  servers: readonly FocusServer[],
  taskId: string | undefined,
  threadRef: ScopedThreadRef,
): FleetIncident | undefined {
  const all = fleetAllIncidents(servers);
  if (!all.length) return undefined;
  const byTask = findIncidentByRef(all, taskId);
  if (byTask) return byTask;
  const key = threadKey(threadRef);
  return all.find(({ environmentId, incident }) =>
    incidentThreadKeys(incident, environmentId, servers).includes(key),
  );
}

function incidentChatThread(
  chat: FactoryIncidentChat | null,
  fallback: EnvironmentId,
): ScopedThreadRef | null {
  return chat?.threadId
    ? { environmentId: chat.environmentId ?? fallback, threadId: chat.threadId }
    : null;
}

/** The chat running the response to an outage. Null before it has one. */
export function incidentCommanderThread(
  incident: Pick<FactoryIncident, "coordination">,
  fallbackEnvId: EnvironmentId,
): ScopedThreadRef | null {
  return incidentChatThread(incident.coordination.commander, fallbackEnvId);
}

export function incidentFixThread(
  fix: FactoryIncidentFix,
  fallbackEnvId: EnvironmentId,
): ScopedThreadRef | null {
  return incidentChatThread(fix, fallbackEnvId);
}

/** Every chat working an outage, so a ring from an absorbed fire or a fix lands on its one card. */
export function incidentThreadKeys(
  incident: FactoryIncident,
  fallbackEnvId: EnvironmentId,
  servers?: readonly FocusServer[],
): string[] {
  const { commander, supporting, fixes } = incident.coordination;
  const chats = [commander, ...supporting, ...fixes.flatMap((fix) => [fix, fix.audit])];
  const keys = chats.flatMap((chat) => {
    const ref = incidentChatThread(chat, fallbackEnvId);
    return ref ? [threadKey(ref)] : [];
  });
  const linked = taskLinkThreadKeys(
    servers,
    [incident.id, ...incidentTaskIds(incident)],
    fallbackEnvId,
  );
  return [...new Set([...keys, ...linked])];
}

/** Every chat on an emergency task, for Factory servers predating `/v1/incidents`. */
export function taskThreadKeys(
  {
    environmentId,
    task,
  }: { readonly environmentId: EnvironmentId; readonly task: EmergencyTaskRecord },
  servers?: readonly FocusServer[],
): string[] {
  const direct = [task.activeAgent, ...(task.turns ?? [])].flatMap((turn) =>
    turn?.threadId
      ? [threadKey({ environmentId: turn.environmentId ?? environmentId, threadId: turn.threadId })]
      : [],
  );
  const linked = taskLinkThreadKeys(servers, [task.id], environmentId);
  return [...new Set([...direct, ...linked])];
}

/** Assigns ringing chats to the alert card that owns them; remaining rings stay standalone. */
export function groupRings<T>(
  entries: readonly T[],
  rings: ReadonlyMap<string, string>,
  threadKeys: (entry: T) => readonly string[],
): { alerts: Array<{ entry: T; ringKeys: string[] }>; standalone: string[] } {
  const standalone = new Set(rings.keys());
  const alerts = entries.map((entry) => ({
    entry,
    ringKeys: standalone.size ? threadKeys(entry).filter((key) => standalone.delete(key)) : [],
  }));
  return { alerts, standalone: [...standalone] };
}

const incidentStatusRank: Record<FactoryIncident["status"], number> = {
  stalled: 2,
  degraded: 3,
  contained: 4,
  recovered: 5,
};

function compareIncidents({ incident: a }: FleetIncident, { incident: b }: FleetIncident) {
  const rank = ({ alarmState, status }: FactoryIncident) =>
    alarmState === "firing" ? 0 : alarmState === "armed" ? 1 : incidentStatusRank[status];
  const ringsAt = ({ alarmState, ringAt }: FactoryIncident) =>
    ((alarmState === "firing" || alarmState === "armed") && ringAt && Date.parse(ringAt)) ||
    Infinity;
  const movedAt = ({ recoveredAt, startedAt }: FactoryIncident) =>
    Date.parse(recoveredAt ?? startedAt) || 0;
  return rank(a) - rank(b) || ringsAt(a) - ringsAt(b) || movedAt(b) - movedAt(a);
}

/**
 * Every outage, sorted into where a person finds it: still on the HUD, dismissed from it
 * but not recovered, or recovered. The loudest leads each section. An absorbed fire has no
 * entry of its own: Factory lists it under the outage that owns it.
 */
export function incidentRoom(hud: readonly FleetIncident[], all: readonly FleetIncident[]) {
  const onHud = new Set(hud.map(({ incident }) => incident.id));
  const rest = all.filter(({ incident }) => !onHud.has(incident.id));
  const recovered = ({ incident }: FleetIncident) => incident.status === "recovered";
  return {
    pinned: [...hud].sort(compareIncidents),
    monitoring: rest.filter((entry) => !recovered(entry)).sort(compareIncidents),
    resolved: rest.filter(recovered).sort(compareIncidents),
  };
}

/** The outage a link names, by its own id or key, or by any fire or fix it owns. */
export function findIncidentByRef(
  entries: readonly FleetIncident[],
  ref: string | null | undefined,
): FleetIncident | undefined {
  if (!ref) return undefined;
  return (
    entries.find(({ incident }) => incident.id === ref || incident.incidentKey === ref) ??
    entries.find(({ incident }) => incidentTaskIds(incident).includes(ref))
  );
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

export function isReviewTurn(turn: Pick<FactoryTurn, "role">): boolean {
  return turn.role === "review";
}

export function workTurns(task: TaskRun): readonly FactoryTurn[] {
  return orderedTurns(task).filter((turn) => !isReviewTurn(turn));
}

export function reviewTurns(task: TaskRun): readonly FactoryTurn[] {
  return orderedTurns(task).filter(isReviewTurn);
}

/** The message a person jumped to, and the task's last turn at the time of the jump. */
export interface ViewedTurnBookmark {
  readonly messageId: string;
  readonly latestTurn?: number | undefined;
}

const turnRanIn = (turn: FactoryTurn, fallback: EnvironmentId, thread: ScopedThreadRef) =>
  turn.threadId === thread.threadId && (turn.environmentId ?? fallback) === thread.environmentId;

/**
 * The turn on screen in `current`: the bookmarked one a person opened, else the chat's last turn.
 * A turn claimed since the jump supersedes the bookmark.
 */
export function selectViewedTurn(
  turns: readonly FactoryTurn[],
  environmentId: EnvironmentId,
  current: ScopedThreadRef | null | undefined,
  viewed?: ViewedTurnBookmark | null,
): FactoryTurn | undefined {
  if (!current) return undefined;
  const bookmark =
    viewed && (viewed.latestTurn === undefined || viewed.latestTurn === turns.at(-1)?.turnSeq)
      ? viewed.messageId
      : undefined;
  const here = (turn: FactoryTurn) => turnRanIn(turn, environmentId, current);
  return (
    (bookmark
      ? turns.find((turn) => turn.threadBookmarkMsgId === bookmark && here(turn))
      : undefined) ?? turns.findLast(here)
  );
}

const NO_DIVIDERS: ReadonlyMap<string, string> = new Map();

/** The label of the turn each message in `thread` opens, keyed by message id. */
export function turnDividers(
  turns: readonly FactoryTurn[] | undefined,
  environmentId: EnvironmentId | undefined,
  thread: ScopedThreadRef | null | undefined,
): ReadonlyMap<string, string> {
  if (!turns?.length || !environmentId || !thread) return NO_DIVIDERS;
  const dividers = new Map<string, string>();
  for (const turn of turns)
    if (turn.threadBookmarkMsgId && turnRanIn(turn, environmentId, thread))
      dividers.set(turn.threadBookmarkMsgId, `Turn ${turn.turnSeq} · ${turn.role}`);
  return dividers;
}

export type TurnChatTransition = "initial" | "continued" | "new" | "revived" | "none";

export interface TurnChatInfo {
  /** 1-based stable work chat number in order of first appearance, or null when no chat exists yet. */
  readonly chatNumber: number | null;
  /** How this turn relates to earlier work chats (initial, continued, new chat, revived chat, or none). */
  readonly transition: TurnChatTransition;
  /** True when this turn opens a new visual chat group in a chronological work-turn list. */
  readonly startsGroup: boolean;
  /** Total distinct work chats across the task. */
  readonly totalWorkChats: number;
  /** Human group label, e.g. "Chat 1", "Chat 2 · New chat", "Chat 1 · Revived", or "No chat yet". */
  readonly groupLabel: string;
  /** Compact inline label, e.g. "Chat 1", "Chat 2 · New", "Chat 1 · Revived", or null when no chat exists. */
  readonly shortLabel: string | null;
}

/**
 * Classifies every non-review work turn by which chat it ran in, whether it started a new chat,
 * continued the current chat, or revived an earlier chat after another chat ran in between.
 */
export function workTurnChatInfo(
  task: TaskRun,
  environmentId: EnvironmentId,
): ReadonlyMap<string, TurnChatInfo> {
  const work = workTurns(task);
  const chatOf = (turn: FactoryTurn) =>
    turn.threadId
      ? scopedThreadKey({
          environmentId: turn.environmentId ?? environmentId,
          threadId: turn.threadId,
        })
      : null;

  const seenChats = new Map<string, number>();
  for (const turn of work) {
    const key = chatOf(turn);
    if (key !== null && !seenChats.has(key)) seenChats.set(key, seenChats.size + 1);
  }
  const totalWorkChats = seenChats.size;

  const result = new Map<string, TurnChatInfo>();
  const visited = new Set<string>();
  let prevKey: string | null | undefined = undefined;
  let lastChatKey: string | null = null;

  for (const turn of work) {
    const key = chatOf(turn);
    if (key === null) {
      result.set(turn.id, {
        chatNumber: null,
        transition: "none",
        startsGroup: prevKey !== null,
        totalWorkChats,
        groupLabel: "No chat yet",
        shortLabel: null,
      });
      prevKey = null;
      continue;
    }

    const chatNumber = seenChats.get(key)!;
    const isFirstAppearance = !visited.has(key);
    visited.add(key);

    let transition: TurnChatTransition;
    let groupLabel: string;
    let shortLabel: string;
    if (isFirstAppearance) {
      transition = chatNumber === 1 ? "initial" : "new";
      groupLabel = transition === "new" ? `Chat ${chatNumber} · New chat` : `Chat ${chatNumber}`;
      shortLabel = transition === "new" ? `Chat ${chatNumber} · New` : `Chat ${chatNumber}`;
    } else if (lastChatKey !== null && lastChatKey !== key) {
      transition = "revived";
      groupLabel = `Chat ${chatNumber} · Revived`;
      shortLabel = `Chat ${chatNumber} · Revived`;
    } else {
      transition = "continued";
      groupLabel = `Chat ${chatNumber}`;
      shortLabel = `Chat ${chatNumber}`;
    }

    result.set(turn.id, {
      chatNumber,
      transition,
      startsGroup: prevKey !== key,
      totalWorkChats,
      groupLabel,
      shortLabel,
    });
    prevKey = key;
    lastChatKey = key;
  }

  return result;
}

/** The active non-review turn, or the latest real work turn (preferring one with a chat). */
export function latestWorkTurn(task: TaskRun): FactoryTurn | null {
  const active = activeTurn(task);
  if (active && !isReviewTurn(active)) return active;
  const work = workTurns(task);
  return work.findLast((turn) => Boolean(turn.threadId)) ?? work.at(-1) ?? null;
}

export type WorkChatTask = TaskRun & {
  readonly threadId?: ScopedThreadRef["threadId"] | null;
  readonly environmentId?: EnvironmentId | null;
  readonly execution?: {
    readonly threadId?: ScopedThreadRef["threadId"] | null;
    readonly environmentId?: EnvironmentId | null;
  } | null;
};

function isReviewOnlyThread(
  turns: readonly FactoryTurn[],
  fallback: EnvironmentId,
  ref: ScopedThreadRef,
): boolean {
  const target = scopedThreadKey(ref);
  let sawReview = false;
  for (const turn of turns) {
    if (!turn.threadId) continue;
    const key = scopedThreadKey({
      environmentId: turn.environmentId ?? fallback,
      threadId: turn.threadId,
    });
    if (key !== target) continue;
    if (!isReviewTurn(turn)) return false;
    sawReview = true;
  }
  return sawReview;
}

function directWorkChat(task: WorkChatTask, fallback: EnvironmentId): ScopedThreadRef | null {
  const agent = task.activeAgent;
  if (agent?.threadId && agent.role !== "review") {
    return { environmentId: agent.environmentId ?? fallback, threadId: agent.threadId };
  }
  const turns = orderedTurns(task);
  const work = turns.findLast((turn) => Boolean(turn.threadId) && !isReviewTurn(turn));
  if (work?.threadId) {
    return { environmentId: work.environmentId ?? fallback, threadId: work.threadId };
  }
  const fallbackThreadId = task.execution?.threadId ?? task.threadId;
  if (fallbackThreadId) {
    const ref: ScopedThreadRef = {
      environmentId: task.execution?.environmentId ?? task.environmentId ?? fallback,
      threadId: fallbackThreadId,
    };
    if (!isReviewOnlyThread(turns, fallback, ref)) return ref;
  }
  return null;
}

/**
 * The latest real execution/work chat for a task across all states (skipping review threads).
 * Falls back to a review chat only when zero work chats exist, and returns null only when the
 * task has no chats yet.
 */
export function latestWorkChat(
  task: WorkChatTask,
  fallback: EnvironmentId,
): ScopedThreadRef | null {
  const direct = directWorkChat(task, fallback);
  if (direct) return direct;
  const agent = task.activeAgent;
  if (agent?.threadId) {
    return { environmentId: agent.environmentId ?? fallback, threadId: agent.threadId };
  }
  const anyTurn = orderedTurns(task).findLast((turn) => Boolean(turn.threadId));
  return anyTurn?.threadId
    ? { environmentId: anyTurn.environmentId ?? fallback, threadId: anyTurn.threadId }
    : null;
}

/** Whether a given chat belongs to this task (any turn, active agent, or direct thread link). */
export function taskOwnsThread(
  task: WorkChatTask,
  fallback: EnvironmentId,
  ref: ScopedThreadRef,
): boolean {
  const target = scopedThreadKey(ref);
  if (
    task.activeAgent?.threadId &&
    scopedThreadKey({
      environmentId: task.activeAgent.environmentId ?? fallback,
      threadId: task.activeAgent.threadId,
    }) === target
  ) {
    return true;
  }
  for (const turn of task.turns ?? []) {
    if (!turn.threadId) continue;
    if (
      scopedThreadKey({
        environmentId: turn.environmentId ?? fallback,
        threadId: turn.threadId,
      }) === target
    ) {
      return true;
    }
  }
  const fallbackThreadId = task.execution?.threadId ?? task.threadId;
  if (fallbackThreadId) {
    return (
      scopedThreadKey({
        environmentId: task.execution?.environmentId ?? task.environmentId ?? fallback,
        threadId: fallbackThreadId,
      }) === target
    );
  }
  return false;
}

export interface NonPrimaryWorkChatNotice {
  readonly kind: "review" | "older_work";
  readonly currentTurnSeq: number | null;
  readonly latestWorkChat: ScopedThreadRef;
  readonly latestTurnSeq: number | null;
  readonly latestTurnRole: FactoryTurnRole | null;
}

/**
 * When viewing a review thread or an older superseded work thread for a task that has a newer
 * primary work chat, describes where the latest real work chat lives so the user can jump in 1 click.
 */
export function nonPrimaryWorkChatNotice(
  task: WorkChatTask,
  fallback: EnvironmentId,
  current: ScopedThreadRef,
): NonPrimaryWorkChatNotice | null {
  const primary = directWorkChat(task, fallback);
  if (!primary) return null;
  const currentKey = scopedThreadKey(current);
  if (scopedThreadKey(primary) === currentKey) return null;
  const turns = orderedTurns(task);
  const matching = turns.filter(
    (turn) =>
      turn.threadId &&
      scopedThreadKey({
        environmentId: turn.environmentId ?? fallback,
        threadId: turn.threadId,
      }) === currentKey,
  );
  const activeHere =
    task.activeAgent?.threadId &&
    scopedThreadKey({
      environmentId: task.activeAgent.environmentId ?? fallback,
      threadId: task.activeAgent.threadId,
    }) === currentKey
      ? task.activeAgent
      : null;
  if (!matching.length && !activeHere) return null;
  const allReview =
    (matching.length > 0 ? matching.every(isReviewTurn) : true) &&
    (!activeHere || activeHere.role === "review");
  const latest = latestWorkTurn(task);
  return {
    kind: allReview ? "review" : "older_work",
    currentTurnSeq: activeHere?.turnSeq ?? matching.at(-1)?.turnSeq ?? null,
    latestWorkChat: primary,
    latestTurnSeq: latest?.turnSeq ?? null,
    latestTurnRole: latest?.role ?? null,
  };
}

/** Whether a new turn may start while the task waits. A plain release wait must finish first. */
export function canInterruptWait(
  task: Partial<Pick<FactoryTaskSnapshot, "state" | "isEmergency" | "waitOnTasks">>,
) {
  return (
    task.state === "waiting_release" &&
    (task.isEmergency === true || (task.waitOnTasks?.length ?? 0) > 0)
  );
}

/** Whether a person can start another turn on a task that no agent is working. */
export function canReopenTask(task: Parameters<typeof canInterruptWait>[0]) {
  return task.state === "done" || task.state === "parked" || canInterruptWait(task);
}

/** Whether a waiting task holds a plan that a person can park instead of approving. */
export function isParkablePlanTask(
  task: Partial<
    Pick<
      FactoryTaskSnapshot,
      | "state"
      | "pauseKind"
      | "starterTurn"
      | "turns"
      | "delivery"
      | "deliveryStage"
      | "deliveryIntentId"
      | "prUrl"
      | "prNumber"
      | "mergedSha"
    >
  > & {
    readonly factoryTask?: Partial<
      Pick<
        FactoryTaskSnapshot,
        "delivery" | "deliveryStage" | "deliveryIntentId" | "prUrl" | "prNumber" | "mergedSha"
      >
    >;
  },
): boolean {
  if (task.state !== "waiting_human") return false;
  const inner = task.factoryTask;
  if (
    task.delivery ||
    task.deliveryStage ||
    task.deliveryIntentId ||
    task.prUrl ||
    task.prNumber != null ||
    task.mergedSha ||
    inner?.delivery ||
    inner?.deliveryStage ||
    inner?.deliveryIntentId ||
    inner?.prUrl ||
    inner?.prNumber != null ||
    inner?.mergedSha
  ) {
    return false;
  }
  if (task.pauseKind && task.pauseKind !== "plan_approval" && task.pauseKind !== "untyped_legacy") {
    return false;
  }
  const turns = orderedTurns(task);
  if (turns.length > 0) return turns.at(-1)?.role === "plan";
  return task.starterTurn === "plan";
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

/** A turn by its step, such as `Building · turn 2` while it runs and `Build · turn 2` after. */
export function turnLabel(
  turn: Pick<FactoryTurn, "turnSeq" | "role"> & Partial<Pick<FactoryTurn, "state">>,
) {
  const step = turn.state === "active" ? activeTurnName[turn.role] : starterTurnName[turn.role];
  return `${step} · turn ${turn.turnSeq}`;
}

/** Where the work stands, such as `Building · turn 2`. Null before the first turn. */
export function taskTurnLabel(task: TaskRun): string | null {
  const active = task.activeAgent ?? activeTurn(task);
  if (active) return turnLabel({ ...active, state: "active" });
  const last = orderedTurns(task).at(-1);
  return last ? turnLabel(last) : null;
}

export type TaskProgressTone = "critical" | "attention" | "live" | "neutral";
export interface TaskProgress {
  /** One plain sentence: what is happening to this task right now. */
  readonly headline: string;
  /** What this turn was asked to do, or why the task stopped. */
  readonly detail: string | null;
  readonly tone: TaskProgressTone;
  /** When the current turn or delivery stage began. */
  readonly since: string | null;
}

const firstLine = (text: string | null | undefined) =>
  text
    ?.split("\n")
    .map((line) => line.replace(/^[\s#>*-]+/, "").trim())
    .find(Boolean) ?? null;

/** What a task is doing, for a reader who knows neither turns nor roles. */
export function taskProgress(
  task: TaskRun &
    Partial<Pick<FactoryTaskSnapshot, "pauseKind" | "sleepReason" | "doneOutcome" | "autonomy">>,
  openBlockers = 0,
): TaskProgress {
  const say = (
    headline: string,
    tone: TaskProgressTone = "neutral",
    detail: string | null = null,
    since: string | null = null,
  ): TaskProgress => ({ headline, tone, detail, since });
  const turn = activeTurn(task);
  switch (task.state) {
    case "running": {
      const role = task.activeAgent?.role ?? turn?.role;
      return say(
        role ? activeTurnSentence[role] : "An agent is working on it",
        "live",
        firstLine(turn?.brief),
        turn?.startedAt ?? null,
      );
    }
    case "waiting_human":
      return task.pauseKind === "mess_report"
        ? say("Stopped after something broke", "critical")
        : task.pauseKind === "plan_approval"
          ? say("Plan ready for your approval", "attention")
          : say("Stopped and waiting for your answer", "attention");
    case "waiting_release": {
      const others = task.waitOnTasks?.length ?? 0;
      if (others)
        return say(`Waiting for ${others === 1 ? "another task" : `${others} tasks`} to finish`);
      const phase = task.delivery?.phase;
      const since = task.delivery?.stageEnteredAt ?? null;
      if (isReleasePaused(task))
        return say(deliverySentence.release_paused, "attention", releasePauseReason(task), since);
      return say(phase ? deliverySentence[phase] : "Shipping the change", "live", null, since);
    }
    case "sleeping":
      return say("Sleeping until its wake time", "neutral", firstLine(task.sleepReason));
    case "done":
      return say(task.doneOutcome === "merged" ? "Merged and finished" : "Finished");
    case "parked":
      return say("Parked. Nothing runs until you unpark it");
    case "trashed":
      return say("In the Trash");
    default:
      if (openBlockers > 0)
        return say(
          `Waiting for ${openBlockers === 1 ? "another task" : `${openBlockers} tasks`} to finish`,
        );
      if (task.state !== "ready") return say("Not started yet");
      return say(
        task.autonomy === "auto"
          ? "Queued. An agent picks it up when a slot opens"
          : "Ready when you are",
      );
  }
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
    return { level: "hard_stop", label: `Stopped after ${total} turns` };
  return task.turnsWarning ? { level: "warning", label: `${total} turns so far` } : null;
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
export function alarmLabel(task: AlarmRun, now: number) {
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

/** A chat draft about the whole digest. It ends where the person types their question. */
export function formatDigestManagerPrompt(
  digest: Pick<FactoryDigest, "windowHours" | "plainText">,
): string {
  return `Let's discuss this Factory digest (last ${digest.windowHours}h):\n\n${digest.plainText.trim()}\n\nQuestion: `;
}

const digestMessName: Record<FactoryDigestMess["kind"], string> = {
  mess_report: "Mess report",
  release_rollback: "Release rollback",
  evict_main: "Reverted from main",
  emergency: "Emergency",
};

/** A chat draft about one digest entry, with the facts an agent needs to look it up. */
export function formatDigestItemManagerPrompt(
  item: FactoryDigestMess | FactoryDigestShipped | FactoryDigestOp,
): string {
  const row = (label: string, value: string | null) => (value ? [`${label}: ${value}`] : []);
  const pr =
    "prUrl" in item
      ? [item.prNumber === null ? null : `#${item.prNumber}`, item.prUrl].filter(Boolean).join(" ")
      : null;
  const type =
    "kind" in item ? digestMessName[item.kind] : "mergedSha" in item ? "Shipped" : "Completed";
  return [
    "Let's discuss this item from the Factory digest:",
    "",
    `${type}: ${item.title}`,
    ...row("Task", item.taskId),
    ...row("Repo", item.repo),
    ...row("PR", pr),
    ...("kind" in item
      ? [
          ...row("What broke", item.whatBroke ?? item.messSummary),
          ...row("Blast radius", item.blastRadius),
        ]
      : row("Outcome", sentence(item.doneOutcome))),
    ...("doneReason" in item ? row("Reason", item.doneReason) : []),
    "\nQuestion: ",
  ].join("\n");
}
