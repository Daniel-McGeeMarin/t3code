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

export function emergencySummary(emergencies: ReturnType<typeof fleetEmergencies>) {
  const next = loudestAlarm(emergencies, ({ task }) => task)?.task;
  if (next?.alarmState === "firing") return { calm: false, alarm: next, phase: null };
  const first = emergencies[0]?.task;
  const calm = !!first && emergencies.every(({ task }) => emergencyPhaseLabel(task) !== null);
  const samePhase =
    calm && emergencies.every(({ task }) => task.emergencyPhase === first.emergencyPhase);
  return { calm, alarm: next, phase: samePhase ? emergencyPhaseLabel(first) : null };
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

const incidentTaskIds = ({ coordination }: FactoryIncident) =>
  [...coordination.supporting, ...coordination.fixes].map(({ taskId }) => taskId);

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

/** The repair Factory is pushing for an outage now. */
export function incidentActiveFix({ coordination }: FactoryIncident): FactoryIncidentFix | null {
  if (!coordination.activeFixTaskId) return null;
  return coordination.fixes.find((fix) => fix.taskId === coordination.activeFixTaskId) ?? null;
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
  const sameStatus = calm && entries.every(({ incident }) => incident.status === first.status);
  return { calm, alarm, statusLabel: sameStatus ? incidentStatusLabel(first.status) : null };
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
  incident: FactoryIncident,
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
  { coordination: { commander, supporting, fixes } }: FactoryIncident,
  fallbackEnvId: EnvironmentId,
): string[] {
  const chats = [commander, ...supporting, ...fixes.flatMap((fix) => [fix, fix.audit])];
  const keys = chats.flatMap((chat) => {
    const ref = incidentChatThread(chat, fallbackEnvId);
    return ref ? [threadKey(ref)] : [];
  });
  return [...new Set(keys)];
}

/** Every chat on an emergency task, for Factory servers predating `/v1/incidents`. */
export function taskThreadKeys({
  environmentId,
  task,
}: ReturnType<typeof fleetEmergencies>[number]): string[] {
  return [task.activeAgent, ...(task.turns ?? [])].flatMap((turn) =>
    turn?.threadId
      ? [threadKey({ environmentId: turn.environmentId ?? environmentId, threadId: turn.threadId })]
      : [],
  );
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
