// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  FactoryAlarmState,
  ProductionHealthSnapshot,
  UnifiedAffectedCustomer,
  UnifiedIncident,
  UnifiedIncidentChat,
  UnifiedIncidentFeed,
  UnifiedIncidentFix,
  UnifiedIncidentModel,
  UnifiedIncidentStage,
  UnifiedIncidentStatus,
} from "@t3tools/contracts/factory";
import * as Cause from "effect/Cause";
import * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import { isFocusRequestError } from "./factory.ts";
import type { FocusServer } from "./focusServer.ts";

export interface IncidentClock {
  readonly serverTime: string;
  readonly fetchedAtMs: number;
}

export interface IncidentFeedEntry extends IncidentServerFeed {
  /** When this device received the feed. Pairs with the feed's own server time. */
  readonly fetchedAtMs: number;
}

export type IncidentFeedRead = IncidentFeedEntry | "loading" | "unsupported" | "unavailable";

/** The Factory owns the incident room on any reachable server that carries its board. */
export function isFactoryIncidentServer({ status, board }: FocusServer): boolean {
  return (
    (status === "live" || status === "stale") &&
    !!board?.board &&
    board.factoryHealth?.connected !== false
  );
}

/** Classifies a server's incident query result, preserving previous data and optionally seeding from the live ops-strip feed. */
export function readIncidentFeed(
  { environmentId, status, board }: FocusServer,
  result: AsyncResult.AsyncResult<UnifiedIncidentFeed, unknown>,
  options?: { readonly allowBoardSeed?: boolean },
): IncidentFeedRead {
  if (result._tag === "Failure") {
    const error = Option.getOrNull(Cause.findErrorOption(result.cause));
    if (isFocusRequestError(error) && (error.status === 404 || error.status === 501)) {
      return "unsupported";
    }
  }
  const success =
    result._tag === "Failure"
      ? Option.getOrNull(result.previousSuccess)
      : result._tag === "Success"
        ? result
        : null;
  if (success) {
    return {
      environmentId,
      status: status === "live" && result._tag === "Success" ? "live" : "stale",
      feed: success.value,
      fetchedAtMs: success.timestamp,
    };
  }
  if (options?.allowBoardSeed !== false && board?.incidentFeed) {
    const seededAt = Date.parse(board.updatedAt);
    const serverAt = Date.parse(board.incidentFeed.serverTime);
    return {
      environmentId,
      status: status === "live" && result._tag !== "Failure" ? "live" : "stale",
      feed: { environmentId, ...board.incidentFeed },
      fetchedAtMs: Number.isFinite(seededAt) ? seededAt : Number.isFinite(serverAt) ? serverAt : 0,
    };
  }
  return result._tag === "Failure" || status !== "live" ? "unavailable" : "loading";
}

/**
 * Carries the clock anchors of the last read over to the next one. A server can answer a poll from
 * its cache, with the same `serverTime` and a later receipt; anchoring to that receipt would turn
 * every running clock back. Returns `previous` itself when no answer or status changed.
 */
export function reconcileIncidentFeeds(
  previous: readonly IncidentFeedEntry[],
  next: readonly IncidentFeedEntry[],
): readonly IncidentFeedEntry[] {
  const anchored = next.map((entry) => {
    let fetchedAtMs = entry.fetchedAtMs;
    for (const before of previous)
      if (
        before.environmentId === entry.environmentId &&
        before.feed.serverTime === entry.feed.serverTime
      )
        fetchedAtMs = Math.min(fetchedAtMs, before.fetchedAtMs);
    return fetchedAtMs === entry.fetchedAtMs ? entry : { ...entry, fetchedAtMs };
  });
  return sameIncidentFeeds(previous, anchored) ? previous : anchored;
}

function sameIncidentFeeds(
  a: readonly IncidentFeedEntry[],
  b: readonly IncidentFeedEntry[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (entry, i) =>
        entry.environmentId === b[i]?.environmentId &&
        entry.status === b[i]?.status &&
        entry.feed === b[i]?.feed,
    )
  );
}

const sameValue = (a: unknown, b: unknown) =>
  Object.is(a, b) ||
  (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]));

/** Whether two reads of a client's incident room show the same feeds and the same gaps. */
export function sameIncidentRoom<R extends { readonly feeds: readonly IncidentFeedEntry[] }>(
  a: R,
  b: R,
): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof R>;
  for (const key of keys) if (key !== "feeds" && !sameValue(a[key], b[key])) return false;
  return sameIncidentFeeds(a.feeds, b.feeds);
}

/**
 * The room a feed atom publishes. A poll toggles its waiting flag twice, so this returns
 * `previous` unless a new answer, status or gap came in, and keeps the clock anchors steady.
 */
export function reconcileIncidentRoom<R extends { readonly feeds: readonly IncidentFeedEntry[] }>(
  previous: R | null | undefined,
  next: R,
): R {
  if (!previous) return next;
  const room = { ...next, feeds: reconcileIncidentFeeds(previous.feeds, next.feeds) };
  return sameIncidentRoom(previous, room) ? previous : room;
}

/** Projects local wall-clock time onto the server's clock so browser skew cancels out. */
export function incidentServerNow({ serverTime, fetchedAtMs }: IncidentClock, nowMs: number) {
  const serverMs = Date.parse(serverTime);
  return Number.isFinite(serverMs) ? serverMs + Math.max(0, nowMs - fetchedAtMs) : nowMs;
}

export interface LocatedUnifiedIncident {
  readonly environmentId: EnvironmentId;
  readonly incident: UnifiedIncident;
  readonly production: ProductionHealthSnapshot;
  readonly serverTime: string;
  readonly stale: boolean;
}

export interface IncidentServerFeed {
  readonly environmentId: EnvironmentId;
  readonly status: "live" | "stale";
  readonly feed: UnifiedIncidentFeed;
}

const incidentStatusRank: Record<UnifiedIncidentStatus, number> = {
  stalled: 0,
  degraded: 1,
  contained: 2,
  recovered: 3,
};

const alarmUrgencyRank: Record<FactoryAlarmState, number> = {
  firing: 0,
  armed: 1,
  none: 2,
  acked: 3,
  cancelled: 3,
};

/** Above zero when `a` is the better copy of an incident: live, then newer generation, then newer answer. */
function compareIncidentCopies(a: LocatedUnifiedIncident, b: LocatedUnifiedIncident): number {
  return (
    Number(b.stale) - Number(a.stale) ||
    a.incident.generation - b.incident.generation ||
    (Date.parse(a.serverTime) || 0) - (Date.parse(b.serverTime) || 0)
  );
}

/**
 * Merges unified incident feeds across connected servers, keeping the best copy of each incident
 * and sorting active/loudest incidents ahead of recent recovered ones.
 */
export function selectUnifiedIncidents(
  feeds: readonly IncidentServerFeed[],
): readonly LocatedUnifiedIncident[] {
  const byId = new Map<string, LocatedUnifiedIncident>();
  for (const { environmentId, status, feed } of feeds) {
    for (const incident of feed.incidents) {
      const copy = {
        environmentId,
        incident,
        production: feed.production,
        serverTime: feed.serverTime,
        stale: status !== "live",
      };
      const held = byId.get(incident.id);
      if (!held || compareIncidentCopies(copy, held) > 0) byId.set(incident.id, copy);
    }
  }
  return [...byId.values()].sort((a, b) => {
    const statusDiff =
      incidentStatusRank[a.incident.status] - incidentStatusRank[b.incident.status];
    if (statusDiff !== 0) return statusDiff;
    const alarmDiff =
      alarmUrgencyRank[a.incident.alarmState] - alarmUrgencyRank[b.incident.alarmState];
    if (alarmDiff !== 0) return alarmDiff;
    const startedA = Date.parse(a.incident.startedAt) || 0;
    const startedB = Date.parse(b.incident.startedAt) || 0;
    return startedB - startedA || a.incident.id.localeCompare(b.incident.id);
  });
}

/**
 * Picks the freshest Production health snapshot across feeds (preferring live non-stale feeds).
 */
export function selectProductionHealth(
  feeds: readonly IncidentServerFeed[],
): { readonly production: ProductionHealthSnapshot; readonly serverTime: string } | null {
  let best: { readonly production: ProductionHealthSnapshot; readonly serverTime: string } | null =
    null;
  let bestScore = -1;
  for (const { status, feed } of feeds) {
    const observed = feed.production.observedAt ? Date.parse(feed.production.observedAt) || 0 : 0;
    const score =
      (status === "live" ? 4 : 0) +
      (!feed.production.stale ? 2 : 0) +
      (feed.production.status !== "unknown" ? 1 : 0);
    if (
      !best ||
      score > bestScore ||
      (score === bestScore &&
        observed > (best.production.observedAt ? Date.parse(best.production.observedAt) || 0 : 0))
    ) {
      best = { production: feed.production, serverTime: feed.serverTime };
      bestScore = score;
    }
  }
  return best;
}

/**
 * Resolves any unified incident by its lead ID, incident key, absorbed supporting task ID,
 * or child fix task ID.
 */
export function findUnifiedIncident(
  items: readonly LocatedUnifiedIncident[],
  query: string | undefined,
): LocatedUnifiedIncident | undefined {
  if (!query) return undefined;
  return items.find(({ incident }) => {
    if (incident.id === query || incident.incidentKey === query) return true;
    if (incident.coordination.commander.taskId === query) return true;
    if (incident.coordination.supporting.some((chat) => chat.taskId === query)) return true;
    if (
      incident.coordination.fixes.some((fix) => fix.taskId === query || fix.audit?.taskId === query)
    ) {
      return true;
    }
    return false;
  });
}

export interface UnifiedIncidentRequest {
  /** The incidents the recent feeds list, from `selectUnifiedIncidents`. */
  readonly items: readonly LocatedUnifiedIncident[];
  /** The incident, task or chat task a link asked for. */
  readonly requestedId?: string | null | undefined;
  /** The pager's own id for the same incident, when the link carried a pager generation. */
  readonly aliasId?: string | null | undefined;
}

const findRequested = (
  items: readonly LocatedUnifiedIncident[],
  { requestedId, aliasId }: Omit<UnifiedIncidentRequest, "items">,
) =>
  findUnifiedIncident(items, requestedId ?? undefined) ??
  findUnifiedIncident(items, aliasId ?? undefined);

/** The id to look up on its own because the recent feeds do not list it, or null. */
export function unifiedIncidentLookupId(request: UnifiedIncidentRequest): string | null {
  if (!request.requestedId || findRequested(request.items, request)) return null;
  return request.aliasId || request.requestedId;
}

export interface UnifiedIncidentSelection {
  /** The requested incident, or the loudest open one when none was requested. */
  readonly selected: LocatedUnifiedIncident | undefined;
  /** An incident was requested, every read has answered, and none of them has it. */
  readonly missing: boolean;
  /** Nothing is selected, and a server without a feed might still hold it. */
  readonly hasUncoveredGap: boolean;
}

/** Resolves a link to an incident the same way on every client: by id, by pager alias, or merged. */
export function resolveUnifiedIncidentSelection({
  items,
  lookupItems = [],
  loading = false,
  uncovered = false,
  ...request
}: UnifiedIncidentRequest & {
  /** What the server answered for `unifiedIncidentLookupId`. */
  readonly lookupItems?: readonly LocatedUnifiedIncident[] | undefined;
  /** A feed or the lookup has not answered yet. */
  readonly loading?: boolean | undefined;
  /** A connected Factory gave no feed. */
  readonly uncovered?: boolean | undefined;
}): UnifiedIncidentSelection {
  const selected = request.requestedId
    ? (findRequested(items, request) ??
      findRequested(lookupItems, request) ??
      // A merged incident comes back under the id of the one that absorbed it.
      lookupItems[0])
    : items.find(({ incident }) => incident.status !== "recovered");
  return {
    selected,
    missing: !!request.requestedId && !selected && !loading,
    hasUncoveredGap: !selected && uncovered,
  };
}

export interface IncidentDowntimeMetrics {
  readonly totalSeconds: number;
  readonly timeToContainSeconds: number | null;
  readonly timeToRecoverSeconds: number | null;
  readonly ongoing: boolean;
}

/**
 * Computes live Total Downtime, Time-to-Contain, and Time-to-Recover metrics.
 * Anchors elapsed time against `serverTime` + local `elapsedSinceFetchMs` when available so
 * browser clock skew never produces negative or jumping timers.
 */
export function incidentDowntimeMetrics(
  incident: Pick<
    UnifiedIncident,
    "startedAt" | "containedAt" | "recoveredAt" | "downtimeSeconds" | "status"
  >,
  nowMs: number,
  options?: {
    readonly serverTimeIso?: string;
    readonly fetchedAtMs?: number;
  },
): IncidentDowntimeMetrics {
  const startedMs = Date.parse(incident.startedAt);
  const containedMs = incident.containedAt ? Date.parse(incident.containedAt) : Number.NaN;
  const recoveredMs = incident.recoveredAt ? Date.parse(incident.recoveredAt) : Number.NaN;
  const ongoing = incident.status !== "recovered" && !Number.isFinite(recoveredMs);

  let effectiveNowMs = nowMs;
  if (options?.serverTimeIso && options.fetchedAtMs !== undefined) {
    const serverMs = Date.parse(options.serverTimeIso);
    if (Number.isFinite(serverMs)) {
      effectiveNowMs = serverMs + Math.max(0, nowMs - options.fetchedAtMs);
    }
  }

  let totalSeconds: number;
  if (!ongoing && Number.isFinite(startedMs) && Number.isFinite(recoveredMs)) {
    totalSeconds = Math.max(0, (recoveredMs - startedMs) / 1000);
  } else if (ongoing && Number.isFinite(startedMs)) {
    totalSeconds = Math.max(incident.downtimeSeconds, (effectiveNowMs - startedMs) / 1000);
  } else {
    totalSeconds = Math.max(0, incident.downtimeSeconds);
  }

  const timeToContainSeconds =
    Number.isFinite(startedMs) && Number.isFinite(containedMs)
      ? Math.max(0, (containedMs - startedMs) / 1000)
      : null;
  const timeToRecoverSeconds =
    Number.isFinite(startedMs) && Number.isFinite(recoveredMs)
      ? Math.max(0, (recoveredMs - startedMs) / 1000)
      : null;

  return {
    totalSeconds,
    timeToContainSeconds,
    timeToRecoverSeconds,
    ongoing,
  };
}

/** Tabular downtime clock: `04:07`, `1:04:07`, or `2d 03h`. */
export function formatIncidentClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const pad = (value: number) => String(value).padStart(2, "0");
  if (total >= 86_400) {
    const days = Math.floor(total / 86_400);
    const hours = Math.floor((total % 86_400) / 3600);
    return `${days}d ${pad(hours)}h`;
  }
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}

/** Compact wait/duration formatting for queue wait and slow DB queries. */
export function formatDurationSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "--";
  const clamped = Math.max(0, seconds);
  if (clamped < 1) return "<1s";
  if (clamped < 60) return `${Math.round(clamped)}s`;
  const total = Math.floor(clamped);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return secs > 0 ? `${minutes}m ${secs}s` : `${minutes}m`;
}

const pacificClock = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "America/Los_Angeles",
});

const pacificDateClock = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
  timeZone: "America/Los_Angeles",
});

/** Formats a timestamp in Pacific Time for incident command displays. */
export function formatIncidentTimePt(iso: string | null | undefined, nowMs?: number): string {
  if (!iso) return "--";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "--";
  if (nowMs !== undefined && Math.abs(nowMs - ms) < 12 * 3_600_000) {
    return `${pacificClock.format(ms)} PT`;
  }
  return `${pacificDateClock.format(ms)} PT`;
}

/** Relative age label for telemetry freshness (e.g. `12s ago`, `4m ago`). */
export function formatRelativeAge(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "No report";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "No report";
  const seconds = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ago`;
}

/** Human-readable model & service tier badge (e.g. `Astra 6.3 · Priority`). */
export function formatModelBadge(model: UnifiedIncidentModel | null | undefined): string | null {
  if (!model) return null;
  const raw = model.model.trim();
  if (!raw) return null;
  let name = raw;
  const lower = raw.toLowerCase();
  if (lower.includes("gpt-6.3-astra")) name = "Astra 6.3";
  else if (lower.includes("gpt-6.2-sol")) name = "Sol 6.2";
  else if (lower.includes("gpt-6.1-terra")) name = "Terra 6.1";
  else if (lower.includes("gpt-6-luna")) name = "Luna 6";
  else if (lower.includes("claude-opus-5-6")) name = "Opus 5.6";
  else if (lower.includes("claude-opus-5-5")) name = "Opus 5.5";
  else if (lower.includes("claude-sonnet-5-6")) name = "Sonnet 5.6";
  else if (lower.includes("claude-haiku-5-5")) name = "Haiku 5.5";
  else if (lower.includes("gemini-4-neon")) name = "Gemini 4 Neon";
  else if (lower.includes("gemini-4-carbon")) name = "Gemini 4 Carbon";
  else if (lower.includes("gemini-4-hydrogen")) name = "Gemini 4 Hydrogen";

  const tier = model.serviceTier?.trim();
  if (tier && tier.toLowerCase() === "priority") {
    return `${name} · Priority`;
  }
  return name;
}

export function formatDetectorName(detector: string): string {
  return detector.replaceAll("_", " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

export interface ReplicaParitySummary {
  readonly state: "converged" | "drifted" | "single" | "unknown";
  readonly label: string;
  readonly detail: string;
}

export function replicaParitySummary(
  production: Pick<ProductionHealthSnapshot, "replicas" | "converged" | "stale">,
): ReplicaParitySummary {
  const { replicas, converged } = production;
  if (!replicas.length) {
    return {
      state: "unknown",
      label: "No replica telemetry",
      detail: "Replica parity not yet reported",
    };
  }
  if (replicas.length === 1) {
    const only = replicas[0]!;
    const readiness =
      only.ready === undefined ? "readiness unknown" : only.ready ? "ready" : "not ready";
    return {
      state: "single",
      label: `${only.role} ${only.version || "unknown"}`,
      detail: `${only.name} (${readiness})`,
    };
  }
  const leader = replicas.find((r) => r.role === "leader") ?? replicas[0]!;
  const standby = replicas.find((r) => r !== leader);
  const notReady = replicas.filter((r) => r.ready === false);
  if (converged === true && notReady.length === 0) {
    return {
      state: "converged",
      label: `Converged · ${leader.version}`,
      detail: `${replicas.length}/${replicas.length} replicas in parity`,
    };
  }
  if (converged === false || notReady.length > 0) {
    const detail =
      standby && standby.version !== leader.version
        ? `${leader.role} ${leader.version} ≠ ${standby.role} ${standby.version}`
        : notReady.length > 0
          ? `${notReady.map((r) => r.name).join(", ")} not ready`
          : "Replicas out of parity";
    return {
      state: "drifted",
      label: "Drifted",
      detail,
    };
  }
  return {
    state: "unknown",
    label: `${replicas.length} replicas`,
    detail: replicas.map((r) => `${r.role} ${r.version}`).join(" · "),
  };
}

export type FixPipelineStepKey =
  | "diagnosing"
  | "containing"
  | "patching"
  | "deploying"
  | "converging";

export interface FixPipelineStep {
  readonly key: FixPipelineStepKey;
  readonly label: string;
  readonly state: "completed" | "active" | "blocked" | "pending";
}

const fixStepOrder: readonly (readonly [FixPipelineStepKey, string])[] = [
  ["diagnosing", "Diagnosing"],
  ["containing", "Containing"],
  ["patching", "Patching"],
  ["deploying", "Deploying"],
  ["converging", "Converging"],
];

/**
 * Projects a fix task + parent incident state onto the 5-step SEV1 remediation rail:
 * diagnosing -> containing -> patching -> deploying -> converging.
 */
export function fixPipelineSteps(
  fix: Pick<UnifiedIncidentFix, "stage">,
  incident: Pick<UnifiedIncident, "status" | "containedAt" | "recoveredAt">,
): readonly FixPipelineStep[] {
  const contained =
    incident.containedAt !== null ||
    incident.status === "contained" ||
    incident.status === "recovered";

  let activeIndex: number;
  let allDone = false;
  let blockedAt: number | null = null;

  switch (fix.stage) {
    case "live":
      allDone = true;
      activeIndex = 5;
      break;
    case "converging":
      activeIndex = 4;
      break;
    case "deploying":
    case "merged":
      activeIndex = 3;
      break;
    case "patching":
    case "reviewing":
    case "queued":
      activeIndex = 2;
      break;
    case "blocked":
      activeIndex = 2;
      blockedAt = 2;
      break;
    case "closed":
      activeIndex = contained ? 2 : 1;
      break;
  }

  return fixStepOrder.map(([key, label], index) => {
    if (allDone) return { key, label, state: "completed" };
    if (blockedAt === index) return { key, label, state: "blocked" };
    if (index === 1 && !contained && activeIndex > 1) {
      // Patching or deploying while containment hasn't landed yet: keep containing active-in-parallel
      return { key, label, state: "pending" };
    }
    if (index < activeIndex) return { key, label, state: "completed" };
    if (index === activeIndex) return { key, label, state: "active" };
    return { key, label, state: "pending" };
  });
}

export function incidentStatusLabel(status: UnifiedIncidentStatus): string {
  switch (status) {
    case "stalled":
      return "STALLED";
    case "degraded":
      return "DEGRADED";
    case "contained":
      return "CONTAINED";
    case "recovered":
      return "RECOVERED";
  }
}

export function incidentStageLabel(stage: UnifiedIncidentStage): string {
  switch (stage) {
    case "diagnosing":
      return "Diagnosing";
    case "contained":
      return "Contained";
    case "patching":
      return "Patching";
    case "deploying":
      return "Deploying";
    case "converging":
      return "Converging replicas";
    case "verifying":
      return "Verifying recovery";
    case "recovered":
      return "Recovered";
  }
}

export function fixStageLabel(stage: UnifiedIncidentFix["stage"]): string {
  switch (stage) {
    case "queued":
      return "Queued";
    case "patching":
      return "Patching";
    case "reviewing":
      return "In review";
    case "deploying":
      return "Fast-track deploying";
    case "converging":
      return "Converging replicas";
    case "merged":
      return "Merged";
    case "live":
      return "Live on Prod";
    case "blocked":
      return "Blocked";
    case "closed":
      return "Closed";
  }
}

export function chatThreadRef(
  chat: Pick<UnifiedIncidentChat, "threadId" | "environmentId"> | null | undefined,
  fallbackEnvironmentId: EnvironmentId,
): ScopedThreadRef | null {
  if (!chat?.threadId) return null;
  return {
    environmentId: chat.environmentId ?? fallbackEnvironmentId,
    threadId: chat.threadId,
  };
}

/**
 * Picks the live active repair for an incident: the designated active fix unless closed,
 * otherwise an active non-closed/non-live repair. Never promotes a closed historical repair.
 */
export function selectLiveIncidentFix<
  T extends { readonly taskId: string; readonly stage: string; readonly active: boolean },
>(coordination: {
  readonly activeFixTaskId: string | null;
  readonly fixes: readonly T[];
}): T | null {
  const designated = coordination.activeFixTaskId
    ? coordination.fixes.find((fix) => fix.taskId === coordination.activeFixTaskId)
    : undefined;
  if (designated && designated.stage !== "closed") return designated;
  return (
    coordination.fixes.find(
      (fix) => fix.active && fix.stage !== "closed" && fix.stage !== "live",
    ) ?? null
  );
}

/**
 * Picks the primary thread to jump into for an incident: the active fix chat if available,
 * otherwise the Incident Commander chat.
 */
export function primaryIncidentChatRef(
  incident: UnifiedIncident,
  fallbackEnvironmentId: EnvironmentId,
): { readonly kind: "fix" | "commander"; readonly ref: ScopedThreadRef } | null {
  const activeFix = selectLiveIncidentFix(incident.coordination);
  const fixRef = chatThreadRef(activeFix, fallbackEnvironmentId);
  if (fixRef) return { kind: "fix", ref: fixRef };
  const commanderRef = chatThreadRef(incident.coordination.commander, fallbackEnvironmentId);
  if (commanderRef) return { kind: "commander", ref: commanderRef };
  return null;
}

export interface IncidentGraphTopology {
  readonly commander: UnifiedIncidentChat;
  readonly supporting: readonly UnifiedIncidentChat[];
  readonly activeFix: UnifiedIncidentFix | null;
  readonly secondaryFixes: readonly UnifiedIncidentFix[];
  /** True when the commander itself shipped the fix (avoid duplicating node IDs). */
  readonly commanderIsActiveFix: boolean;
}

/**
 * Organizes the unified incident's coordination graph into its three clean whiteboard columns:
 * Absorbed/supporting chats -> 1 Parent Incident Commander -> 1 Active Fix (+ secondary fixes / audit).
 */
export function buildIncidentGraphTopology(incident: UnifiedIncident): IncidentGraphTopology {
  const { commander, supporting, fixes } = incident.coordination;
  const activeFix = selectLiveIncidentFix(incident.coordination);
  const secondaryFixes = activeFix ? fixes.filter((fix) => fix.taskId !== activeFix.taskId) : fixes;
  return {
    commander,
    supporting,
    activeFix,
    secondaryFixes,
    commanderIsActiveFix: activeFix !== null && activeFix.taskId === commander.taskId,
  };
}

const customerStatusRank: Record<string, number> = {
  stalled: 0,
  recovering: 1,
  green: 2,
};

/** Sorts affected customers: stalled first, then recovering, then green; ties by alert count desc. */
export function sortAffectedCustomers(
  customers: readonly UnifiedAffectedCustomer[],
): readonly UnifiedAffectedCustomer[] {
  return [...customers].sort((a, b) => {
    const rankDiff = (customerStatusRank[a.status] ?? 1) - (customerStatusRank[b.status] ?? 1);
    if (rankDiff !== 0) return rankDiff;
    if (b.alertCount !== a.alertCount) return b.alertCount - a.alertCount;
    return a.customer.localeCompare(b.customer);
  });
}

export interface ProductionOverviewState {
  readonly health: {
    readonly production: ProductionHealthSnapshot;
    readonly serverTime: string;
  } | null;
  readonly allLive: boolean;
  readonly verified: boolean;
  readonly clear: boolean;
}

/**
 * Computes whether production can be declared "All clear" across all connected Factory servers.
 * Every connected Factory server must have a live, non-stale healthy report with zero uncovered gaps.
 */
export function productionOverviewState(
  feeds: readonly IncidentServerFeed[],
  uncoveredCount = 0,
): ProductionOverviewState {
  const health = selectProductionHealth(feeds);
  const allLive =
    uncoveredCount === 0 && feeds.length > 0 && feeds.every((feed) => feed.status === "live");
  const verified = allLive && feeds.every(({ feed }) => !feed.production.stale);
  const clear = verified && feeds.every(({ feed }) => feed.production.status === "healthy");
  return { health, allLive, verified, clear };
}

export interface PendingIncidentControl {
  readonly overlay: IncidentOptimisticOverlay;
  /** What the server reported before the press. Any different value confirms settlement. */
  readonly before: string;
  readonly acceptedAtMs: number | null;
}

const OPTIMISTIC_SETTLE_MS = 10_000;

export function isIncidentControlSettled(
  pending: PendingIncidentControl,
  reported: string,
  fetchedAtMs: number,
): boolean {
  return (
    pending.before !== reported ||
    (pending.acceptedAtMs !== null && fetchedAtMs - pending.acceptedAtMs > OPTIMISTIC_SETTLE_MS)
  );
}

export interface IncidentOptimisticOverlay {
  readonly alarmState?: FactoryAlarmState;
  readonly ringAt?: string | null;
  readonly emergencyDismissedAt?: string | null;
  readonly status?: UnifiedIncidentStatus;
  readonly containedAt?: string | null;
  readonly appliedAtMs: number;
}

/**
 * Applies a short-lived optimistic control overlay (silence/snooze alarm, dismiss/re-pin HUD)
 * onto the authoritative incident snapshot so button presses feel instantaneous without flicker.
 */
export function applyOptimisticIncidentOverlay(
  incident: UnifiedIncident,
  overlay: IncidentOptimisticOverlay | null | undefined,
): UnifiedIncident {
  if (!overlay) return incident;
  return {
    ...incident,
    ...(overlay.alarmState !== undefined ? { alarmState: overlay.alarmState } : {}),
    ...(overlay.ringAt !== undefined ? { ringAt: overlay.ringAt } : {}),
    ...(overlay.emergencyDismissedAt !== undefined
      ? { emergencyDismissedAt: overlay.emergencyDismissedAt }
      : {}),
    ...(overlay.status !== undefined ? { status: overlay.status } : {}),
    ...(overlay.containedAt !== undefined ? { containedAt: overlay.containedAt } : {}),
  };
}
