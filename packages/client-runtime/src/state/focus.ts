import type {
  EnvironmentId,
  FactoryOpsStrip,
  FocusItem,
  FocusSlot,
  FocusSource,
  ThreadId,
} from "@t3tools/contracts";
import { mFallback, msg, type M } from "gt-i18n";
import { scopedProjectKey, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed, isIndefiniteSnooze } from "./threadSettled.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

export type FocusLane = "needs" | "now" | "waiting";
export const focusLanes = ["needs", "now", "waiting"] as const;
export type FocusMode = "focus" | "all";
export interface FocusServer {
  readonly environmentId: EnvironmentId;
  readonly board: FactoryOpsStrip | null;
  readonly status: "loading" | "live" | "stale" | "offline" | "unauthorized";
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
export interface FocusRow {
  readonly rank: number;
  readonly thread: EnvironmentThreadShell;
  readonly deadlineAt: string | null;
  readonly receded: boolean;
}
export interface FocusShelf {
  readonly rows: readonly FocusRow[];
  readonly status: FocusServer["status"] | "partial";
  readonly asOf: string | null;
  readonly over: number;
}
export type FocusExpansion = Readonly<Record<FocusLane, boolean>>;
export const defaultFocusExpansion: FocusExpansion = { needs: true, now: true, waiting: false };
export function visibleFocusRows(view: FocusView, lane: FocusLane, expanded: FocusExpansion) {
  const shelf = view.shelves[lane];
  return expanded[lane] &&
    shelf.status !== "loading" &&
    shelf.status !== "offline" &&
    shelf.status !== "unauthorized"
    ? shelf.rows
    : [];
}
export interface FocusView {
  readonly shelves: Record<FocusLane, FocusShelf>;
  readonly empty: boolean;
  readonly signIn: readonly EnvironmentId[];
  readonly retry: readonly EnvironmentId[];
}

export function itemIsFresh(server: FocusServer, item: FocusItem | FocusSlot) {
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
    server?.board?.needsYou
      .filter((item) => item.threadId === threadId && item.environmentId === environmentId)
      .map((item) => ({ item, fresh: itemIsFresh(server, item) })) ?? []
  );
}

function attentionRank(item: FocusItem, now: number) {
  if (item.kind === "incident") return 0;
  if (item.kind === "deadline" || (item.deadlineAt && Date.parse(item.deadlineAt) <= now)) return 1;
  if (item.kind === "needs_human" || item.kind === "indeterminate") return 2;
  return 4;
}
const dependsOn: Record<FocusLane, readonly FocusSource[]> = {
  needs: ["pager", "checkin", "handoffs", "workflows", "threads", "outgoing"],
  now: ["checkin"],
  waiting: ["checkin", "outgoing", "threads"],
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

/** Use the native thread order to break ties. A thread belongs to its most
 * urgent shelf once, even if it has a slot, a deadline and several requests. */
export function selectFocus(input: {
  readonly servers: readonly FocusServer[];
  readonly threads: readonly EnvironmentThreadShell[];
  /** All permitted shells, including children folded into their parents in All. */
  readonly allThreads?: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys?: ReadonlySet<string> | null;
  readonly environmentId?: EnvironmentId | null;
  readonly now: string;
}): FocusView {
  const { threads } = input;
  const servers = input.environmentId
    ? input.servers.filter((server) => server.environmentId === input.environmentId)
    : input.servers;
  const now = Date.parse(input.now);
  const keyOf = (thread: EnvironmentThreadShell) =>
    scopedThreadKey({ environmentId: thread.environmentId, threadId: thread.id });
  const known = new Map((input.allThreads ?? threads).map((thread) => [keyOf(thread), thread]));
  const listed = new Map(threads.map((thread) => [keyOf(thread), thread]));
  const missing = new Set<FocusLane>();
  const byEnvironment = new Map(servers.map((s) => [s.environmentId, s]));
  const byThread = new Map<string, { rank: number; deadlineAt: string | null; receded: boolean }>();
  const activeCounts = new Map<EnvironmentId, number>();
  const rows: Record<FocusLane, FocusRow[]> = {
    needs: [],
    now: [],
    waiting: [],
  };
  for (const server of servers) {
    const board = server.board;
    if (!board || board.environmentId !== server.environmentId) continue;
    for (const item of [...board.needsYou, ...board.activeSlots.items]) {
      const key = scopedThreadKey(item);
      const linked = known.get(key);
      if ("staleEvidence" in item && item.staleEvidence) missing.add("needs");
      const overdue = item.deadlineAt !== null && Date.parse(item.deadlineAt) <= now;
      const rank =
        "lane" in item ? (overdue ? 1 : item.lane === "waiting" ? 5 : 6) : attentionRank(item, now);
      if (
        item.environmentId !== server.environmentId ||
        !linked ||
        linked.deletedAt ||
        linked.archivedAt
      ) {
        missing.add(rank < 5 ? "needs" : rank === 5 ? "waiting" : "now");
        continue;
      }
      // A direct request must open the child that raised it. Its parent can
      // still carry other requests. Never widen the user's project scope.
      if (rank < 5 && !listed.has(key)) listed.set(key, linked);
      const prior = byThread.get(key);
      if (
        !prior ||
        prior.rank > rank ||
        (rank === prior.rank &&
          item.deadlineAt &&
          (!prior.deadlineAt || item.deadlineAt < prior.deadlineAt))
      ) {
        byThread.set(key, {
          rank,
          deadlineAt: item.deadlineAt,
          receded: !itemIsFresh(server, item),
        });
      }
    }
  }
  for (const [key, thread] of listed) {
    if (
      thread.archivedAt ||
      thread.deletedAt ||
      (input.environmentId && input.environmentId !== thread.environmentId) ||
      (input.scopedProjectKeys && !input.scopedProjectKeys.has(scopedProjectKey(thread)))
    )
      continue;
    const match = byThread.get(key);
    const status = resolveThreadListStatus(thread);
    const snoozed = effectiveSnoozed(thread, { now: input.now });
    const nativeRank =
      status === "approval" || status === "input" || status === "request"
        ? 3
        : thread.blockedOnThreadWait || snoozed
          ? 5
          : status === "working" || status === "preparing"
            ? 6
            : Infinity;
    const rank = Math.min(match?.rank ?? Infinity, nativeRank);
    if (!Number.isFinite(rank)) continue;
    const lane = rank < 5 ? "needs" : rank === 5 ? "waiting" : "now";
    const state = byEnvironment.get(thread.environmentId);
    const deadlineAt =
      match?.deadlineAt ??
      (snoozed && thread.snoozedUntil && !isIndefiniteSnooze(thread.snoozedUntil)
        ? thread.snoozedUntil
        : null);
    rows[lane].push({
      thread,
      rank,
      deadlineAt,
      receded: match?.receded ?? (!!state && state.status !== "live"),
    });
    if (lane === "now")
      activeCounts.set(thread.environmentId, (activeCounts.get(thread.environmentId) ?? 0) + 1);
  }
  rows.needs.sort((a, b) => a.rank - b.rank);
  rows.waiting.sort((a, b) => (a.deadlineAt ?? "~").localeCompare(b.deadlineAt ?? "~"));
  const asOf = servers.flatMap((s) => (s.board ? [s.board.updatedAt] : [])).sort()[0] ?? null;
  const over = servers.reduce((total, server) => {
    const cap = server.board?.activeSlots.cap;
    return (
      total + (cap == null ? 0 : Math.max(0, (activeCounts.get(server.environmentId) ?? 0) - cap))
    );
  }, 0);
  const shelf = (lane: FocusLane): FocusShelf => ({
    rows: rows[lane],
    status: shelfStatus(servers, lane, missing.has(lane)),
    asOf,
    over: lane === "now" ? over : 0,
  });
  const shelves = { needs: shelf("needs"), now: shelf("now"), waiting: shelf("waiting") };
  return {
    shelves,
    empty: focusLanes.every((lane) => !rows[lane].length && shelves[lane].status === "live"),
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

/** A refresh, remount, scope change or reconnect is not a new interrupt. */
export function createFocusInterruptTracker() {
  const prior = new Map<string, Set<string>>();
  return (servers: readonly FocusServer[]) => {
    const entered: FocusItem[] = [];
    for (const server of servers) {
      if (!server.board || server.status !== "live") continue;
      for (const source of ["pager", "threads"] as const) {
        if (server.board.sources[source].status !== "fresh") continue;
        const key = server.environmentId + ":" + source;
        const before = prior.get(key);
        const next = new Set<string>();
        for (const item of server.board.needsYou) {
          if (item.source !== source || (item.kind !== "incident" && item.kind !== "needs_human"))
            continue;
          next.add(item.id);
          if (before && !before.has(item.id)) entered.push(item);
        }
        prior.set(key, next);
      }
    }
    return entered;
  };
}
