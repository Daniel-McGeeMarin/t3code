import {
  DEFAULT_FACTORY_ROSTER_SETTINGS,
  hasChangeSummary,
  incidentPhase,
  incidentVerdict,
  MAX_FACTORY_ROSTER_SIZE,
  MIN_FACTORY_ROSTER_SIZE,
} from "@t3tools/contracts";
import type {
  EnvironmentId,
  FactoryRosterSettings,
  FactoryGraphNode,
  FactoryOpsStrip,
  FocusIncident,
  FocusItem,
  FocusOverview,
  FocusSlot,
  FocusSource,
  FocusStage,
  IncidentPhase,
  ScopedThreadRef,
  TaskDomain,
  ThreadId,
} from "@t3tools/contracts";
import { mFallback, msg, part, plural, type M } from "gt-i18n";
import { scopedProjectKey, scopedThreadKey } from "../environment/scoped.ts";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

/** Stale keys of shipped work stay in settings, so each list keeps only its newest entries. */
const ROSTER_KEY_LIMIT = 200;
const QUICK_TURN_MS = 120_000;
export const focusLanes = ["blocked", "now", "waiting", "working"] as const;
export type FocusLane = (typeof focusLanes)[number];
export type FocusBadgeKind = "review" | "plan" | "start" | "approval" | "needs_you" | "your_turn";
export type LineupAttentionState = "needs_you" | "your_turn" | "agent_busy" | "unstarted";
export type FocusMode = "focus" | "all";
export interface FocusServer {
  readonly environmentId: EnvironmentId;
  readonly board: FactoryOpsStrip | null;
  readonly status: "loading" | "live" | "stale" | "offline" | "unauthorized";
}
export function preferredWeightedEnvironment(
  available: readonly EnvironmentId[],
  weights: Readonly<Record<string, number>>,
  primary: EnvironmentId | null,
  fallback?: EnvironmentId | null,
) {
  let best: EnvironmentId | null = null;
  let highest = 0;
  for (const id of available) {
    const weight = weights[id] ?? 50;
    if (weight <= 0) continue;
    if (
      weight > highest ||
      (weight === highest && (id === primary || (id === fallback && best !== primary)))
    ) {
      best = id;
      highest = weight;
    }
  }
  return best;
}

export function preferredGraphEnvironment(
  servers: readonly FocusServer[],
  primary: EnvironmentId | null,
  settings: {
    readonly loadBalancingEnabled: boolean;
    readonly loadBalancingWeights: Readonly<Record<string, number>>;
  },
) {
  const live = servers
    .filter((server) => server.status === "live")
    .map((server) => server.environmentId);
  const preferred = settings.loadBalancingEnabled
    ? preferredWeightedEnvironment(live, settings.loadBalancingWeights, primary)
    : null;
  return (
    preferred ??
    servers.find((s) => s.environmentId === primary)?.environmentId ??
    live[0] ??
    servers[0]?.environmentId ??
    null
  );
}

/** An explicit machine filter should fall back to All on an older server.
 * With no filter, any capable server enables the merged view. */
export function supportsFocus(
  servers: readonly FocusServer[],
  environmentId: EnvironmentId | null = null,
) {
  return environmentId === null
    ? servers.length > 0
    : servers.some((s) => s.environmentId === environmentId);
}

const priorities = ["p0", "p1", "p2", "p3"] as const;
type FocusPriority = (typeof priorities)[number];
export function focusPriority(value?: string) {
  const normalized = value?.toLowerCase();
  return priorities.find((priority) => priority === normalized);
}

export type TaskPriorityTag = FocusPriority | "errand";

/** An errand label takes the place of routine priorities, but never hides urgency. */
export function taskPriorityTag(
  priority: FocusPriority | undefined,
  errand: boolean | undefined,
): TaskPriorityTag | undefined {
  return priority === "p0" || priority === "p1" ? priority : errand ? "errand" : priority;
}

export interface FocusThreadRow {
  readonly kind: "thread";
  readonly taskCompleted?: boolean;
  readonly lineupState?: LineupAttentionState;
  readonly badgeKind?: FocusBadgeKind;
  readonly priority?: FocusPriority;
  readonly errand?: boolean;
  readonly rank: number;
  readonly rosterKey: string;
  readonly inRoster: boolean;
  readonly thread: EnvironmentThreadShell;
  readonly deadlineAt: string | null;
  readonly receded: boolean;
  readonly overview?: FocusOverview;
  readonly wall?: FocusItem["kind"];
  readonly slot?: number;
  readonly queueTopAt?: string;
  readonly queuePinned?: boolean;
  readonly externalWait?: boolean;
  readonly waitingOn?: string;
  readonly stage?: FocusStage["stage"];
}

export interface FocusTaskRow {
  readonly kind: "task";
  readonly badgeKind: "start";
  readonly taskKind?: FactoryGraphNode["kind"];
  readonly domain?: TaskDomain;
  readonly environmentId: EnvironmentId;
  readonly nodeId: string;
  readonly rosterKey: string;
  readonly inRoster: boolean;
  readonly title: string;
  readonly landmark?: string;
  readonly priority?: FocusPriority;
  readonly unlocksCount: number;
  readonly coreLever?: boolean;
  readonly crammedAt?: string;
  readonly queueTopAt?: string;
  readonly queuePinned?: boolean;
  readonly mode: "probe" | "ship";
  readonly starterReady: boolean;
  readonly project: string | null;
  readonly deadlineAt: string | null;
  readonly updatedAt: string;
  readonly revision: number | string | null;
  readonly receded: boolean;
  readonly slot?: number;
}

export type FocusRow = FocusThreadRow | FocusTaskRow;

function hasBackgroundWork(thread: EnvironmentThreadShell) {
  return (
    !!thread.blockedOnThreadWait ||
    (thread.runningSubagentCount ?? 0) > 0 ||
    thread.pendingBackgroundTasks.length > 0
  );
}

export function lineupAttentionState(row: FocusRow): LineupAttentionState {
  if (row.kind === "task") return "unstarted";
  const { thread, stage } = row;
  const status = resolveThreadListStatus(thread);
  if (row.wall || status === "approval" || status === "input" || status === "request")
    return "needs_you";
  if (
    stage === "working" ||
    stage === "shipping" ||
    stage === "waiting" ||
    row.externalWait ||
    row.waitingOn ||
    threadRuntimeIsActive(thread.runtime) ||
    thread.remoteWorking ||
    hasBackgroundWork(thread)
  )
    return "agent_busy";
  return "your_turn";
}

export function isFocusTaskRow(row: FocusRow): row is FocusTaskRow {
  return row.kind === "task";
}

export function isFocusThreadRow(row: FocusRow): row is FocusThreadRow {
  return row.kind === "thread";
}

export function focusRowKey(row: FocusRow) {
  return row.kind === "task"
    ? `task:${row.nodeId}`
    : scopedThreadKey({ environmentId: row.thread.environmentId, threadId: row.thread.id });
}

/** A task and the chat it starts share one key, so a locked task keeps its slot once started. */
export function taskRosterKey(nodeId: string) {
  return `node:${nodeId}`;
}

type BoardTaskLink = NonNullable<FactoryOpsStrip["taskLinks"]>[number];

export function taskLinkEnvironmentId(board: FactoryOpsStrip, link: BoardTaskLink): EnvironmentId {
  return link.environmentId ?? board.environmentId;
}

export function findTaskLink(
  servers: readonly FocusServer[],
  thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  options?: { readonly requireFreshCheckIn?: boolean },
): { readonly server: FocusServer; readonly link: BoardTaskLink } | null {
  let fallback: { readonly server: FocusServer; readonly link: BoardTaskLink } | null = null;
  for (const server of orderServersForSharedTasks(servers, thread.environmentId)) {
    const { board } = server;
    if (!board || board.environmentId !== server.environmentId) continue;
    if (
      options?.requireFreshCheckIn &&
      (server.status !== "live" || board.sources.checkin.status !== "fresh")
    )
      continue;
    const link = board.taskLinks?.find(
      (t) =>
        t.threadId === thread.threadId && taskLinkEnvironmentId(board, t) === thread.environmentId,
    );
    if (!link) continue;
    if (server.environmentId === thread.environmentId) return { server, link };
    fallback ??= { server, link };
  }
  return fallback;
}

export function threadRosterKey(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId">,
  servers: readonly FocusServer[],
) {
  const match = findTaskLink(servers, { environmentId: thread.environmentId, threadId: thread.id });
  return match ? taskRosterKey(match.link.nodeId) : `thread:${thread.environmentId}:${thread.id}`;
}

export function focusRosterKey(row: FocusRow) {
  return row.rosterKey;
}

const without = (keys: readonly string[], key: string) => keys.filter((k) => k !== key);
const withKey = (keys: readonly string[], key: string) =>
  [...without(keys, key), key].slice(-ROSTER_KEY_LIMIT);

export function pinToQueueTop(settings: FactoryRosterSettings, key: string): FactoryRosterSettings {
  return {
    ...settings,
    queuePinned: [key, ...without(settings.queuePinned ?? [], key)].slice(0, ROSTER_KEY_LIMIT),
  };
}

export function unpinFromQueue(
  settings: FactoryRosterSettings,
  key: string,
): FactoryRosterSettings {
  return { ...settings, queuePinned: without(settings.queuePinned ?? [], key) };
}

/** The visible pins can include Check-In promotions. Preserve pins outside the current scope. */
export function reorderQueuePinned(
  settings: FactoryRosterSettings,
  orderedKeys: readonly string[],
): FactoryRosterSettings {
  const pins = new Set(orderedKeys);
  for (const key of settings.queuePinned ?? []) pins.add(key);
  return { ...settings, queuePinned: [...pins].slice(0, ROSTER_KEY_LIMIT) };
}

/** A manual removal leaves its slot open. Only shipped or settled work is replaced automatically. */
export function removeFromRoster(
  roster: FactoryRosterSettings,
  key: string,
): FactoryRosterSettings {
  return {
    ...roster,
    locked: without(roster.locked, key),
    benched: withKey(roster.benched, key),
    emptySlots: Math.min(roster.size, roster.emptySlots + 1),
  };
}

export function addToRoster(roster: FactoryRosterSettings, key: string): FactoryRosterSettings {
  return {
    ...roster,
    locked: roster.locked.includes(key) ? roster.locked : withKey(roster.locked, key),
    benched: without(roster.benched, key),
    queuePinned: without(roster.queuePinned ?? [], key),
    emptySlots: Math.max(0, roster.emptySlots - 1),
  };
}

/** Shrinking trims an open slot first. With none open, the trailing members move to the bench and keep running. */
export function resizeRoster(
  roster: FactoryRosterSettings,
  delta: 1 | -1,
  activeRosterKeys: readonly string[] = [],
): FactoryRosterSettings {
  if (delta === 1) return { ...roster, size: Math.min(MAX_FACTORY_ROSTER_SIZE, roster.size + 1) };
  const size = Math.max(MIN_FACTORY_ROSTER_SIZE, roster.size - 1);
  if (size === roster.size) return roster;
  if (roster.emptySlots > 0) return { ...roster, size, emptySlots: roster.emptySlots - 1 };
  const trailing = activeRosterKeys.slice(size);
  return {
    ...roster,
    size,
    locked: roster.locked.filter((key) => !trailing.includes(key)),
    benched: trailing.reduce(withKey, roster.benched),
  };
}

export function fillEmptyRosterSlots(roster: FactoryRosterSettings): FactoryRosterSettings {
  return { ...roster, emptySlots: 0 };
}

/** Only lineup members may chime, notify or raise a badge. */
export function isThreadMutedByRoster(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId" | "isFactory">,
  servers: readonly FocusServer[],
  rosterKeys: ReadonlySet<string>,
) {
  return isFactoryThread(thread, servers) && !rosterKeys.has(threadRosterKey(thread, servers));
}

export function focusWaitingReason(row: FocusRow, lane: FocusLane) {
  return row.kind === "thread" && lane !== "blocked" && !row.wall && !row.taskCompleted
    ? row.waitingOn
    : undefined;
}

export function focusBadgeLabel(badgeKind: FocusBadgeKind, resolve: M = mFallback) {
  switch (badgeKind) {
    case "review":
      return resolve(msg("Review"));
    case "plan":
      return resolve(msg("Plan"));
    case "start":
      return resolve(msg("Start"));
    case "approval":
      return resolve(msg("Approval"));
    case "needs_you":
      return resolve(msg("Needs you"));
    case "your_turn":
      return resolve(msg("Your turn"));
  }
}

/** A completed turn can still be waiting for a decision. Show the live
 * obligation before the last-turn badge on both clients. */
export function focusRowLabel(row: FocusRow, resolve: M = mFallback) {
  if (row.kind === "task") return null;
  if (row.wall === "decision") return resolve(msg("Decision"));
  if (row.wall === "needs_human") return resolve(msg("Input"));
  if (row.waitingOn) return resolve(msg`Waiting · ${{ reason: row.waitingOn }}`);
  if (row.externalWait || (row.inRoster && row.thread.blockedOnThreadWait))
    return resolve(msg("Waiting"));
  if (row.lineupState === "agent_busy") return resolve(msg("Working"));
  if (row.stage === "working" || row.stage === "shipping") return resolve(msg("Working"));
  if (row.badgeKind) return null;
  if (row.slot) return resolve(msg`Slot ${{ slot: row.slot }}`);
  return null;
}
export interface FocusShelf {
  readonly rows: readonly FocusRow[];
  readonly status: FocusServer["status"] | "partial";
  readonly asOf: string | null;
}

export type FocusExpansion = Readonly<Record<FocusLane, boolean>> & {
  readonly extraBlocked?: boolean;
};
export const defaultFocusExpansion: FocusExpansion = {
  blocked: true,
  now: true,
  waiting: false,
  working: false,
};
export function visibleFocusRows(view: FocusView, lane: FocusLane, expanded: FocusExpansion) {
  const shelf = view.shelves[lane];
  if (
    !expanded[lane] ||
    shelf.status === "loading" ||
    shelf.status === "offline" ||
    shelf.status === "unauthorized"
  )
    return [];
  return lane === "blocked" && expanded.extraBlocked
    ? [...shelf.rows, ...view.extraBlocked]
    : shelf.rows;
}
export interface CustomerWatchItem {
  readonly incident: FocusIncident;
  readonly verdict: NonNullable<FocusIncident["verdict"]>;
  readonly phase: IncidentPhase;
  /** A fresh request on this incident that waits for a person's judgment. */
  readonly decision: FocusItem | null;
  /** The ledger's undo request for a containment that is still in place. */
  readonly undo: FocusItem | null;
  /** Only these live machines can start a chat against the displayed evidence. */
  readonly replicas: readonly EnvironmentId[];
  readonly environmentId: EnvironmentId;
  readonly thread: ScopedThreadRef | null;
  readonly tone: "amber" | "green" | "red";
  readonly stale: boolean;
}

export const watchPhases = ["active_fire", "on_guard", "mitigated", "closed"] as const;

export function customerWatchSummary(watch: readonly CustomerWatchItem[]) {
  let needsDecision = 0;
  let activeFire = 0;
  let onGuard = 0;
  let mitigated = 0;
  for (const item of watch) {
    if (item.tone === "red") needsDecision++;
    else if (item.phase === "active_fire") activeFire++;
    else if (item.phase === "on_guard") onGuard++;
    else if (item.phase === "mitigated") mitigated++;
  }
  return {
    needsDecision,
    activeFire,
    onGuard,
    mitigated,
    total: watch.length,
    hasEmergency: needsDecision > 0,
  };
}

/** Every phase in response order, so a caller can render the groups it wants. */
export function groupWatchByPhase(watch: readonly CustomerWatchItem[]) {
  const groups: Record<IncidentPhase, CustomerWatchItem[]> = {
    active_fire: [],
    on_guard: [],
    mitigated: [],
    closed: [],
  };
  for (const item of watch) groups[item.phase].push(item);
  return groups;
}

export function watchPhaseLabel(phase: IncidentPhase, resolve: M = mFallback) {
  switch (phase) {
    case "active_fire":
      return resolve(msg({ context: "incident phase" })`Active Fire`);
    case "on_guard":
      return resolve(msg({ context: "incident phase" })`On Guard`);
    case "mitigated":
      return resolve(msg({ context: "incident phase" })`Mitigated · Root Cause`);
    case "closed":
      return resolve(msg({ context: "incident phase" })`Closed`);
  }
}

/** The one status a card leads with. A pending decision outranks the phase. */
export function watchStatusLabel(
  item: Pick<CustomerWatchItem, "phase" | "verdict">,
  resolve: M = mFallback,
) {
  if (item.verdict === "needs_human")
    return resolve(msg({ context: "incident status badge" })`Needs decision`);
  if (item.verdict === "false_alarm")
    return resolve(msg({ context: "incident status badge" })`False alarm`);
  switch (item.phase) {
    case "active_fire":
      return resolve(msg({ context: "incident status badge" })`Auto-handling`);
    case "on_guard":
      return resolve(msg({ context: "incident status badge" })`On guard`);
    case "mitigated":
      return resolve(msg({ context: "incident status badge" })`Mitigated`);
    case "closed":
      return resolve(msg({ context: "incident status badge" })`Closed`);
  }
}

export function watchFixStatusLabel(status: string, resolve: M = mFallback) {
  switch (status.toLowerCase()) {
    case "open":
      return resolve(msg({ context: "pull request state" })`Open`);
    case "queued":
      return resolve(msg({ context: "pull request state" })`In merge queue`);
    case "merged":
      return resolve(msg({ context: "pull request state" })`Merged`);
    case "verified":
      return resolve(msg({ context: "pull request state" })`Verified`);
    default:
      return status;
  }
}

const pacific = "America/Los_Angeles";
const clockTime = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: pacific,
});
const clockDay = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: pacific,
});

/** Seconds matter for a finished outage. A running one is read to the minute. */
export function watchDuration(milliseconds: number, precise: boolean, resolve: M = mFallback) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const days = String(Math.floor(total / 86_400));
  const hours = String(Math.floor((total % 86_400) / 3600));
  const minutes = String(Math.floor((total % 3600) / 60));
  const seconds = String(total % 60);
  if (total >= 86_400)
    return resolve(
      msg({ context: "compact duration, days and hours" })`${{ days }}d ${{ hours }}h`,
    );
  if (total >= 3600)
    return resolve(
      msg({ context: "compact duration, hours and minutes" })`${{ hours }}h ${{ minutes }}m`,
    );
  if (!precise)
    return total >= 60
      ? resolve(msg({ context: "compact elapsed minutes" })`${{ count: minutes }}m`)
      : resolve(msg({ context: "compact duration, under one minute" })`<1m`);
  return total >= 60
    ? resolve(
        msg({ context: "compact duration, minutes and seconds" })`${{ minutes }}m ${{ seconds }}s`,
      )
    : resolve(msg({ context: "compact duration, seconds" })`${{ seconds }}s`);
}

export interface WatchBottomLine {
  /** Who was affected, by name. */
  readonly who: string;
  readonly jobs: string | null;
  /** When the outage ran, in Pacific time. */
  readonly window: string;
  readonly duration: string | null;
  readonly ongoing: boolean;
}

/** The two lines a reader wants first: who was affected, and for how long. */
export function watchBottomLine(
  item: Pick<CustomerWatchItem, "incident" | "phase">,
  now: string,
  resolve: M = mFallback,
): WatchBottomLine {
  const { incident, phase } = item;
  const line = incident.bottomLine;
  const names = line?.customers.length
    ? line.customers
    : incident.customerName
      ? [incident.customerName]
      : [];
  const more = String(names.length - 3);
  const listed = names.slice(0, 3).join(", ");
  const who = !names.length
    ? resolve(msg`Customer not identified`)
    : names.length > 3
      ? resolve(msg`${{ listed }} and ${{ more }} more`)
      : listed;
  const count = line?.affectedJobs ?? null;
  const jobs =
    count === null
      ? null
      : resolve(
          msg`${plural(
            { count },
            { one: part`${{ count }} job`, other: part`${{ count }} jobs` },
          )}`,
        );
  const start = Date.parse(line?.startedAt ?? incident.startedAt);
  const end = Date.parse((line ? line.endedAt : incident.closedAt) ?? "");
  const today = clockDay.format(Date.parse(now));
  const stamp = (at: number, day: string | null) =>
    day === null ? clockTime.format(at) : day + " " + clockTime.format(at);
  if (!Number.isFinite(start))
    return { who, jobs, window: resolve(msg`Start not recorded`), duration: null, ongoing: false };
  const startDay = clockDay.format(start);
  const from = stamp(start, startDay === today ? null : startDay);
  if (Number.isFinite(end)) {
    const endDay = clockDay.format(end);
    const to = stamp(end, endDay === startDay ? null : endDay);
    return {
      who,
      jobs,
      window: resolve(msg({ context: "time range, Pacific time" })`${{ from }}–${{ to }} PT`),
      duration: watchDuration(end - start, true, resolve),
      ongoing: false,
    };
  }
  if (phase === "active_fire")
    return {
      who,
      jobs,
      window: resolve(msg({ context: "ongoing outage, Pacific time" })`Since ${{ from }} PT`),
      duration: watchDuration(Date.parse(now) - start, false, resolve),
      ongoing: true,
    };
  return {
    who,
    jobs,
    window: resolve(msg({ context: "outage start, Pacific time" })`Began ${{ from }} PT`),
    duration: null,
    ongoing: false,
  };
}

export interface WatchHealth {
  /** Detectors that cannot see right now. Incident data is still current. */
  readonly degraded: readonly string[];
  readonly total: number;
}

/** Detector coverage across every machine that reports a current pager, or null when none does. */
export function selectWatchCoverage(servers: readonly FocusServer[]): WatchHealth | null {
  const degraded = new Set<string>();
  let total = 0;
  let reported = false;
  for (const server of servers) {
    const pager = server.board?.sources.pager;
    if (server.status !== "live" || pager?.status !== "fresh" || !pager.detectors) continue;
    reported = true;
    total = Math.max(total, pager.detectors.total);
    for (const name of pager.detectors.degraded) degraded.add(name);
  }
  return reported ? { degraded: [...degraded].sort(), total } : null;
}

/** Blind detectors across every machine that reports a current pager. */
export function selectWatchHealth(servers: readonly FocusServer[]): WatchHealth | null {
  const coverage = selectWatchCoverage(servers);
  return coverage?.degraded.length ? coverage : null;
}

/** A running outage clock: 4:07, then 1:04:07, then days and hours. */
export function watchClock(milliseconds: number, resolve: M = mFallback) {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  if (total >= 86_400) return watchDuration(milliseconds, false, resolve);
  const pad = (value: number) => String(value).padStart(2, "0");
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = pad(total % 60);
  return total >= 3600
    ? `${Math.floor(total / 3600)}:${pad(minutes)}:${seconds}`
    : `${minutes}:${seconds}`;
}

/** When an incident's outage began: the pager's bottom line, then the day it opened. */
export function watchStartedAt(incident: Pick<FocusIncident, "bottomLine" | "startedAt">) {
  return incident.bottomLine?.startedAt ?? incident.startedAt;
}

export function watchHealthLabel(health: WatchHealth, resolve: M = mFallback) {
  const count = health.degraded.length;
  return resolve(
    msg`${plural(
      { count },
      {
        one: part`${{ count }} detector degraded`,
        other: part`${{ count }} detectors degraded`,
      },
    )}`,
  );
}

export interface FocusRoster {
  readonly size: number;
  readonly filled: number;
  /** Slots a manual removal left open. They stay open until the user fills them. */
  readonly emptySlots: number;
  /** Member keys in slot order. */
  readonly keys: ReadonlySet<string>;
  readonly benchedKeys: ReadonlySet<string>;
  /** Live Factory work outside the lineup, benched or queued. */
  readonly offKeys: ReadonlySet<string>;
}
export function rosterHasOpenSlot(roster: FocusRoster) {
  return roster.filled < roster.size;
}
export interface FocusView {
  readonly roster: FocusRoster;
  readonly watch: readonly CustomerWatchItem[];
  readonly watchHealth: WatchHealth | null;
  readonly extraBlocked: readonly FocusRow[];
  readonly shelves: Record<FocusLane, FocusShelf>;
  readonly settled: readonly EnvironmentThreadShell[];
  readonly empty: boolean;
  readonly signIn: readonly EnvironmentId[];
  readonly retry: readonly EnvironmentId[];
}
function itemIsFresh(server: FocusServer, item: FocusItem | FocusSlot) {
  const board = server.board;
  return (
    server.status === "live" &&
    board?.environmentId === item.environmentId &&
    board.sources[item.source].status === "fresh" &&
    !("staleEvidence" in item && item.staleEvidence) &&
    (!("incidentId" in item) || !item.incidentId || board.sources.pager.status === "fresh")
  );
}
export function pendingDecisions(
  servers: readonly FocusServer[],
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  const server = servers.find((s) => s.environmentId === environmentId);
  return (
    server?.board
      ? [
          ...server.board.needsYou,
          ...(server.board.reviewActions ?? []),
          ...(server.board.planActions ?? []),
        ]
      : []
  )
    .filter((item) => item.threadId === threadId && item.environmentId === environmentId)
    .map((item) => ({ item, fresh: !!server && itemIsFresh(server, item) }));
}

/** Use the server's owned primary link, never infer ownership from a matching thread ID. */
export function settlementTask(
  servers: readonly FocusServer[],
  environmentId: EnvironmentId,
  threadId: ThreadId,
) {
  const match = findTaskLink(servers, { environmentId, threadId }, { requireFreshCheckIn: true });
  const link = match?.link;
  if (!match || !link?.settlement) return null;
  const errand = link.errand === true;
  const subject = {
    environmentId: match.server.environmentId,
    nodeId: link.nodeId,
    expectedRevision: link.settlement.revision,
  };
  const doneInput = { ...subject, action: "done" as const, settlement: { threadId, errand } };
  return {
    landmark: link.settlement.landmark,
    errand,
    input: doneInput,
    doneInput,
    parkInput: { ...subject, action: "park" as const },
  };
}

export function threadActions(
  servers: readonly FocusServer[],
  thread: ScopedThreadRef,
  selected: string | null,
) {
  const { environmentId, threadId } = thread;
  const server = servers.find((s) => s.environmentId === environmentId);
  const board = server?.board;
  const task = findTaskLink(servers, thread)?.link;
  const linked = (i: FocusIncident) => i.threadId === threadId && i.environmentId === environmentId;
  const watch =
    server?.status === "live" && board?.sources.pager.status === "fresh"
      ? (board.incidents.find(linked) ?? board.customerWatchHistory?.find(linked))
      : undefined;
  // Legacy plan/review composer bars are retired; keep only real human prompts and incidents.
  const requests = pendingDecisions(servers, environmentId, threadId).filter(
    ({ item }) => item.kind !== "send_to_work" && item.kind !== "review_budget",
  );
  const clearOnly = (item: FocusItem) =>
    item.kind === "needs_human" && item.options.every((option) => option.id === "clear");
  const pages = requests
    .filter(({ item }) => item.options.length > 0)
    .sort((a, b) => Number(clearOnly(a.item)) - Number(clearOnly(b.item)));
  const index = Math.max(
    0,
    pages.findIndex(({ item }) => item.id === selected),
  );
  const current = pages[index];
  const incidentId = current?.item.incidentId;
  const incident = incidentId
    ? requests.find(({ item }) => item.kind === "incident" && item.incidentId === incidentId)?.item
    : undefined;
  return { task, pages, index, current, incident, watch };
}

export function decisionNote(item: FocusItem, optionId: string, draftText: string) {
  const acceptsNote =
    (item.kind === "send_to_work" && optionId === "work") ||
    (item.kind === "review_budget" &&
      (optionId === "finish" || optionId === "work" || optionId === "continue"));
  return acceptsNote ? draftText.trim() || undefined : undefined;
}

export function decisionSummary(item: FocusItem, resolve: M = mFallback, hasDraft = false) {
  if (item.kind === "send_to_work") {
    const label = hasDraft ? resolve(msg("Send & start work")) : resolve(msg("Send to work"));
    const options = item.options.map((option) => ({ ...option, label }));
    return {
      title: resolve(msg("Plan")),
      description: "",
      options,
      actions: options.map((option) => ({ option, label })),
    };
  }
  if (item.kind === "review_budget") {
    const labelFor = (id: string) => {
      switch (id) {
        case "finish":
          return hasDraft ? resolve(msg("Send & ship")) : resolve(msg("Ship & settle"));
        case "work":
          return hasDraft ? resolve(msg("Send & work")) : resolve(msg("Send to work"));
        case "continue":
          return hasDraft ? resolve(msg("Send & replan")) : resolve(msg("Replan"));
        case "park":
          return resolve(msg("Park"));
        default:
          return null;
      }
    };
    const options = item.options.flatMap((option) => {
      const label = labelFor(option.id);
      return label ? [{ ...option, label }] : [];
    });
    return {
      title: resolve(msg("Ready for review")),
      options,
      description: resolve(
        msg(
          "Resume work or replan with two fresh reviews. Ship after verification or park for 24 hours.",
        ),
      ),
      actions: options.map((option) => ({ option, label: option.label })),
    };
  }
  const primary = item.options.find((o) => o.recommended);
  return {
    title: item.title,
    options: item.options,
    description: item.recommendation,
    actions: primary ? [{ option: primary, label: primary.label }] : [],
  };
}

const severity = { red: 0, amber: 1, green: 2 };
const undoPrefix = "mitigation:";
export function isActiveWatchItem(item: CustomerWatchItem) {
  return item.phase !== "closed";
}

/** The listed incident for a generation, following a merged duplicate to its lead. */
export function findWatchItem(watch: readonly CustomerWatchItem[], generation: string) {
  return watch.find(
    (item) =>
      item.incident.generation === generation ||
      item.incident.mergedIncidents?.some((merged) => merged.generation === generation),
  );
}

export function selectCustomerWatch(servers: readonly FocusServer[]) {
  return selectCustomerWatchHistory(servers).filter(isActiveWatchItem);
}

export function selectCustomerWatchHistory(servers: readonly FocusServer[]) {
  const live = new Map<string, Omit<CustomerWatchItem, "replicas">>();
  const revisions = new Map<string, Map<EnvironmentId, number | null>>();
  const chats = new Map<string, ScopedThreadRef>();
  for (const server of servers) {
    const { board, environmentId } = server;
    if (
      !board ||
      board.environmentId !== environmentId ||
      server.status === "unauthorized" ||
      board.sources.pager.status === "unauthorized"
    )
      continue;
    const stale = server.status !== "live" || board.sources.pager.status !== "fresh";
    // Any fresh request bound to an incident locates its chat. Only a
    // responder's question is a decision. The pager's own rows undo its ledger.
    const bound = new Map<string, FocusItem>();
    const undos = new Map<string, FocusItem>();
    // A question asked in an incident's own chat is a question about that incident.
    const asks = new Map<ThreadId, FocusItem>();
    for (const item of board.needsYou) {
      if (!itemIsFresh(server, item)) continue;
      if (item.source === "pager") undos.set(item.id, item);
      if (!item.incidentId) {
        if (
          item.kind === "decision" ||
          (item.kind === "needs_human" && asks.get(item.threadId)?.kind !== "decision")
        )
          asks.set(item.threadId, item);
      } else if (
        item.options.length &&
        (item.source === "workflows" || !bound.has(item.incidentId))
      )
        bound.set(item.incidentId, item);
    }
    for (const incident of [...board.incidents, ...(board.customerWatchHistory ?? [])]) {
      const outcome =
        incident.activeAlarms === undefined && incident.verdict
          ? incident.verdict
          : incidentVerdict(incident);
      const closed = outcome === "resolved" || outcome === "false_alarm";
      const request = closed ? undefined : bound.get(incident.id);
      const id = request?.threadId ?? incident.threadId;
      const thread =
        id && (request || !incident.environmentId || incident.environmentId === environmentId)
          ? { environmentId, threadId: id }
          : null;
      // The newest pager sample and the only machine with a linked diagnosis
      // need not be the same. Never infer a machine from a bare remote id.
      if (thread && !stale && (request?.source === "workflows" || !chats.has(incident.generation)))
        chats.set(incident.generation, thread);
      const ask =
        (request?.source === "workflows" ? request : undefined) ??
        (closed || !incident.threadId || (incident.environmentId ?? environmentId) !== environmentId
          ? undefined
          : asks.get(incident.threadId));
      const verdict =
        !closed && (ask || (incident.activeAlarms === undefined && incident.needsDecision))
          ? "needs_human"
          : outcome;
      const phase = closed
        ? "closed"
        : incidentPhase({ ...incident, needsDecision: verdict === "needs_human" });
      const revertible = closed ? undefined : incident.mitigations.find((m) => m.revertible);
      const undo = (revertible && undos.get(undoPrefix + revertible.id)) ?? null;
      const tone = verdict === "needs_human" ? "red" : verdict === "diagnosing" ? "amber" : "green";
      const updatedAt = incident.closedAt ?? incident.updatedAt ?? incident.startedAt;
      // An open incident stays listed until it closes. Only closed history ages out.
      if (phase === "closed" && Date.parse(board.updatedAt) - Date.parse(updatedAt) > 86_400_000)
        continue;
      if (!stale) {
        const replicas =
          revisions.get(incident.generation) ?? new Map<EnvironmentId, number | null>();
        replicas.set(environmentId, incident.evidenceRev);
        revisions.set(incident.generation, replicas);
      }
      const prior = live.get(incident.generation);
      if (prior) {
        if (stale && !prior.stale) continue;
        if (stale === prior.stale) {
          const rev = (incident.evidenceRev ?? -1) - (prior.incident.evidenceRev ?? -1);
          const at = updatedAt.localeCompare(
            prior.incident.closedAt ?? prior.incident.updatedAt ?? prior.incident.startedAt,
          );
          if (rev < 0 || (rev === 0 && at < 0)) continue;
          if (
            rev === 0 &&
            at === 0 &&
            !closed &&
            (prior.verdict === "resolved" ||
              prior.verdict === "false_alarm" ||
              severity[prior.tone] < severity[tone] ||
              (prior.tone === tone && prior.thread && !thread))
          )
            continue;
        }
      }
      live.set(incident.generation, {
        environmentId,
        incident,
        thread,
        tone,
        stale,
        verdict,
        phase,
        decision: stale ? null : (ask ?? null),
        undo: stale ? null : undo,
      });
    }
  }
  return [...live.values()]
    .map((item) => ({
      ...item,
      thread: item.thread ?? chats.get(item.incident.generation) ?? null,
      replicas: Array.from(revisions.get(item.incident.generation) ?? [])
        .filter(([, rev]) => rev === item.incident.evidenceRev)
        .map(([id]) => id),
    }))
    .sort(
      (a, b) =>
        // A pending decision leads. Everything else follows the response order.
        Number(b.tone === "red") - Number(a.tone === "red") ||
        watchPhases.indexOf(a.phase) - watchPhases.indexOf(b.phase) ||
        (b.incident.closedAt ?? b.incident.updatedAt ?? b.incident.startedAt).localeCompare(
          a.incident.closedAt ?? a.incident.updatedAt ?? a.incident.startedAt,
        ),
    );
}

/** A shared pager generation can appear on more than one connected machine. */
export function createWatchTransitionTracker() {
  const tones = new Map<
    string,
    { verdict: CustomerWatchItem["verdict"]; rev: number; at: string }
  >();
  const initialized = new Set<EnvironmentId>();
  return (servers: readonly FocusServer[]) => {
    const changed: CustomerWatchItem[] = [];
    const current = selectCustomerWatchHistory(servers);
    for (const item of current) {
      if (item.stale) continue;
      const key = item.incident.generation;
      const last = tones.get(key);
      const rev = item.incident.evidenceRev ?? -1;
      const at = item.incident.closedAt ?? item.incident.updatedAt ?? item.incident.startedAt;
      if (
        last &&
        (rev < last.rev ||
          (rev === last.rev && at < last.at) ||
          last.verdict === "resolved" ||
          last.verdict === "false_alarm")
      )
        continue;
      const before = last?.verdict;
      if (
        before !== item.verdict &&
        ((item.tone === "green" && before !== undefined) ||
          (item.tone === "red" && (before !== undefined || initialized.has(item.environmentId))))
      )
        changed.push(item);
      tones.set(key, { verdict: item.verdict, rev, at });
    }
    for (const server of servers)
      if (server.status === "live" && server.board?.sources.pager.status === "fresh")
        initialized.add(server.environmentId);
    if (
      servers.length &&
      servers.every((s) => s.status === "live" && s.board?.sources.pager.status === "fresh")
    ) {
      const present = new Set(current.map((c) => c.incident.generation));
      for (const key of tones.keys()) if (!present.has(key)) tones.delete(key);
    }
    return changed;
  };
}

const dependsOn: Record<FocusLane, readonly FocusSource[]> = {
  blocked: ["threads", "workflows", "pager"],
  now: ["threads", "checkin"],
  waiting: ["threads", "checkin", "outgoing"],
  working: ["checkin", "outgoing", "threads"],
};
function shelfStatus(
  servers: readonly FocusServer[],
  lane: FocusLane,
  missing: boolean,
): FocusShelf["status"] {
  if (!servers.length || servers.every((s) => s.status === "loading")) return "loading";
  if (servers.every((s) => s.status === "unauthorized")) return "unauthorized";
  if (servers.every((s) => s.status === "offline")) return "offline";
  if (servers.every((s) => s.status === "stale")) return "stale";
  if (
    missing ||
    servers.some(
      (s) =>
        s.status !== "live" ||
        dependsOn[lane].some((key) => s.board?.sources[key].status !== "fresh"),
    )
  )
    return "partial";
  return "live";
}

interface RosterCandidate {
  readonly row: FocusRow;
  readonly state: "blocked" | "now" | "working";
  readonly queueTopAt: string;
  readonly priority: number;
  readonly unlocksCount: number;
  readonly coreLever: boolean;
  /** Started chats come before unstarted tasks, oldest first, so activity never reshuffles the lineup. */
  readonly tie: number;
}

function compareImportance(a: RosterCandidate, b: RosterCandidate) {
  return (
    Number(b.queueTopAt !== "") - Number(a.queueTopAt !== "") ||
    b.queueTopAt.localeCompare(a.queueTopAt) ||
    a.priority - b.priority ||
    b.unlocksCount - a.unlocksCount ||
    Number(b.coreLever) - Number(a.coreLever) ||
    Number(b.row.kind === "thread") - Number(a.row.kind === "thread") ||
    a.tie - b.tie
  );
}

/** Locked members keep their slots in lock order. The best of the rest fill what the user left to auto-fill. */
function dealRoster(candidates: readonly RosterCandidate[], settings: FactoryRosterSettings) {
  const size = Math.min(
    MAX_FACTORY_ROSTER_SIZE,
    Math.max(MIN_FACTORY_ROSTER_SIZE, Math.trunc(settings.size)),
  );
  const reserved = Math.min(size, Math.max(0, Math.trunc(settings.emptySlots)));
  const benched = new Set(settings.benched);
  const lockOrder = new Map(settings.locked.map((key, index) => [key, index]));
  const eligible = candidates.filter((c) => !benched.has(c.row.rosterKey));
  const members = eligible
    .filter((c) => lockOrder.has(c.row.rosterKey))
    .sort((a, b) => lockOrder.get(a.row.rosterKey)! - lockOrder.get(b.row.rosterKey)!)
    .slice(0, size);
  const taken = new Set(members);
  for (const candidate of eligible
    .filter((c) => !lockOrder.has(c.row.rosterKey))
    .sort(compareImportance)) {
    if (members.length >= size - reserved) break;
    members.push(candidate);
    taken.add(candidate);
  }
  const off = candidates.filter((c) => !taken.has(c));
  return {
    members,
    off,
    roster: {
      size,
      filled: members.length,
      emptySlots: Math.min(reserved, size - members.length),
      keys: new Set(members.map((c) => c.row.rosterKey)),
      benchedKeys: benched,
      offKeys: new Set(off.map((c) => c.row.rosterKey)),
    } satisfies FocusRoster,
  };
}

export function isFactoryThread(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId" | "isFactory">,
  servers?: readonly FocusServer[],
): boolean {
  if (thread.isFactory === true) return true;
  if (!servers) return false;
  for (const { board, environmentId } of servers) {
    if (!board || board.environmentId !== environmentId) continue;
    if (
      environmentId === thread.environmentId &&
      (board.factoryThreadIds?.includes(thread.id) ?? false)
    )
      return true;
    if (
      board.taskLinks?.some(
        (link) =>
          link.domain === "factory" &&
          link.threadId === thread.id &&
          taskLinkEnvironmentId(board, link) === thread.environmentId,
      )
    )
      return true;
  }
  return false;
}

/** The threads outside the Factory, as the Chats list shows them. */
export function selectChatThreads<
  T extends Pick<EnvironmentThreadShell, "id" | "environmentId" | "isFactory">,
>(threads: readonly T[], servers: readonly FocusServer[]): readonly T[] {
  // A shell can predate its Factory flag, so the board's list and Factory task links also count.
  const factory = new Set<string>();
  for (const { board, environmentId } of servers) {
    if (!board || board.environmentId !== environmentId) continue;
    for (const threadId of board.factoryThreadIds ?? [])
      factory.add(scopedThreadKey({ environmentId, threadId }));
    for (const link of board.taskLinks ?? [])
      if (link.domain === "factory")
        factory.add(
          scopedThreadKey({
            environmentId: taskLinkEnvironmentId(board, link),
            threadId: link.threadId,
          }),
        );
  }
  return threads.filter(
    (thread) =>
      thread.isFactory !== true &&
      !factory.has(scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id })),
  );
}

function sharedTaskServerRank(server: FocusServer) {
  if (server.status === "live" && server.board?.sources.checkin.status === "fresh") return 0;
  if (server.status === "live") return 1;
  return 2;
}

/** Shared Check-In tasks appear on every connected machine. Pick one authoritative host per nodeId. */
export function orderServersForSharedTasks(
  servers: readonly FocusServer[],
  preferredEnvironmentId?: EnvironmentId | null,
) {
  return [...servers].sort(
    (a, b) =>
      sharedTaskServerRank(a) - sharedTaskServerRank(b) ||
      Number(b.environmentId === preferredEnvironmentId) -
        Number(a.environmentId === preferredEnvironmentId) ||
      (b.board?.updatedAt ?? "").localeCompare(a.board?.updatedAt ?? ""),
  );
}

/** How many ready personal tasks the Chats list shows before "Show more". */
export const PERSONAL_TASK_PREVIEW_COUNT = 5;

export function selectPersonalTasks(input: {
  readonly servers: readonly FocusServer[];
  readonly environmentId?: EnvironmentId | null;
  readonly preferredEnvironmentId?: EnvironmentId | null;
}): readonly FocusTaskRow[] {
  const servers = input.environmentId
    ? input.servers.filter((s) => s.environmentId === input.environmentId)
    : input.servers;
  // Check-In node IDs are globally shared across connected environments, so any
  // linked thread on any server claims the task and suppresses Start everywhere.
  const linkedNodeIds = new Set<string>();
  for (const s of input.servers) {
    const { board, environmentId } = s;
    if (!board || board.environmentId !== environmentId) continue;
    for (const link of board.taskLinks ?? []) linkedNodeIds.add(link.nodeId);
  }
  const seen = new Set<string>();
  const rows: FocusTaskRow[] = [];
  for (const s of orderServersForSharedTasks(servers, input.preferredEnvironmentId)) {
    const { board, environmentId } = s;
    if (!board || board.environmentId !== environmentId) continue;
    for (const task of board.personalTasks ?? []) {
      if (linkedNodeIds.has(task.nodeId) || seen.has(task.nodeId)) continue;
      seen.add(task.nodeId);
      const priority = focusPriority(task.priority);
      rows.push({
        kind: "task",
        badgeKind: "start",
        ...(task.kind ? { taskKind: task.kind } : {}),
        domain: task.domain ?? "personal",
        environmentId,
        nodeId: task.nodeId,
        rosterKey: taskRosterKey(task.nodeId),
        inRoster: false,
        title: task.title,
        ...(task.landmark ? { landmark: task.landmark } : {}),
        ...(priority ? { priority } : {}),
        unlocksCount: task.unlocksCount,
        ...(task.coreLever ? { coreLever: true } : {}),
        ...(task.crammedAt ? { crammedAt: task.crammedAt } : {}),
        ...(task.queueTopAt ? { queueTopAt: task.queueTopAt } : {}),
        mode: task.mode,
        starterReady: task.starterReady,
        project: task.project,
        deadlineAt: task.deadlineAt,
        updatedAt: task.updatedAt,
        revision: task.revision,
        receded: s.status !== "live",
      });
    }
  }
  rows.sort((a, b) => {
    const crammedA = a.crammedAt ?? "";
    const crammedB = b.crammedAt ?? "";
    const queueA = a.queueTopAt ?? "";
    const queueB = b.queueTopAt ?? "";
    const prioA = a.priority ? priorities.indexOf(a.priority) : priorities.length;
    const prioB = b.priority ? priorities.indexOf(b.priority) : priorities.length;
    return (
      Number(crammedB !== "") - Number(crammedA !== "") ||
      crammedB.localeCompare(crammedA) ||
      Number(queueB !== "") - Number(queueA !== "") ||
      queueB.localeCompare(queueA) ||
      prioA - prioB ||
      b.updatedAt.localeCompare(a.updatedAt)
    );
  });
  return rows;
}

export function selectFocus(input: {
  readonly servers: readonly FocusServer[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly allThreads?: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys?: ReadonlySet<string> | null;
  readonly highPriorityThreadKeys?: ReadonlySet<string> | undefined;
  readonly environmentId?: EnvironmentId | null;
  readonly preferredEnvironmentId?: EnvironmentId | null;
  readonly roster?: FactoryRosterSettings;
  readonly now: string;
}): FocusView {
  const servers = input.environmentId
    ? input.servers.filter((s) => s.environmentId === input.environmentId)
    : input.servers;
  const watch = selectCustomerWatch(servers);
  const keyOf = (t: EnvironmentThreadShell) =>
    scopedThreadKey({ environmentId: t.environmentId, threadId: t.id });
  const known = new Map((input.allThreads ?? input.threads).map((t) => [keyOf(t), t]));
  const listed = new Map(input.threads.map((t) => [keyOf(t), t]));
  const byEnvironment = new Map(servers.map((s) => [s.environmentId, s]));
  const missing = new Set<FocusLane>();
  const incidents = new Set<string>();
  const slots = new Map<string, FocusSlot>();
  const waits = new Map<string, FocusSlot>();
  const walls = new Map<string, FocusItem>();
  const reviews = new Map<string, FocusOverview>();
  const stages = new Map<string, FocusStage>();
  const planning = new Set<string>();
  const tasks = new Map<string, NonNullable<FactoryOpsStrip["taskLinks"]>[number]>();
  const linkedNodeIds = new Set<string>();
  for (const s of input.servers) {
    const { board, environmentId } = s;
    if (!board || board.environmentId !== environmentId) continue;
    for (const t of board.taskLinks ?? []) linkedNodeIds.add(t.nodeId);
  }
  const shipping = new Set<string>();
  const reviewRequests = new Set<string>();
  const factoryThreadKeys = new Set<string>();
  for (const s of servers) {
    const { board, environmentId } = s;
    if (!board || board.environmentId !== environmentId) continue;
    for (const threadId of board.factoryThreadIds ?? []) {
      factoryThreadKeys.add(scopedThreadKey({ environmentId, threadId }));
    }
    for (const link of board.taskLinks ?? []) {
      const linkEnv = taskLinkEnvironmentId(board, link);
      if (input.environmentId && linkEnv !== input.environmentId) continue;
      if (link.domain === "factory") {
        factoryThreadKeys.add(scopedThreadKey({ environmentId: linkEnv, threadId: link.threadId }));
      }
    }
  }
  const permitted = (t: EnvironmentThreadShell) =>
    !t.archivedAt &&
    !t.deletedAt &&
    (!input.environmentId || t.environmentId === input.environmentId) &&
    (t.isFactory === true || factoryThreadKeys.has(keyOf(t)));
  // The lineup is dealt across every project, then the shelves show the scoped part of it.
  const threadInScope = (thread: EnvironmentThreadShell) =>
    !input.scopedProjectKeys || input.scopedProjectKeys.has(scopedProjectKey(thread));
  const inScope = (row: FocusRow) =>
    row.kind === "thread" ? threadInScope(row.thread) : !input.scopedProjectKeys;
  const admit = (key: string, lane: FocusLane) => {
    const t = known.get(key);
    if (!t || t.deletedAt || t.archivedAt) {
      missing.add(lane);
      return false;
    }
    if (!permitted(t)) return false;
    listed.set(key, t);
    return true;
  };
  for (const s of servers) {
    const { board, environmentId } = s;
    if (!board || board.environmentId !== environmentId) continue;
    for (const i of board.incidents)
      if (
        i.threadId &&
        !i.closedAt &&
        !["CLOSED", "CLEARED", "NOT_OURS"].includes(i.state) &&
        (!i.environmentId || i.environmentId === environmentId)
      )
        incidents.add(scopedThreadKey({ environmentId, threadId: i.threadId }));
    for (const t of board.taskLinks ?? []) {
      const linkEnv = taskLinkEnvironmentId(board, t);
      if (input.environmentId && linkEnv !== input.environmentId) continue;
      const key = scopedThreadKey({ environmentId: linkEnv, threadId: t.threadId });
      if (!tasks.has(key) || linkEnv === environmentId) tasks.set(key, t);
      linkedNodeIds.add(t.nodeId);
      // Completed links may only be present in the older, settled shell pages.
      if (t.phase === "completed") {
        const thread = known.get(key);
        if (thread && permitted(thread)) listed.set(key, thread);
      } else if (t.queueTopAt || t.domain === "factory") {
        // Cross-machine threads may live on a computer not connected here; admit without false partial banners.
        if (linkEnv === environmentId || known.has(key)) admit(key, "now");
      }
    }
    for (const row of board.stages ?? []) {
      const key = scopedThreadKey({ environmentId, threadId: row.threadId });
      if (admit(key, row.stage === "plan" || row.stage === "review" ? "now" : "working"))
        stages.set(key, row);
    }
    for (const threadId of board.planning ?? []) {
      const key = scopedThreadKey({ environmentId, threadId });
      if (admit(key, "now")) planning.add(key);
    }
    for (const threadId of board.shipping ?? []) {
      const key = scopedThreadKey({ environmentId, threadId });
      if (admit(key, "working")) shipping.add(key);
    }
    for (const r of board.reviews ?? []) {
      const key = scopedThreadKey({ environmentId, threadId: r.threadId });
      if (known.has(key) && admit(key, "now")) reviews.set(key, r);
    }
    for (const item of board.needsYou) {
      if (item.environmentId !== environmentId) continue;
      const key = scopedThreadKey(item);
      if (item.staleEvidence) missing.add("blocked");
      if (
        item.incidentId &&
        board.incidents.some(
          (i) =>
            i.id === item.incidentId &&
            !i.closedAt &&
            !["CLOSED", "CLEARED", "NOT_OURS"].includes(i.state),
        )
      ) {
        incidents.add(key);
        continue;
      }
      if (!itemIsFresh(s, item)) continue;
      if (item.kind === "review_budget" && item.options.length) {
        if (admit(key, "now")) reviewRequests.add(key);
        continue;
      }
      if (
        !(item.kind === "needs_human" && item.source === "threads") &&
        !(item.kind === "decision" && item.options.length > 0)
      )
        continue;
      if (admit(key, "blocked") && !walls.has(key)) walls.set(key, item);
    }
    for (const slot of board.activeSlots.items) {
      if (slot.environmentId !== environmentId || !itemIsFresh(s, slot)) continue;
      const key = scopedThreadKey(slot);
      if (slot.lane === "waiting") {
        if (admit(key, "working")) waits.set(key, slot);
        continue;
      }
      if (slot.source !== "checkin" || incidents.has(key) || slots.has(key) || !admit(key, "now"))
        continue;
      if (
        slot.activeSlot !== undefined &&
        (slot.activeSlot < 1 || slot.activeSlot > MAX_FACTORY_ROSTER_SIZE)
      )
        continue;
      slots.set(key, slot);
    }
  }
  const rosterSettings = input.roster ?? DEFAULT_FACTORY_ROSTER_SETTINGS;
  const lockedKeys = new Set(rosterSettings.locked);
  const now = Date.parse(input.now);
  const candidates: RosterCandidate[] = [];
  const settled: EnvironmentThreadShell[] = [];
  for (const [key, thread] of listed) {
    if (!permitted(thread) || incidents.has(key)) continue;
    const task = tasks.get(key);
    const rosterKey = task
      ? taskRosterKey(task.nodeId)
      : `thread:${thread.environmentId}:${thread.id}`;
    const explicitlyLocked = lockedKeys.has(rosterKey);
    const status = resolveThreadListStatus(thread);
    const autonomous = hasBackgroundWork(thread);
    const active = status === "working" || status === "preparing" || autonomous;
    const taskCompleted = task?.phase === "completed" && task.domain !== "personal" && !active;
    if (taskCompleted && !explicitlyLocked) {
      if (threadInScope(thread)) settled.push(thread);
      continue;
    }
    const wall = walls.get(key);
    const explicit = wall?.kind === "needs_human";
    const human = !!wall || status === "approval" || status === "input" || status === "request";
    if (!human && !explicitlyLocked && (thread.settledOverride === "settled" || thread.settledAt))
      continue;
    if (!explicit && !explicitlyLocked && effectiveSnoozed(thread, { now: input.now })) continue;
    const state = byEnvironment.get(thread.environmentId);
    const slot = slots.get(key);
    const wait = waits.get(key);
    const run = thread.latestRun;
    const priority = focusPriority(task?.priority);
    const errand = task ? task.errand : thread.source.tags?.includes("errand");
    const cached = reviews.get(key);
    const record = stages.get(key);
    const stage = record?.stage;
    const workflow = thread.id.startsWith("workflow:") || !!thread.workflowRun;
    if (workflow && !stage && !task && !slot && wait?.source !== "checkin" && !human) continue;
    const plan = stage === "plan" || (!stage && planning.has(key));
    const requested = reviewRequests.has(key);
    const queueTopAt = task?.queueTopAt ?? "";
    const background =
      stage === "working" ||
      stage === "waiting" ||
      stage === "shipping" ||
      (!stage && shipping.has(key) && !requested);
    const overview =
      !plan &&
      cached &&
      (stage === "review" || (!stage && (!cached.runId || cached.runId === run?.runId)))
        ? cached
        : undefined;
    const ready =
      stage === "review" ||
      requested ||
      (!plan &&
        (thread.hasActionableProposedPlan ||
          task?.phase === "ready_for_review" ||
          (!stage && !workflow && overview && hasChangeSummary(overview.whatChanged))));
    const authored = Date.parse(thread.latestUserAuthoredMessageAt ?? "");
    const steering =
      now >= authored && now - authored < QUICK_TURN_MS && !thread.blockedOnThreadWait;
    const started = run ? Date.parse(run.startedAt ?? run.requestedAt ?? "") : authored;
    const quickPlan = plan && steering && !autonomous && now - started < QUICK_TURN_MS;
    const high = input.highPriorityThreadKeys?.has(key);
    const commitment =
      plan ||
      (!errand &&
        (!!slot ||
          !!thread.pinnedAt ||
          high ||
          steering ||
          (!active && (task?.planReady || queueTopAt !== ""))));
    const openFactoryTask = task?.domain === "factory" && task.phase !== "completed";
    const phase: RosterCandidate["state"] | null = human
      ? "blocked"
      : background || (active && !quickPlan)
        ? "working"
        : ready
          ? "now"
          : commitment && (plan || !wait)
            ? "now"
            : wait
              ? "working"
              : openFactoryTask || explicitlyLocked
                ? "now"
                : null;
    if (!phase) continue;
    const badgeKind: FocusBadgeKind | undefined =
      phase === "now" ? (ready ? "review" : "plan") : undefined;
    const rank =
      phase === "blocked"
        ? explicit
          ? 0
          : status === "approval"
            ? 1
            : 2
        : phase === "working"
          ? 8
          : badgeKind === "review" || plan
            ? 4
            : 5;
    const row: FocusThreadRow = {
      kind: "thread",
      ...(taskCompleted ? { taskCompleted: true } : {}),
      ...(badgeKind ? { badgeKind } : {}),
      thread,
      rank,
      rosterKey,
      inRoster: false,
      ...(priority ? { priority } : {}),
      ...(errand ? { errand } : {}),
      receded: state ? state.status !== "live" : false,
      deadlineAt:
        wall?.deadlineAt ?? record?.checkAfter ?? wait?.deadlineAt ?? slot?.deadlineAt ?? null,
      ...(wall ? { wall: wall.kind } : {}),
      ...(stage ? { stage } : {}),
      ...(queueTopAt ? { queueTopAt } : {}),
      ...(phase === "working" && (wait || stage === "waiting") ? { externalWait: true } : {}),
      ...(stage === "waiting" && record?.waitingOn ? { waitingOn: record.waitingOn } : {}),
      ...(overview ? { overview } : {}),
    };
    candidates.push({
      row,
      state: phase,
      queueTopAt,
      priority: priority ? priorities.indexOf(priority) : priorities.length,
      unlocksCount: task?.unlocksCount ?? 0,
      coreLever: task?.coreLever ?? false,
      tie: Date.parse(thread.createdAt) || 0,
    });
  }
  {
    const seenTasks = new Set<string>();
    for (const s of orderServersForSharedTasks(servers, input.preferredEnvironmentId)) {
      const { board, environmentId } = s;
      if (!board || board.environmentId !== environmentId) continue;
      for (const task of board.readyTasks ?? []) {
        if (task.domain === "personal") continue;
        if (linkedNodeIds.has(task.nodeId) || seenTasks.has(task.nodeId)) continue;
        seenTasks.add(task.nodeId);
        const priority = focusPriority(task.priority);
        const row: FocusTaskRow = {
          kind: "task",
          badgeKind: "start",
          ...(task.kind ? { taskKind: task.kind } : {}),
          domain: task.domain ?? "factory",
          environmentId,
          nodeId: task.nodeId,
          rosterKey: taskRosterKey(task.nodeId),
          inRoster: false,
          title: task.title,
          ...(task.landmark ? { landmark: task.landmark } : {}),
          ...(priority ? { priority } : {}),
          unlocksCount: task.unlocksCount,
          ...(task.coreLever ? { coreLever: true } : {}),
          ...(task.crammedAt ? { crammedAt: task.crammedAt } : {}),
          ...(task.queueTopAt ? { queueTopAt: task.queueTopAt } : {}),
          mode: task.mode,
          starterReady: task.starterReady,
          project: task.project,
          deadlineAt: task.deadlineAt,
          updatedAt: task.updatedAt,
          revision: task.revision,
          receded: s.status !== "live",
        };
        candidates.push({
          row,
          state: "now",
          queueTopAt: task.queueTopAt ?? "",
          priority: priority ? priorities.indexOf(priority) : priorities.length,
          unlocksCount: task.unlocksCount,
          coreLever: task.coreLever ?? false,
          tie: -(Date.parse(task.updatedAt) || 0),
        });
      }
    }
  }
  const dealt = dealRoster(candidates, rosterSettings);
  // Task links carry phase but no completion timestamp. Prefer settlement or the last finished run.
  const finishedAt = (thread: EnvironmentThreadShell) =>
    Date.parse(thread.settledAt ?? thread.latestRun?.completedAt ?? thread.updatedAt);
  settled.sort((a, b) => finishedAt(b) - finishedAt(a));
  // Attention gate: only a lineup member reaches Blocked or the lineup itself.
  const blocked: FocusThreadRow[] = [];
  const lineup: FocusRow[] = [];
  dealt.members.forEach((member, index) => {
    const row = { ...member.row, inRoster: true, slot: index + 1 };
    if (!inScope(row)) return;
    if (row.kind === "thread") {
      if (row.taskCompleted) {
        delete row.badgeKind;
        lineup.push(row);
        return;
      }
      const key = scopedThreadKey({
        environmentId: row.thread.environmentId,
        threadId: row.thread.id,
      });
      if (waits.has(key)) row.externalWait = true;
      // Older boards report shipping and planning separately from explicit stages.
      if (!row.stage && member.state === "working" && shipping.has(key)) row.stage = "shipping";
      row.lineupState = lineupAttentionState(row);
      if (row.lineupState === "needs_you") {
        row.badgeKind =
          resolveThreadListStatus(row.thread) === "approval" ? "approval" : "needs_you";
        blocked.push(row);
        return;
      }
      if (row.lineupState === "agent_busy") delete row.badgeKind;
      else if (row.badgeKind !== "review" && row.thread.latestRun?.status === "completed") {
        const plan = row.stage === "plan" || planning.has(key) || tasks.get(key)?.planReady;
        row.badgeKind = plan ? "plan" : "your_turn";
      }
    }
    lineup.push(row);
  });
  blocked.sort((a, b) => a.rank - b.rank);
  const extraBlocked = blocked.splice(2);
  // Queue order never displaces a current member. Check-In promotions lead the automatic order.
  const pins = new Map(rosterSettings.queuePinned?.map((key, index) => [key, index]));
  const pinRank = (row: FocusRow) => pins.get(row.rosterKey) ?? pins.size;
  const queue = dealt.off
    .filter(({ row }) => inScope(row))
    .sort((a, b) => pinRank(a.row) - pinRank(b.row) || compareImportance(a, b))
    .map(({ row }) =>
      pins.has(row.rosterKey) || row.queueTopAt ? { ...row, queuePinned: true } : row,
    );
  const rows: Record<FocusLane, readonly FocusRow[]> = {
    blocked,
    now: lineup,
    waiting: queue,
    working: [],
  };
  if (missing.has("working")) missing.add("waiting");
  const asOf = servers.flatMap((s) => (s.board ? [s.board.updatedAt] : [])).sort()[0] ?? null;
  const shelf = (lane: FocusLane): FocusShelf => ({
    rows: rows[lane],
    status: shelfStatus(servers, lane, missing.has(lane)),
    asOf,
  });
  const shelves = {
    blocked: shelf("blocked"),
    now: shelf("now"),
    waiting: shelf("waiting"),
    working: shelf("working"),
  };
  return {
    roster: dealt.roster,
    watch,
    watchHealth: selectWatchHealth(servers),
    extraBlocked,
    shelves,
    settled,
    empty:
      !watch.length &&
      dealt.roster.emptySlots === 0 &&
      focusLanes.every((lane) => !rows[lane].length && shelves[lane].status === "live"),
    signIn: servers.filter((s) => s.status === "unauthorized").map((s) => s.environmentId),
    retry: servers
      .filter(
        (s) =>
          s.status === "offline" ||
          s.status === "stale" ||
          (s.board && Object.values(s.board.sources).some((v) => v.status !== "fresh")),
      )
      .map((s) => s.environmentId),
  };
}

const localTime = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/Los_Angeles",
});
const datedTime = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "America/Los_Angeles",
});
export function focusTime(at: string, dated = false) {
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return "";
  return dated ? datedTime.format(ms) + " PT" : localTime.format(ms);
}
export function focusCountdown(deadlineAt: string | null, now: string, resolve: M = mFallback) {
  if (!deadlineAt) return null;
  const delta = Date.parse(deadlineAt) - Date.parse(now);
  if (!Number.isFinite(delta)) return null;
  const minutes = Math.abs(delta) / 60_000;
  const [value, unit] =
    minutes >= 1440 ? [minutes / 1440, "d"] : minutes >= 60 ? [minutes / 60, "h"] : [minutes, "m"];
  const count = String(Math.max(1, delta > 0 ? Math.ceil(value) : Math.floor(value)));
  const duration =
    unit === "d"
      ? resolve(msg({ context: "compact elapsed days" })`${{ count }}d`)
      : unit === "h"
        ? resolve(msg({ context: "compact elapsed hours" })`${{ count }}h`)
        : resolve(msg({ context: "compact elapsed minutes" })`${{ count }}m`);
  return {
    text: delta > 0 ? resolve(msg`in ${{ duration }}`) : resolve(msg`${{ duration }} late`),
    title: focusTime(deadlineAt, true),
    late: delta <= 0,
  };
}

/** Existing requests are quiet on startup, reconnect and evidence-only changes. */
export function createFocusInterruptTracker() {
  const prior = new Map<EnvironmentId, Set<string>>();
  return (servers: readonly FocusServer[]) => {
    const entered: FocusItem[] = [];
    for (const server of servers) {
      const { environmentId, board } = server;
      if (!board || server.status !== "live" || board.sources.threads.status !== "fresh") continue;
      const before = prior.get(environmentId);
      const next = new Set<string>();
      for (const item of board.needsYou) {
        if (
          item.source !== "threads" ||
          item.kind !== "needs_human" ||
          !itemIsFresh(server, item) ||
          board.incidents.some((i) => i.threadId === item.threadId)
        )
          continue;
        next.add(item.id);
        if (before && !before.has(item.id)) entered.push(item);
      }
      prior.set(environmentId, next);
    }
    return entered;
  };
}
