import {
  incidentPhase,
  incidentVerdict,
  type FocusIncident,
  type FocusItem,
  type IncidentPhase,
} from "@t3tools/contracts/factory";
import { type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { mSource, msg, part, plural, type M } from "gt-i18n";
import { itemIsFresh, type FocusServer } from "./focusServer.ts";

export interface CustomerWatchItem {
  readonly incident: FocusIncident;
  readonly verdict: NonNullable<FocusIncident["verdict"]>;
  readonly phase: IncidentPhase;
  /** A fresh request on this incident that waits for a person's judgment. */
  readonly decision: FocusItem | null;
  /** Each confirmed change has its own independently authorized Undo. */
  readonly undos: readonly FocusItem[];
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

export function watchPhaseLabel(phase: IncidentPhase, resolve: M = mSource) {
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
  resolve: M = mSource,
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

export function watchFixStatusLabel(status: string, resolve: M = mSource) {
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
function watchDuration(milliseconds: number, precise: boolean, resolve: M = mSource) {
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
  resolve: M = mSource,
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
export function watchClock(milliseconds: number, resolve: M = mSource) {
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

export function watchHealthLabel(health: WatchHealth, resolve: M = mSource) {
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

const severity = { red: 0, amber: 1, green: 2 };
const undoPrefix = "mitigation:";
function isActiveWatchItem(item: CustomerWatchItem) {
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

export function selectThreadWatch(servers: readonly FocusServer[], thread: ScopedThreadRef) {
  const { environmentId, threadId } = thread;
  const server = servers.find((s) => s.environmentId === environmentId);
  const board = server?.board;
  if (server?.status !== "live" || board?.sources.pager.status !== "fresh") return undefined;
  const linked = (i: FocusIncident) => i.threadId === threadId && i.environmentId === environmentId;
  return board.incidents.find(linked) ?? board.customerWatchHistory?.find(linked);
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
        undos:
          stale || closed
            ? []
            : incident.mitigations.flatMap((m) => {
                const undo = m.revertible && undos.get(undoPrefix + m.id);
                return undo && undo.incidentId === incident.id ? [undo] : [];
              }),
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

/** How far to trust the board: read just now, still connecting, or the last known state. */
export type WatchFreshness = "live" | "loading" | "stale";

export interface WatchBoard {
  /** Every listed incident, closed ones of the last day included, in response order. */
  readonly history: readonly CustomerWatchItem[];
  readonly active: readonly CustomerWatchItem[];
  readonly groups: Readonly<Record<IncidentPhase, readonly CustomerWatchItem[]>>;
  readonly coverage: WatchHealth | null;
  /** The coverage while a detector is blind, or null. */
  readonly health: WatchHealth | null;
  readonly degradedDetectors: readonly string[];
  readonly freshness: WatchFreshness;
  /** A server has not answered yet, even while another is already live. */
  readonly loading: boolean;
  /** Incidents in each phase, and all that are not closed as `open`. */
  readonly counts: Readonly<Record<"open" | IncidentPhase, number>>;
}

function watchBoard(servers: readonly FocusServer[]): WatchBoard {
  const history = selectCustomerWatchHistory(servers);
  const groups = groupWatchByPhase(history);
  const active = history.filter(isActiveWatchItem);
  const coverage = selectWatchCoverage(servers);
  const loading = servers.some((s) => s.status === "loading");
  const live = servers.some(
    (s) => s.status === "live" && s.board?.sources.pager.status === "fresh",
  );
  return {
    history,
    active,
    groups,
    coverage,
    health: coverage?.degraded.length ? coverage : null,
    degradedDetectors: coverage?.degraded ?? [],
    freshness: live ? "live" : loading ? "loading" : "stale",
    loading,
    counts: {
      open: active.length,
      active_fire: groups.active_fire.length,
      on_guard: groups.on_guard.length,
      mitigated: groups.mitigated.length,
      closed: groups.closed.length,
    },
  };
}

const watchBoardCache = new WeakMap<readonly FocusServer[], WatchBoard>();

/** Built once for each answer from the servers, so a clock tick and a reopened page reuse it. */
export function getCachedWatchBoard(servers: readonly FocusServer[]): WatchBoard {
  const cached = watchBoardCache.get(servers);
  if (cached) return cached;
  const built = watchBoard(servers);
  watchBoardCache.set(servers, built);
  return built;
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
