import {
  DEFAULT_FACTORY_ROSTER_SETTINGS,
  type FactoryManagerThreadSetting,
  MAX_FACTORY_ROSTER_SIZE,
  MIN_FACTORY_ROSTER_SIZE,
} from "@t3tools/contracts/settings";
import { FocusSource, hasChangeSummary, isIncidentClosed } from "@t3tools/contracts/factory";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { FactoryRosterSettings } from "@t3tools/contracts/settings";
import type {
  FactoryGraphNode,
  FactoryTaskSnapshot,
  FactoryLineupHistoryItem,
  FactoryOpsStrip,
  FocusItem,
  FocusOverview,
  FocusSlot,
  FocusStage,
  FocusTask,
  TaskDomain,
} from "@t3tools/contracts/factory";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isUnexpectedlyBlockedTask } from "@t3tools/shared/factoryBlocked";
import {
  addToRoster,
  readdToRoster,
  setRosterSize,
  taskRosterKey,
  threadLockKey,
  rosterAliases,
  resolveRosterLocks,
} from "@t3tools/shared/factoryRoster";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import type { createFocusEnvironmentAtoms } from "./factory.ts";
import { mSource, msg, type M } from "gt-i18n";
import { scopedProjectKey, scopedThreadKey } from "../environment/scoped.ts";
import { threadRuntimeIsActive, type EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

import { itemIsFresh, type FocusServer } from "./focusServer.ts";
import {
  selectCustomerWatch,
  selectThreadWatch,
  selectWatchHealth,
  type CustomerWatchItem,
  type WatchHealth,
} from "./warRoom.ts";

export type { FocusServer } from "./focusServer.ts";
export * from "./warRoom.ts";
export { isUnexpectedlyBlockedTask };

const QUICK_TURN_MS = 120_000;
export const focusLanes = ["now", "waiting", "working"] as const;
export type FocusLane = (typeof focusLanes)[number];
export type FocusBadgeKind =
  | "review"
  | "plan"
  | "start"
  | "planned"
  | "queued"
  | "approval"
  | "needs_you"
  | "your_turn";
export type LineupAttentionState = "needs_you" | "your_turn" | "agent_busy" | "unstarted";
export type FocusMode = "focus" | "all";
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

function factoryServers(servers: readonly FocusServer[]) {
  const capable = servers.filter((s) => s.board?.factoryBoard || s.board?.factoryHealth);
  const live = capable.filter((s) => s.status === "live");
  return live.length ? live : capable;
}

export function factoryRosterServer(
  servers: readonly FocusServer[],
  environmentId: EnvironmentId | null,
) {
  const candidates = factoryServers(servers);
  const preferred = (s: FocusServer) => s.environmentId === environmentId;
  return candidates.find(preferred) ?? candidates[0] ?? servers.find(preferred);
}

export function preferredGraphEnvironment(
  allServers: readonly FocusServer[],
  fallback: EnvironmentId | null,
  settings: {
    readonly loadBalancingEnabled: boolean;
    readonly loadBalancingWeights: Readonly<Record<string, number>>;
  },
  configs?: ReadonlyMap<EnvironmentId, { readonly environment: { readonly alwaysOn?: boolean } }>,
) {
  const factory = factoryServers(allServers);
  const servers = factory.length ? factory : allServers;
  const alwaysOn = servers.filter((s) => configs?.get(s.environmentId)?.environment.alwaysOn);
  const primary =
    alwaysOn.find((s) => s.status === "live")?.environmentId ??
    alwaysOn[0]?.environmentId ??
    fallback;
  const live = servers
    .filter((server) => server.status === "live")
    .map((server) => server.environmentId);
  const preferred = settings.loadBalancingEnabled
    ? (preferredWeightedEnvironment(live, settings.loadBalancingWeights, primary) ??
      preferredWeightedEnvironment(
        servers.map((s) => s.environmentId),
        settings.loadBalancingWeights,
        primary,
      ))
    : null;
  return (
    preferred ??
    servers.find((s) => s.environmentId === primary)?.environmentId ??
    live[0] ??
    servers[0]?.environmentId ??
    null
  );
}

export function canStartFactoryChat(
  servers: readonly FocusServer[],
  environmentId: EnvironmentId | null,
) {
  return servers.some(
    (server) =>
      server.environmentId === environmentId &&
      server.status === "live" &&
      server.board?.factoryHealth?.connected === true,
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
  readonly badgeKind: "start" | "queued" | "planned" | "needs_you";
  readonly taskKind?: FactoryGraphNode["kind"];
  readonly domain?: TaskDomain;
  readonly autonomy?: FactoryLineupHistoryItem["autonomy"];
  readonly lane?: FactoryLineupHistoryItem["lane"];
  readonly starterPrompt?: string | null;
  readonly runnable?: boolean;
  readonly parked?: boolean;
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
  if (row.kind === "task") return row.badgeKind === "needs_you" ? "needs_you" : "unstarted";
  const { thread, stage } = row;
  const status = resolveThreadListStatus(thread);
  if (
    row.badgeKind === "needs_you" ||
    row.wall ||
    status === "approval" ||
    status === "input" ||
    status === "request"
  )
    return "needs_you";
  if (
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

export { readdToRoster, taskRosterKey };

const rosterTaskId = (key: string) => (key.startsWith("node:") ? key.slice("node:".length) : key);
const sameKeys = (a: readonly string[] = [], b: readonly string[] = []) =>
  a.length === b.length && a.every((key, i) => key === b[i]);

export function boardRoster(
  local: FactoryRosterSettings,
  board: FactoryOpsStrip | null | undefined,
): FactoryRosterSettings {
  const remote = board?.factoryBoard;
  const locked = (remote?.lineup ?? []).map(taskRosterKey);
  const queuePinned = (remote?.queuePinned ?? []).map(taskRosterKey);
  const size = Math.max(remote?.lineupSize ?? local.size, locked.length);
  return { ...local, locked, queuePinned, size };
}

export function lineupChange(
  environmentId: EnvironmentId,
  before: FactoryRosterSettings,
  after: FactoryRosterSettings,
) {
  const pinsChanged = !sameKeys(before.queuePinned, after.queuePinned);
  return {
    environmentId,
    action: "set_lineup" as const,
    ...(before.size !== after.size ? { size: after.size } : {}),
    before: before.locked.map(rosterTaskId),
    after: after.locked.map(rosterTaskId),
    ...(pinsChanged
      ? {
          queuePinnedBefore: (before.queuePinned ?? []).map(rosterTaskId),
          queuePinnedAfter: (after.queuePinned ?? []).map(rosterTaskId),
        }
      : {}),
  };
}

/**
 * Where a lineup edit goes. Factory owns seats, queue pins, and lineup size, so
 * changes to any of them go through `set_lineup`. Only local-only preferences
 * (bench, emptySlots) stay in server settings, never with seats or queue pins.
 */
export function rosterWrite(
  environmentId: EnvironmentId,
  current: FactoryRosterSettings,
  next: FactoryRosterSettings,
) {
  const factoryChanged =
    !sameKeys(current.locked, next.locked) ||
    !sameKeys(current.queuePinned, next.queuePinned) ||
    current.size !== next.size;
  return factoryChanged
    ? ({ kind: "lineup", input: lineupChange(environmentId, current, next) } as const)
    : ({
        kind: "settings",
        patch: { factoryRoster: { ...next, locked: [], queuePinned: [] } },
      } as const);
}

export function resolveFactoryRoster(
  roster: FactoryRosterSettings,
  servers: readonly FocusServer[],
) {
  if (!roster.locked.some((key) => key.startsWith("thread:"))) return roster;
  const boards = servers.flatMap(({ board, environmentId }) =>
    board?.environmentId === environmentId ? [board] : [],
  );
  return resolveRosterLocks(roster, rosterAliases(boards));
}

type BoardTaskLink = NonNullable<FactoryOpsStrip["taskLinks"]>[number];

function taskLinkEnvironmentId(board: FactoryOpsStrip, link: BoardTaskLink): EnvironmentId {
  return link.environmentId ?? board.environmentId;
}

const boardTaskLinkIndexCache = new WeakMap<FactoryOpsStrip, ReadonlyMap<string, BoardTaskLink>>();

function boardTaskLinkIndex(board: FactoryOpsStrip): ReadonlyMap<string, BoardTaskLink> {
  const cached = boardTaskLinkIndexCache.get(board);
  if (cached) return cached;
  const byScopedKey = new Map<string, BoardTaskLink>();
  for (const link of board.taskLinks ?? []) {
    const key = `${taskLinkEnvironmentId(board, link)}\0${link.threadId}`;
    if (!byScopedKey.has(key)) byScopedKey.set(key, link);
  }
  boardTaskLinkIndexCache.set(board, byScopedKey);
  return byScopedKey;
}

export function findTaskLink(
  servers: readonly FocusServer[],
  thread: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  options?: { readonly requireFreshCheckIn?: boolean },
): { readonly server: FocusServer; readonly link: BoardTaskLink } | null {
  let fallback: { readonly server: FocusServer; readonly link: BoardTaskLink } | null = null;
  const lookupKey = `${thread.environmentId}\0${thread.threadId}`;
  for (const server of orderServersForSharedTasks(servers, thread.environmentId)) {
    const { board } = server;
    if (!board || board.environmentId !== server.environmentId) continue;
    if (
      options?.requireFreshCheckIn &&
      (server.status !== "live" || board.sources.checkin.status !== "fresh")
    )
      continue;
    const link = boardTaskLinkIndex(board).get(lookupKey);
    if (!link) continue;
    if (server.environmentId === thread.environmentId) return { server, link };
    fallback ??= { server, link };
  }
  return fallback;
}

/** Only idle, automatically launched task chats offer a fresh run. */
export function factoryRegeneration(
  servers: readonly FocusServer[],
  thread: EnvironmentThreadShell | null,
) {
  if (
    !thread ||
    threadRuntimeIsActive(thread.runtime) ||
    thread.source.activeRunId != null ||
    (!thread.id.startsWith("workflow:") && thread.source.creationSource !== "server")
  )
    return null;
  const match = findTaskLink(servers, { environmentId: thread.environmentId, threadId: thread.id });
  if (
    !match ||
    match.link.primary === false ||
    match.link.domain === "personal" ||
    match.link.phase === "completed"
  )
    return null;
  const environmentId = match.server.environmentId;
  return {
    environmentId,
    input: { environmentId, action: "regenerate", nodeId: match.link.nodeId, threadId: thread.id },
  } as const;
}

function linkedRosterKey(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId">,
  link?: BoardTaskLink,
) {
  return link && link.primary !== false
    ? taskRosterKey(link.nodeId)
    : threadLockKey(thread.environmentId, thread.id);
}

export function threadRosterKey(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId">,
  servers: readonly FocusServer[],
) {
  const match = findTaskLink(servers, { environmentId: thread.environmentId, threadId: thread.id });
  return linkedRosterKey(thread, match?.link);
}

export {
  addToRoster,
  pinToQueueTop,
  removeFromRoster,
  reorderQueuePinned,
  unpinFromQueue,
} from "@t3tools/shared/factoryRoster";

export function resizeRoster(roster: FactoryRosterSettings, delta: 1 | -1): FactoryRosterSettings {
  return setRosterSize(
    roster,
    Math.max(MIN_FACTORY_ROSTER_SIZE, Math.min(MAX_FACTORY_ROSTER_SIZE, roster.size + delta)),
  );
}

/** Use the displayed Queue order, including pins and promotions, within each group. */
export function fillRoster(
  roster: FactoryRosterSettings,
  queue: readonly FocusRow[],
): FactoryRosterSettings {
  const benched = new Set(roster.benched);
  let next = roster;
  for (const fromBench of [false, true]) {
    for (const row of queue) {
      if (next.locked.length >= next.size) break;
      if (row.kind === "task" && row.parked) continue;
      if (row.rosterKey.startsWith("node:") && benched.has(row.rosterKey) === fromBench)
        next = addToRoster(next, row.rosterKey);
    }
  }
  return { ...next, emptySlots: 0 };
}

/** Only lineup members may chime, notify or raise a badge. */
export function isThreadMutedByRoster(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId" | "isFactory">,
  servers: readonly FocusServer[],
  rosterKeys: ReadonlySet<string>,
) {
  return (
    isFactoryThread(thread, servers) &&
    !rosterKeys.has(threadLockKey(thread.environmentId, thread.id)) &&
    !rosterKeys.has(threadRosterKey(thread, servers))
  );
}

export function focusWaitingReason(row: FocusRow) {
  return row.kind === "thread" &&
    !row.wall &&
    !row.taskCompleted &&
    row.badgeKind !== "needs_you" &&
    row.badgeKind !== "approval"
    ? row.waitingOn
    : undefined;
}

export function focusBadgeLabel(badgeKind: FocusBadgeKind, resolve: M = mSource) {
  switch (badgeKind) {
    case "review":
      return resolve(msg("Review"));
    case "plan":
      return resolve(msg("Plan"));
    case "start":
      return resolve(msg("Start"));
    case "planned":
      return resolve(msg("Planned"));
    case "queued":
      return resolve(msg("Queued"));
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
export function focusRowLabel(row: FocusRow, resolve: M = mSource) {
  if (
    row.kind === "task" ||
    row.badgeKind === "planned" ||
    row.badgeKind === "needs_you" ||
    row.badgeKind === "approval"
  )
    return null;
  if (row.wall === "decision") return resolve(msg("Decision"));
  if (row.wall === "needs_human") return resolve(msg("Input"));
  if (row.waitingOn) return resolve(msg`Waiting · ${{ reason: row.waitingOn }}`);
  if (
    row.stage === "waiting" ||
    row.externalWait ||
    (row.inRoster && row.thread.blockedOnThreadWait)
  )
    return resolve(msg("Waiting"));
  if ((row.lineupState ?? lineupAttentionState(row)) === "agent_busy")
    return resolve(msg("Working"));
  if (row.badgeKind) return null;
  if (row.slot) return resolve(msg`Slot ${{ slot: row.slot }}`);
  return null;
}
export interface FocusShelf {
  readonly rows: readonly FocusRow[];
  readonly status: FocusServer["status"] | "partial";
  readonly asOf: string | null;
}

export type FocusExpansion = Readonly<Record<FocusLane, boolean>>;
export const defaultFocusExpansion: FocusExpansion = {
  now: true,
  waiting: false,
  working: false,
};
export function focusShelfStatus(view: FocusView, lane: FocusLane, resolve: M = mSource) {
  const shelf = view.shelves[lane];
  switch (shelf.status) {
    case "loading":
    case "unauthorized":
      return null;
    case "partial":
      return resolve(msg("Partial"));
    case "offline":
      return resolve(msg("Offline"));
    case "stale":
      return shelf.asOf
        ? resolve(msg`as of ${{ time: focusTime(shelf.asOf) }}`)
        : resolve(msg("Offline"));
    case "live":
      return lane === "waiting" ? `(${shelf.rows.length})` : shelf.rows.length;
  }
}

export function visibleFocusRows(view: FocusView, lane: FocusLane, expanded: FocusExpansion) {
  const shelf = view.shelves[lane];
  if (
    !expanded[lane] ||
    shelf.status === "loading" ||
    shelf.status === "offline" ||
    shelf.status === "unauthorized"
  )
    return [];
  return shelf.rows;
}
export interface FocusRoster {
  readonly size: number;
  readonly filled: number;
  readonly emptySlots: number;
  /** Member keys in slot order. */
  readonly keys: ReadonlySet<string>;
  /** Live Factory work outside the lineup, benched or queued. */
  readonly offKeys: ReadonlySet<string>;
}
export function rosterHasOpenSlot(roster: FocusRoster) {
  return roster.filled < roster.size;
}
export interface FocusLineupHistoryRow extends Omit<
  FactoryLineupHistoryItem,
  "environmentId" | "threadId"
> {
  readonly factoryEnvironmentId: EnvironmentId;
  readonly environmentId?: EnvironmentId | null;
  readonly threadId?: ThreadId | null;
  readonly thread?: EnvironmentThreadShell;
}
export interface FocusView {
  readonly roster: FocusRoster;
  readonly watch: readonly CustomerWatchItem[];
  readonly watchHealth: WatchHealth | null;
  readonly shelves: Record<FocusLane, FocusShelf>;
  readonly settled: readonly EnvironmentThreadShell[];
  readonly empty: boolean;
  readonly signIn: readonly EnvironmentId[];
  readonly retry: readonly EnvironmentId[];
  readonly lineupHistory: readonly FocusLineupHistoryRow[];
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
  const task = findTaskLink(servers, thread)?.link;
  const watch = selectThreadWatch(servers, thread);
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

export function decisionSummary(item: FocusItem, resolve: M = mSource, hasDraft = false) {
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

const dependsOn: Record<FocusLane, readonly FocusSource[]> = {
  now: ["threads", "checkin"],
  waiting: ["threads", "checkin", "outgoing"],
  working: ["checkin", "outgoing", "threads"],
};
function sourceDegraded(server: FocusServer, source: FocusSource, hasLiveWorkflows: boolean) {
  const status = server.board?.sources[source].status;
  return (
    status !== "fresh" && !(source === "workflows" && status === "offline" && hasLiveWorkflows)
  );
}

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
  /** Started chats come before unstarted tasks, oldest first. */
  readonly tie: number;
}

/** Work that needs a person leads the Queue, then work already running. */
const stateOrder = { blocked: 0, working: 1, now: 2 } as const;

function compareImportance(a: RosterCandidate, b: RosterCandidate) {
  return (
    Number(b.queueTopAt !== "") - Number(a.queueTopAt !== "") ||
    b.queueTopAt.localeCompare(a.queueTopAt) ||
    stateOrder[a.state] - stateOrder[b.state] ||
    a.priority - b.priority ||
    b.unlocksCount - a.unlocksCount ||
    Number(b.coreLever) - Number(a.coreLever) ||
    Number(b.row.kind === "thread") - Number(a.row.kind === "thread") ||
    a.tie - b.tie
  );
}

/** Ranking only affects the Queue. Membership and slot order come from saved locks. */
function dealRoster(candidates: readonly RosterCandidate[], settings: FactoryRosterSettings) {
  const size = Math.min(
    MAX_FACTORY_ROSTER_SIZE,
    Math.max(MIN_FACTORY_ROSTER_SIZE, Math.trunc(settings.size)),
  );
  const byKey = new Map(candidates.map((candidate) => [candidate.row.rosterKey, candidate]));
  const members: RosterCandidate[] = [];
  for (const key of settings.locked) {
    const candidate = byKey.get(key);
    if (!candidate) continue;
    members.push(candidate);
    byKey.delete(key);
    if (members.length === size) break;
  }
  const taken = new Set(members);
  const off = candidates.filter((c) => !taken.has(c));
  return {
    members,
    off,
    roster: {
      size,
      filled: members.length,
      emptySlots: Math.max(0, size - members.length),
      keys: new Set(members.map((c) => c.row.rosterKey)),
      offKeys: new Set(off.map((c) => c.row.rosterKey)),
    } satisfies FocusRoster,
  };
}

const boardFactoryThreadIndexCache = new WeakMap<
  FactoryOpsStrip,
  { readonly localIds: ReadonlySet<ThreadId>; readonly scopedKeys: ReadonlySet<string> }
>();

function boardFactoryThreadIndex(board: FactoryOpsStrip) {
  let index = boardFactoryThreadIndexCache.get(board);
  if (index) return index;
  const localIds = new Set<ThreadId>(board.factoryThreadIds ?? []);
  const scopedKeys = new Set<string>();
  for (const threadId of localIds) {
    scopedKeys.add(scopedThreadKey({ environmentId: board.environmentId, threadId }));
  }
  for (const link of board.taskLinks ?? []) {
    if (link.domain !== "factory") continue;
    const linkEnv = taskLinkEnvironmentId(board, link);
    scopedKeys.add(scopedThreadKey({ environmentId: linkEnv, threadId: link.threadId }));
    if (linkEnv === board.environmentId) localIds.add(link.threadId);
  }
  index = { localIds, scopedKeys };
  boardFactoryThreadIndexCache.set(board, index);
  return index;
}

export function isFactoryThread(
  thread: Pick<EnvironmentThreadShell, "id" | "environmentId" | "isFactory">,
  servers?: readonly FocusServer[],
): boolean {
  if (thread.isFactory === true) return true;
  if (!servers) return false;
  const key = scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
  for (const { board, environmentId } of servers) {
    if (!board || board.environmentId !== environmentId) continue;
    const index = boardFactoryThreadIndex(board);
    if (environmentId === thread.environmentId && index.localIds.has(thread.id)) return true;
    if (index.scopedKeys.has(key)) return true;
  }
  return false;
}

export interface FactoryTaskEntry {
  readonly environmentId: EnvironmentId;
  readonly task: FactoryTaskSnapshot | FactoryGraphNode;
}

function* factorySnapshots(servers: readonly FocusServer[], preferred?: EnvironmentId | null) {
  for (const { board, environmentId, status } of orderServersForSharedTasks(servers, preferred)) {
    if ((status !== "live" && status !== "stale") || board?.environmentId !== environmentId)
      continue;
    const snapshot = board.board;
    if (!snapshot) continue;
    for (const bucket of [
      snapshot.needsYou,
      snapshot.emergencies,
      snapshot.running,
      snapshot.sleeping,
      snapshot.waitingRelease,
      snapshot.ready,
      snapshot.turnsWarnings,
    ]) {
      for (const task of bucket ?? []) yield { environmentId, task };
    }
  }
}

function factorySnapshotsById(servers: readonly FocusServer[], preferred?: EnvironmentId | null) {
  const byId = new Map<string, FactoryTaskSnapshot>();
  for (const { task } of factorySnapshots(servers, preferred)) {
    if (!byId.has(task.id)) byId.set(task.id, task);
  }
  return byId;
}

function unexpectedGate(
  snapshot: FactoryTaskSnapshot | undefined,
  task: BoardTaskLink | FocusTask | undefined,
  inLineup: boolean,
  stage?: FocusStage["stage"],
) {
  const autonomy = snapshot?.autonomy ?? (task && "autonomy" in task ? task.autonomy : undefined);
  // Legacy gates without a snapshot or an explicit human owner still need attention.
  if (!snapshot && autonomy !== "human") return !inLineup;
  return isUnexpectedlyBlockedTask({
    ...snapshot,
    state: snapshot?.state ?? "waiting_human",
    autonomy: autonomy ?? (task?.mode === "ship" ? "auto" : undefined),
    blockingDownstreamCount: snapshot?.blockingDownstreamCount ?? task?.unlocksCount,
    phase: task && "phase" in task ? task.phase : undefined,
    stage,
    inLineup,
  });
}

// The primary link moves when a new turn starts. Keep older chats addressable by their own
// environment and thread, using the same cached graph and board the sidebar already reads.
export function createFactoryTasksAtom(
  focusEnvironment: Pick<ReturnType<typeof createFocusEnvironmentAtoms>, "servers" | "graph">,
  defaultGraphEnvironmentAtom: Atom.Atom<EnvironmentId | null>,
) {
  return Atom.make((get) => {
    const servers = get(focusEnvironment.servers);
    const preferred = get(defaultGraphEnvironmentAtom);
    const byId = new Map<string, FactoryTaskEntry>();
    const byThread = new Map<string, FactoryTaskEntry>();
    for (const { environmentId, task } of factorySnapshots(servers, preferred)) {
      if (!byId.has(task.id)) byId.set(task.id, { environmentId, task });
    }
    if (preferred && supportsFocus(servers)) {
      const graph = AsyncResult.getOrElse(
        get(focusEnvironment.graph({ environmentId: preferred })),
        () => null,
      );
      if (graph) {
        for (const nodes of [graph.nodes, graph.completedNodes]) {
          for (const node of nodes) {
            if (node.domain === "personal") continue;
            const entry = byId.get(node.id);
            const task = node.factoryTask ?? node;
            if (
              !entry ||
              (typeof entry.task.revision === "number" &&
                typeof task.revision === "number" &&
                task.revision > entry.task.revision)
            ) {
              byId.set(node.id, { environmentId: preferred, task });
            } else if (task.turns && task.turns.length > (entry.task.turns?.length ?? 0)) {
              byId.set(node.id, { ...entry, task: { ...entry.task, turns: task.turns } });
            }
          }
        }
      }
    }
    for (const entry of byId.values()) {
      const remember = (ref: {
        environmentId: EnvironmentId | null;
        threadId: ThreadId | null;
      }) => {
        if (!ref.threadId) return;
        const key = scopedThreadKey({
          environmentId: ref.environmentId ?? entry.environmentId,
          threadId: ref.threadId,
        });
        if (ref === entry.task.activeAgent || !byThread.has(key)) byThread.set(key, entry);
      };
      if (entry.task.activeAgent) remember(entry.task.activeAgent);
      for (const turn of entry.task.turns ?? []) remember(turn);
    }
    return { byId, byThread };
  }).pipe(Atom.withLabel("factory-tasks"));
}

export type FactoryManagerCandidate = Pick<
  EnvironmentThreadShell,
  "id" | "environmentId" | "isFactory" | "lineage" | "archivedAt" | "deletedAt"
>;

export function canManageFactory(
  thread: FactoryManagerCandidate,
  rosterEnvId: EnvironmentId | null,
  servers: readonly FocusServer[],
  tasks: ReadonlyMap<string, FactoryTaskEntry>,
): boolean {
  return (
    thread.environmentId === rosterEnvId &&
    thread.archivedAt == null &&
    thread.deletedAt == null &&
    thread.lineage.relationshipToParent !== "subagent" &&
    thread.lineage.sideChat !== true &&
    !isFactoryThread(thread, servers) &&
    !tasks.has(scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id }))
  );
}

export function isFactoryManagerThread(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  managerThread: FactoryManagerThreadSetting | null | undefined,
): boolean {
  return (
    managerThread?.environmentId === ref.environmentId && managerThread.threadId === ref.threadId
  );
}

/** The threads outside the Factory, as the Chats list shows them. */
export function selectChatThreads<
  T extends Pick<EnvironmentThreadShell, "id" | "environmentId" | "isFactory">,
>(
  threads: readonly T[],
  servers: readonly FocusServer[],
  excludedThread?: FactoryManagerThreadSetting | null,
): readonly T[] {
  // Reuse per-board cached sets so repeated renders never rebuild multi-thousand-entry sets.
  const indexes: Array<ReturnType<typeof boardFactoryThreadIndex>> = [];
  for (const { board, environmentId } of servers) {
    if (!board || board.environmentId !== environmentId) continue;
    indexes.push(boardFactoryThreadIndex(board));
  }
  return threads.filter((thread) => {
    if (thread.isFactory === true) return false;
    if (
      isFactoryManagerThread(
        { environmentId: thread.environmentId, threadId: thread.id },
        excludedThread,
      )
    ) {
      return false;
    }
    if (indexes.length === 0) return true;
    const key = scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
    for (const index of indexes) {
      if (index.scopedKeys.has(key)) return false;
    }
    return true;
  });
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
        ...(task.autonomy ? { autonomy: task.autonomy } : {}),
        ...(task.lane !== undefined ? { lane: task.lane } : {}),
        ...(task.starterPrompt !== undefined ? { starterPrompt: task.starterPrompt } : {}),
        ...(task.runnable !== undefined ? { runnable: task.runnable } : {}),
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

export interface FocusScopedProject {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly isScratch?: true | undefined;
  readonly trackedFolders?: readonly { readonly path: string; readonly name: string }[] | undefined;
  readonly repositoryIdentity?:
    | {
        readonly canonicalKey: string;
        readonly displayName?: string | undefined;
        readonly rootPath?: string | undefined;
        readonly owner?: string | undefined;
        readonly name?: string | undefined;
        readonly origin?:
          | {
              readonly canonicalKey: string;
              readonly displayName?: string | undefined;
            }
          | undefined;
      }
    | null
    | undefined;
}

function normalizeScopePath(value: string) {
  return value.trim().replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function normalizeScopeRepo(value: string) {
  let token = value.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  if (token.startsWith("git@")) {
    const colon = token.indexOf(":");
    if (colon > 4) token = `${token.slice(4, colon)}/${token.slice(colon + 1)}`;
  } else {
    token = token.replace(/^[a-z]+:\/\//i, "").replace(/^[^/@]+@/, "");
  }
  return token
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "")
    .toLowerCase();
}

function projectRepoIdentifiers(identity: NonNullable<FocusScopedProject["repositoryIdentity"]>) {
  const exact = new Set<string>();
  const shortNames = new Set<string>();
  const addRef = (ref: {
    readonly canonicalKey?: string | undefined;
    readonly displayName?: string | undefined;
    readonly owner?: string | undefined;
    readonly name?: string | undefined;
  }) => {
    for (const raw of [ref.canonicalKey, ref.displayName]) {
      if (!raw) continue;
      const norm = normalizeScopeRepo(raw);
      if (!norm) continue;
      exact.add(norm);
      const parts = norm.split("/").filter(Boolean);
      if (parts.length >= 3 && parts[0]?.includes(".")) {
        exact.add(parts.slice(1).join("/"));
      }
      const last = parts.at(-1);
      if (last) shortNames.add(last);
    }
    if (ref.owner && ref.name) exact.add(`${ref.owner.trim()}/${ref.name.trim()}`.toLowerCase());
    if (ref.name) shortNames.add(ref.name.trim().toLowerCase());
  };
  addRef(identity);
  if (identity.origin) addRef(identity.origin);
  return { exact, shortNames };
}

function taskMatchesScopedProject(rawProject: string, project: FocusScopedProject): boolean {
  const raw = rawProject.trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (project.id.toLowerCase() === lower || project.title.trim().toLowerCase() === lower) {
    return true;
  }
  const normalizedPath = normalizeScopePath(raw);
  const pathCandidates = [
    project.workspaceRoot,
    project.repositoryIdentity?.rootPath,
    ...(project.trackedFolders?.map((folder) => folder.path) ?? []),
  ];
  const isRelativeName = !raw.startsWith("/") && !/^[a-zA-Z]:[\\/]/.test(raw);
  for (const candidate of pathCandidates) {
    if (!candidate) continue;
    const norm = normalizeScopePath(candidate);
    if (norm === normalizedPath) return true;
    if (isRelativeName && norm.endsWith("/" + normalizedPath)) return true;
  }
  if (project.trackedFolders?.some((folder) => folder.name.trim().toLowerCase() === lower)) {
    return true;
  }
  const repoToken = normalizeScopeRepo(raw);
  if (!repoToken) return false;
  const hasSlash = repoToken.includes("/");
  if (project.repositoryIdentity) {
    const { exact, shortNames } = projectRepoIdentifiers(project.repositoryIdentity);
    return exact.has(repoToken) || (!hasSlash && shortNames.has(repoToken));
  }
  return false;
}

export function selectFocus(input: {
  readonly servers: readonly FocusServer[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly allThreads?: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys?: ReadonlySet<string> | null;
  readonly projects?: readonly FocusScopedProject[] | null;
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
  const factoryTaskById = factorySnapshotsById(servers, input.preferredEnvironmentId);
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
  const representedThreadNodeIds = new Set<string>();
  for (const s of input.servers) {
    const { board, environmentId } = s;
    if (!board || board.environmentId !== environmentId) continue;
    for (const link of board.taskLinks ?? []) {
      linkedNodeIds.add(link.nodeId);
      if (link.primary === false) continue;
      const key = scopedThreadKey({
        environmentId: taskLinkEnvironmentId(board, link),
        threadId: link.threadId,
      });
      // Known threads own the seat even when settled, archived or deleted.
      if (known.has(key) || listed.has(key)) representedThreadNodeIds.add(link.nodeId);
    }
  }
  const shipping = new Set<string>();
  const reviewRequests = new Set<string>();
  const boardIndexes = servers.flatMap(({ board, environmentId }) =>
    board && board.environmentId === environmentId
      ? [{ board, index: boardFactoryThreadIndex(board) }]
      : [],
  );
  const permitted = (t: EnvironmentThreadShell) => {
    if (t.archivedAt || t.deletedAt) return false;
    if (input.environmentId && t.environmentId !== input.environmentId) return false;
    if (t.isFactory === true) return true;
    const key = keyOf(t);
    for (const { index } of boardIndexes) {
      if (index.scopedKeys.has(key)) return true;
    }
    return false;
  };
  // Project filters only affect the shelves, preserving slot order across projects.
  const scopedProjects =
    input.scopedProjectKeys && input.projects
      ? input.projects.filter((project) =>
          input.scopedProjectKeys!.has(
            scopedProjectKey({ environmentId: project.environmentId, projectId: project.id }),
          ),
        )
      : [];
  const threadInScope = (thread: EnvironmentThreadShell) =>
    !input.scopedProjectKeys || input.scopedProjectKeys.has(scopedProjectKey(thread));
  const taskInScope = (row: FocusTaskRow) => {
    if (!input.scopedProjectKeys) return true;
    if (input.scopedProjectKeys.size === 0) return false;
    const refs = [row.project, factoryTaskById.get(row.nodeId)?.repo]
      .map((value) => value?.trim())
      .filter((value): value is string => Boolean(value));
    if (refs.length === 0) return scopedProjects.some((project) => project.isScratch === true);
    for (const raw of refs) {
      if (
        input.scopedProjectKeys.has(raw) ||
        input.scopedProjectKeys.has(`${row.environmentId}:${raw}`) ||
        scopedProjects.some((project) => taskMatchesScopedProject(raw, project))
      ) {
        return true;
      }
    }
    return false;
  };
  const inScope = (row: FocusRow) =>
    row.kind === "thread" ? threadInScope(row.thread) : taskInScope(row);
  // Leave out `lane` when a missing thread does not make a shelf partial.
  const admit = (key: string, lane?: FocusLane) => {
    const t = known.get(key);
    if (!t || t.deletedAt || t.archivedAt) {
      if (lane) missing.add(lane);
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
        !isIncidentClosed(i) &&
        (!i.environmentId || i.environmentId === environmentId)
      )
        incidents.add(scopedThreadKey({ environmentId, threadId: i.threadId }));
    for (const t of board.taskLinks ?? []) {
      const linkEnv = taskLinkEnvironmentId(board, t);
      if (input.environmentId && linkEnv !== input.environmentId) continue;
      const key = scopedThreadKey({ environmentId: linkEnv, threadId: t.threadId });
      if (!tasks.has(key) || linkEnv === environmentId) tasks.set(key, t);
      // Completed links may only be present in the older, settled shell pages.
      if (t.phase === "completed") {
        const thread = known.get(key);
        if (thread && permitted(thread)) listed.set(key, thread);
      } else if (t.queueTopAt || t.domain === "factory") {
        // Cross-machine threads may live on a computer not connected here; admit without false partial banners.
        if (linkEnv === environmentId || known.has(key)) admit(key);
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
      if (
        item.incidentId &&
        board.incidents.some((i) => i.id === item.incidentId && !isIncidentClosed(i))
      ) {
        incidents.add(key);
        continue;
      }
      if (!itemIsFresh(s, item)) continue;
      if (item.kind === "review_budget" && item.options.length) {
        if (admit(key)) reviewRequests.add(key);
        continue;
      }
      if (
        !(
          item.kind === "needs_human" &&
          (item.source === "threads" || item.id.startsWith("factory:"))
        ) &&
        !(item.kind === "decision" && item.options.length > 0)
      )
        continue;
      const prior = walls.get(key);
      if (admit(key) && (!prior || prior.id.startsWith("factory:"))) walls.set(key, item);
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
  const defaultRoster =
    input.roster ??
    boardRoster(
      DEFAULT_FACTORY_ROSTER_SETTINGS,
      factoryRosterServer(servers, input.preferredEnvironmentId ?? input.environmentId ?? null)
        ?.board,
    );
  const rosterSettings = resolveFactoryRoster(defaultRoster, servers);
  const lockedKeys = new Set(rosterSettings.locked);
  const pinnedKeys = new Set(rosterSettings.queuePinned ?? []);
  for (const key of lockedKeys) {
    if (!key.startsWith("thread:")) continue;
    const scoped = key.slice("thread:".length);
    const thread = known.get(scoped);
    if (thread && permitted(thread)) listed.set(scoped, thread);
  }
  const now = Date.parse(input.now);
  const candidates: RosterCandidate[] = [];
  const emittedThreadNodeIds = new Set<string>();
  const settled: EnvironmentThreadShell[] = [];
  for (const [key, thread] of listed) {
    if (!permitted(thread) || incidents.has(key)) continue;
    const task = tasks.get(key);
    const wall = walls.get(key);
    const factoryWall = wall?.id.startsWith("factory:")
      ? wall.id.slice("factory:".length)
      : undefined;
    const rosterKey =
      !task && factoryWall ? taskRosterKey(factoryWall) : linkedRosterKey(thread, task);
    const explicitlyLocked = lockedKeys.has(rosterKey);
    const explicitlyPinned = pinnedKeys.has(rosterKey);
    const status = resolveThreadListStatus(thread);
    const autonomous = hasBackgroundWork(thread);
    const active = status === "working" || status === "preparing" || autonomous;
    const nodeId = factoryWall ?? (task?.primary === false ? undefined : task?.nodeId);
    const snapshot = nodeId ? factoryTaskById.get(nodeId) : undefined;
    const factoryWait = !!factoryWall || snapshot?.state === "waiting_human";
    const prompt = status === "approval" || status === "input" || status === "request";
    const explicit = wall?.kind === "needs_human" || factoryWait;
    const human = !!wall || prompt || factoryWait;
    // Task links cover only recent completions. A thread can outlive its link or resume work.
    const finished = !active && !human;
    const taskCompleted = finished && task?.phase === "completed" && task.domain !== "personal";
    const threadSettled = thread.settledOverride === "settled" || !!thread.settledAt;
    if (
      !explicitlyLocked &&
      !(explicitlyPinned && !taskCompleted) &&
      (taskCompleted || (finished && threadSettled))
    ) {
      if (threadInScope(thread)) settled.push(thread);
      continue;
    }
    if (
      !explicit &&
      !explicitlyLocked &&
      !explicitlyPinned &&
      effectiveSnoozed(thread, { now: input.now })
    )
      continue;
    const state = byEnvironment.get(thread.environmentId);
    const slot = slots.get(key);
    const wait = waits.get(key);
    const run = thread.latestRun;
    const priority = focusPriority(task?.priority);
    const errand = task ? task.errand : thread.source.tags?.includes("errand");
    const cached = reviews.get(key);
    const record = stages.get(key);
    const stage = record?.stage;
    const planned =
      factoryWait &&
      !explicitlyLocked &&
      !prompt &&
      (!wall || !!factoryWall) &&
      !unexpectedGate(snapshot, task, explicitlyLocked, stage);
    const workflow = thread.id.startsWith("workflow:") || !!thread.workflowRun;
    if (
      workflow &&
      !explicitlyLocked &&
      !explicitlyPinned &&
      !stage &&
      !task &&
      !slot &&
      wait?.source !== "checkin" &&
      !human
    )
      continue;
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
      ? planned || explicitlyLocked
        ? "now"
        : "blocked"
      : background || (active && !quickPlan)
        ? "working"
        : ready
          ? "now"
          : commitment && (plan || !wait)
            ? "now"
            : wait
              ? "working"
              : !workflow || openFactoryTask || explicitlyLocked
                ? "now"
                : null;
    if (!phase) continue;
    const badgeKind: FocusBadgeKind | undefined = planned
      ? "planned"
      : human
        ? status === "approval"
          ? "approval"
          : "needs_you"
        : phase === "now"
          ? ready
            ? "review"
            : "plan"
          : undefined;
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
      ...(wall && !planned ? { wall: wall.kind } : {}),
      ...(stage ? { stage } : {}),
      ...(queueTopAt ? { queueTopAt } : {}),
      ...(phase === "working" && (wait || stage === "waiting") ? { externalWait: true } : {}),
      ...(!planned && stage === "waiting" && record?.waitingOn
        ? { waitingOn: record.waitingOn }
        : {}),
      ...(overview ? { overview } : {}),
    };
    if (nodeId && task?.primary !== false) {
      representedThreadNodeIds.add(nodeId);
      emittedThreadNodeIds.add(nodeId);
    }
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
    const hasThreadCandidate = (nodeId: string, rosterKey: string, gated = false) =>
      gated || (pinnedKeys.has(rosterKey) && !lockedKeys.has(rosterKey))
        ? emittedThreadNodeIds.has(nodeId)
        : representedThreadNodeIds.has(nodeId);
    for (const s of orderServersForSharedTasks(servers, input.preferredEnvironmentId)) {
      const { board, environmentId } = s;
      if (!board || board.environmentId !== environmentId) continue;
      const gates = new Set(s.status === "live" ? board.gatedTasks : undefined);
      for (const task of [...gates, ...(board.readyTasks ?? [])]) {
        if (task.domain === "personal") continue;
        const rosterKey = taskRosterKey(task.nodeId);
        const fromGate = gates.has(task);
        if (seenTasks.has(task.nodeId) || hasThreadCandidate(task.nodeId, rosterKey, fromGate))
          continue;
        if (
          linkedNodeIds.has(task.nodeId) &&
          !fromGate &&
          !lockedKeys.has(rosterKey) &&
          !pinnedKeys.has(rosterKey)
        )
          continue;
        seenTasks.add(task.nodeId);
        const snapshot = factoryTaskById.get(task.nodeId);
        const gated = gates.has(task) || snapshot?.state === "waiting_human";
        const blocked = gated && unexpectedGate(snapshot, task, lockedKeys.has(rosterKey));
        const planned = gated && !blocked && !lockedKeys.has(rosterKey);
        const priority = focusPriority(task.priority);
        const row: FocusTaskRow = {
          kind: "task",
          badgeKind: planned
            ? "planned"
            : gated
              ? "needs_you"
              : task.autonomy === "auto"
                ? "queued"
                : "start",
          ...(task.kind ? { taskKind: task.kind } : {}),
          domain: task.domain ?? "factory",
          ...(task.autonomy ? { autonomy: task.autonomy } : {}),
          ...(task.lane !== undefined ? { lane: task.lane } : {}),
          ...(task.starterPrompt !== undefined ? { starterPrompt: task.starterPrompt } : {}),
          ...(task.runnable !== undefined ? { runnable: task.runnable } : {}),
          ...(task.parked ? { parked: true } : {}),
          environmentId,
          nodeId: task.nodeId,
          rosterKey,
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
          state: blocked ? "blocked" : "now",
          queueTopAt: task.queueTopAt ?? "",
          priority: priority ? priorities.indexOf(priority) : priorities.length,
          unlocksCount: task.unlocksCount,
          coreLever: task.coreLever ?? false,
          tie: -(Date.parse(task.updatedAt) || 0),
        });
      }
      // Pinned non-terminal Factory tasks and live waiting_human tasks from GET /v1/board
      // enter Queue when no usable primary thread was emitted (e.g. missing/archived link).
      const boardNeedsYou = new Set(s.status === "live" ? board.board?.needsYou : undefined);
      const boardPinnedCandidates = [
        ...(board.board?.needsYou ?? []),
        ...(board.board?.running ?? []),
        ...(board.board?.sleeping ?? []),
        ...(board.board?.waitingRelease ?? []),
        ...(board.board?.ready ?? []),
      ];
      for (const task of boardPinnedCandidates) {
        if (task.state === "done" || task.state === "trashed" || task.isEmergency) continue;
        const rosterKey = taskRosterKey(task.id);
        const liveNeed = boardNeedsYou.has(task);
        if (!liveNeed && !pinnedKeys.has(rosterKey) && !lockedKeys.has(rosterKey)) continue;
        if (seenTasks.has(task.id) || hasThreadCandidate(task.id, rosterKey, liveNeed)) continue;
        seenTasks.add(task.id);
        const waitingHuman = task.state === "waiting_human";
        const blocked = waitingHuman && unexpectedGate(task, undefined, lockedKeys.has(rosterKey));
        const planned = waitingHuman && !blocked && !lockedKeys.has(rosterKey);
        const priority = focusPriority(task.priority);
        const row: FocusTaskRow = {
          kind: "task",
          badgeKind: planned
            ? "planned"
            : waitingHuman
              ? "needs_you"
              : task.autoStart ||
                  task.state === "running" ||
                  task.state === "sleeping" ||
                  task.state === "waiting_release"
                ? "queued"
                : "start",
          taskKind: "task",
          domain: "factory",
          ...(task.autonomy ? { autonomy: task.autonomy } : {}),
          starterPrompt: task.brief ?? null,
          runnable: task.state === "ready",
          ...(task.state === "parked" ? { parked: true } : {}),
          environmentId,
          nodeId: task.id,
          rosterKey,
          inRoster: false,
          title: task.title,
          ...(priority ? { priority } : {}),
          unlocksCount: 0,
          mode: task.autoStart ? "ship" : "probe",
          starterReady: Boolean(task.brief?.trim()),
          project: task.repo ?? null,
          deadlineAt: null,
          updatedAt: board.updatedAt,
          revision: task.revision ?? null,
          receded: s.status !== "live",
        };
        candidates.push({
          row,
          state: blocked ? "blocked" : "now",
          queueTopAt: "",
          priority: priority ? priorities.indexOf(priority) : priorities.length,
          unlocksCount: 0,
          coreLever: false,
          tie: -(Date.parse(board.updatedAt) || 0),
        });
      }
    }
  }
  const dealt = dealRoster(candidates, rosterSettings);
  const historyByNode = new Map<string, FocusLineupHistoryRow>();
  const historyTimestamp = (values: readonly (string | undefined | null)[]) =>
    [...values]
      .filter((value): value is string => !!value)
      .sort((a, b) => (Date.parse(b) || 0) - (Date.parse(a) || 0))[0];
  for (const server of input.servers) {
    if (input.environmentId && server.environmentId !== input.environmentId) continue;
    for (const item of server.board?.lineupHistory ?? []) {
      const environmentId = item.environmentId ?? server.environmentId;
      if (input.environmentId && environmentId !== input.environmentId) continue;
      if (lockedKeys.has(taskRosterKey(item.nodeId))) continue;
      const thread = item.threadId
        ? known.get(
            scopedThreadKey({
              environmentId,
              threadId: item.threadId,
            }),
          )
        : undefined;
      const lastActivityAt =
        historyTimestamp([
          item.lastActivityAt,
          thread?.latestRun?.completedAt,
          thread?.updatedAt,
        ]) ?? item.lastActivityAt;
      const next: FocusLineupHistoryRow = {
        ...item,
        factoryEnvironmentId: server.environmentId,
        environmentId,
        ...(thread ? { thread } : {}),
        lastActivityAt,
      };
      const prior = historyByNode.get(item.nodeId);
      if (
        !prior ||
        (Date.parse(next.lastActivityAt) || 0) > (Date.parse(prior.lastActivityAt) || 0)
      )
        historyByNode.set(item.nodeId, next);
    }
  }
  const lineupHistory = [...historyByNode.values()].sort(
    (a, b) =>
      (Date.parse(b.lastActivityAt) || 0) - (Date.parse(a.lastActivityAt) || 0) ||
      a.nodeId.localeCompare(b.nodeId),
  );
  // Task links carry phase but no completion timestamp. Prefer settlement or the last finished run.
  const finishedAt = (thread: EnvironmentThreadShell) =>
    Date.parse(thread.settledAt ?? thread.latestRun?.completedAt ?? thread.updatedAt);
  settled.sort((a, b) => finishedAt(b) - finishedAt(a));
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
      if (row.lineupState === "agent_busy") delete row.badgeKind;
      else if (
        row.lineupState === "your_turn" &&
        row.badgeKind !== "review" &&
        row.thread.latestRun?.status === "completed"
      ) {
        const plan = row.stage === "plan" || planning.has(key) || tasks.get(key)?.planReady;
        row.badgeKind = plan ? "plan" : "your_turn";
      }
    }
    lineup.push(row);
  });
  const attentionKey = (row: FocusRow) => {
    const task = row.kind === "thread" && tasks.get(keyOf(row.thread));
    return task ? taskRosterKey(task.nodeId) : row.rosterKey;
  };
  const pins = new Map(rosterSettings.queuePinned?.map((key, index) => [key, index]));
  const pinRank = (row: FocusRow) => pins.get(row.rosterKey) ?? pins.size;
  const primaryRank = (row: FocusRow) => Number(row.rosterKey !== attentionKey(row));
  const represented = new Set([
    ...dealt.members.map(({ row }) => attentionKey(row)),
    ...dealt.off
      .filter(({ row, state }) => state === "blocked" && inScope(row) && pins.has(row.rosterKey))
      .map(({ row }) => attentionKey(row)),
  ]);
  // Prefer task-backed candidates over secondary chats before deduplicating on task attention.
  const queued: RosterCandidate[] = [];
  for (const candidate of [...dealt.off].sort(
    (a, b) =>
      pinRank(a.row) - pinRank(b.row) ||
      primaryRank(a.row) - primaryRank(b.row) ||
      compareImportance(a, b),
  )) {
    const { row, state } = candidate;
    if (!inScope(row)) continue;
    if (state === "blocked" && !pins.has(row.rosterKey)) {
      // A task's side chats ask for the same attention, so only one of them is listed.
      const key = attentionKey(row);
      if (represented.has(key)) continue;
      represented.add(key);
    }
    queued.push(candidate);
  }
  // Queue order never displaces a current member. Check-In promotions lead the automatic order.
  const queue = queued
    .sort((a, b) => pinRank(a.row) - pinRank(b.row) || compareImportance(a, b))
    .map(({ row }) =>
      pins.has(row.rosterKey) || row.queueTopAt ? { ...row, queuePinned: true } : row,
    );
  const rows: Record<FocusLane, readonly FocusRow[]> = {
    now: lineup,
    waiting: queue,
    working: [],
  };
  if (missing.has("working")) missing.add("waiting");
  const asOf = servers.flatMap((s) => (s.board ? [s.board.updatedAt] : [])).sort()[0] ?? null;
  const hasLiveWorkflows = servers.some(
    (s) => s.status === "live" && s.board?.sources.workflows.status === "fresh",
  );
  const shelf = (lane: FocusLane): FocusShelf => ({
    rows: rows[lane],
    status: shelfStatus(servers, lane, missing.has(lane)),
    asOf,
  });
  const shelves = {
    now: shelf("now"),
    waiting: shelf("waiting"),
    working: shelf("working"),
  };
  return {
    roster: dealt.roster,
    watch,
    watchHealth: selectWatchHealth(servers),
    shelves,
    settled,
    empty:
      !watch.length &&
      focusLanes.every((lane) => !rows[lane].length && shelves[lane].status === "live"),
    signIn: servers.filter((s) => s.status === "unauthorized").map((s) => s.environmentId),
    retry: servers
      .filter(
        (s) =>
          s.status === "offline" ||
          s.status === "stale" ||
          (s.board && FocusSource.literals.some((key) => sourceDegraded(s, key, hasLiveWorkflows))),
      )
      .map((s) => s.environmentId),
    lineupHistory,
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
export function focusCountdown(deadlineAt: string | null, now: string, resolve: M = mSource) {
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
    const factoryTaskById = factorySnapshotsById(servers);
    for (const server of servers) {
      const { environmentId, board } = server;
      if (!board || server.status !== "live" || board.sources.threads.status !== "fresh") continue;
      const before = prior.get(environmentId);
      const next = new Set<string>();
      for (const item of board.needsYou) {
        if (
          (item.source !== "threads" && !item.id.startsWith("factory:")) ||
          item.kind !== "needs_human" ||
          !itemIsFresh(server, item) ||
          board.incidents.some((i) => i.threadId === item.threadId)
        )
          continue;
        if (item.id.startsWith("factory:")) {
          const nodeId = item.id.slice("factory:".length);
          const snapshot = factoryTaskById.get(nodeId);
          if (snapshot && !board.factoryBoard?.lineup.includes(nodeId)) {
            const link = board.taskLinks?.find(
              (task) => task.nodeId === nodeId && task.threadId === item.threadId,
            );
            const stage = board.stages?.find((row) => row.threadId === item.threadId)?.stage;
            if (!unexpectedGate(snapshot, link, false, stage)) continue;
          }
        }
        next.add(item.id);
        if (before && !before.has(item.id)) entered.push(item);
      }
      prior.set(environmentId, next);
    }
    return entered;
  };
}
