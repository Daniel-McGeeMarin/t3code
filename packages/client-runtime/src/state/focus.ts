import { hasChangeSummary, incidentVerdict } from "@t3tools/contracts";
import type {
  EnvironmentId,
  FactoryOpsStrip,
  FocusIncident,
  FocusItem,
  FocusOverview,
  FocusSlot,
  FocusSource,
  FocusStage,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { mFallback, msg, type M } from "gt-i18n";
import { scopedProjectKey, scopedThreadKey } from "../environment/scoped.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { effectiveSnoozed } from "./threadSettled.ts";
import { resolveThreadListStatus } from "./threadStatus.ts";

const MAX_ATTENTION_SLOTS = 4;
const QUICK_TURN_MS = 120_000;
export const focusLanes = ["blocked", "now", "review", "waiting", "working"] as const;
export type FocusLane = (typeof focusLanes)[number];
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

export interface FocusRow {
  readonly priority?: FocusPriority;
  readonly errand?: boolean;
  readonly rank: number;
  readonly thread: EnvironmentThreadShell;
  readonly deadlineAt: string | null;
  readonly receded: boolean;
  readonly overview?: FocusOverview;
  readonly wall?: FocusItem["kind"];
  readonly slot?: number;
  readonly externalWait?: boolean;
  readonly waitingOn?: string;
  readonly stage?: FocusStage["stage"];
}
export function focusWaitingReason(row: FocusRow, lane: FocusLane) {
  return lane === "working" && !row.wall ? row.waitingOn : undefined;
}
/** A completed turn can still be waiting for a decision. Show the live
 * obligation before the last-turn badge on both clients. */
export function focusRowLabel(row: FocusRow, resolve: M = mFallback) {
  if (row.wall === "decision") return resolve(msg("Decision"));
  if (row.wall === "needs_human") return resolve(msg("Input"));
  if (row.waitingOn) return resolve(msg`Waiting · ${{ reason: row.waitingOn }}`);
  if (row.externalWait) return resolve(msg("Waiting"));
  if (row.stage === "working" || row.stage === "shipping") return resolve(msg("Working"));
  if (row.slot) return resolve(msg`Slot ${{ slot: row.slot }}`);
  return null;
}
export interface FocusShelf {
  readonly rows: readonly FocusRow[];
  readonly status: FocusServer["status"] | "partial";
  readonly asOf: string | null;
  readonly over: number;
}

export type FocusExpansion = Readonly<Record<FocusLane, boolean>> & {
  readonly extraBlocked?: boolean;
};
export const defaultFocusExpansion: FocusExpansion = {
  blocked: true,
  now: true,
  review: true,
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
  /** Only these live machines can start a chat against the displayed evidence. */
  readonly replicas: readonly EnvironmentId[];
  readonly environmentId: EnvironmentId;
  readonly thread: ScopedThreadRef | null;
  readonly tone: "amber" | "green" | "red";
  readonly stale: boolean;
}
export interface FocusView {
  readonly watch: readonly CustomerWatchItem[];
  readonly extraBlocked: readonly FocusRow[];
  readonly shelves: Record<FocusLane, FocusShelf>;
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
  const server = servers.find((s) => s.environmentId === environmentId);
  if (
    server?.status !== "live" ||
    server.board?.environmentId !== environmentId ||
    server.board.sources.checkin.status !== "fresh"
  )
    return null;
  const link = server.board.taskLinks?.find((t) => t.threadId === threadId);
  if (!link?.settlement) return null;
  const errand = link.errand === true;
  return {
    landmark: link.settlement.landmark,
    errand,
    input: {
      environmentId,
      action: "done" as const,
      nodeId: link.nodeId,
      expectedRevision: link.settlement.revision,
      settlement: { threadId, errand },
    },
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
  const task = board?.taskLinks?.find((t) => t.threadId === threadId);
  const linked = (i: FocusIncident) => i.threadId === threadId && i.environmentId === environmentId;
  const watch =
    server?.status === "live" && board?.sources.pager.status === "fresh"
      ? (board.incidents.find(linked) ?? board.customerWatchHistory?.find(linked))
      : undefined;
  const requests = pendingDecisions(servers, environmentId, threadId);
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
export function isActiveWatchItem(item: CustomerWatchItem) {
  return (
    item.tone !== "green" ||
    (item.verdict === "mitigated" && item.incident.hotpatch?.active === true)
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
    const decisions = new Map<string, FocusItem>();
    for (const item of board.needsYou) {
      if (!item.incidentId || !item.options.length || !itemIsFresh(server, item)) continue;
      if (item.source === "workflows" || !decisions.has(item.incidentId))
        decisions.set(item.incidentId, item);
    }
    for (const incident of [...board.incidents, ...(board.customerWatchHistory ?? [])]) {
      const outcome =
        incident.activeAlarms === undefined && incident.verdict
          ? incident.verdict
          : incidentVerdict(incident);
      const closed = outcome === "resolved" || outcome === "false_alarm";
      const decision = closed ? undefined : decisions.get(incident.id);
      const id = decision?.threadId ?? incident.threadId;
      const thread =
        id && (decision || !incident.environmentId || incident.environmentId === environmentId)
          ? { environmentId, threadId: id }
          : null;
      // The newest pager sample and the only machine with a linked diagnosis
      // need not be the same. Never infer a machine from a bare remote id.
      if (thread && !stale && (decision?.source === "workflows" || !chats.has(incident.generation)))
        chats.set(incident.generation, thread);
      const verdict =
        incident.activeAlarms === undefined &&
        !closed &&
        (incident.needsDecision || decision?.source === "workflows")
          ? "needs_human"
          : outcome;
      const tone = verdict === "needs_human" ? "red" : verdict === "diagnosing" ? "amber" : "green";
      const updatedAt = incident.closedAt ?? incident.updatedAt ?? incident.startedAt;
      if (
        tone === "green" &&
        !incident.hotpatch?.active &&
        Date.parse(board.updatedAt) - Date.parse(updatedAt) > 86_400_000
      )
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
      live.set(incident.generation, { environmentId, incident, thread, tone, stale, verdict });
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
        severity[a.tone] - severity[b.tone] ||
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
  now: ["checkin"],
  review: ["threads", "checkin"],
  waiting: ["threads", "checkin"],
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

interface Attention {
  row: FocusRow;
  lane: "now" | "review";
  pin: number | undefined;
  cram: boolean;
  queueTopAt: string;
  priority: number;
  unlocks: number;
  lever: boolean;
  started: boolean;
}

function compareImportance(a: Attention, b: Attention) {
  return (
    b.queueTopAt.localeCompare(a.queueTopAt) ||
    a.priority - b.priority ||
    b.unlocks - a.unlocks ||
    Number(b.lever) - Number(a.lever) ||
    a.row.rank - b.row.rank ||
    b.row.thread.updatedAt.localeCompare(a.row.thread.updatedAt)
  );
}

export function selectFocus(input: {
  readonly servers: readonly FocusServer[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly allThreads?: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys?: ReadonlySet<string> | null;
  readonly highPriorityThreadKeys?: ReadonlySet<string> | undefined;
  readonly environmentId?: EnvironmentId | null;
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
  const shipping = new Set<string>();
  const reviewRequests = new Set<string>();
  const permitted = (t: EnvironmentThreadShell) =>
    !t.archivedAt &&
    !t.deletedAt &&
    byEnvironment.has(t.environmentId) &&
    (!input.scopedProjectKeys || input.scopedProjectKeys.has(scopedProjectKey(t)));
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
      const key = scopedThreadKey({ environmentId, threadId: t.threadId });
      tasks.set(key, t);
      if (t.cram || t.queueTopAt) admit(key, "now");
    }
    for (const row of board.stages ?? []) {
      const key = scopedThreadKey({ environmentId, threadId: row.threadId });
      if (admit(key, row.stage === "plan" ? "now" : row.stage === "review" ? "review" : "working"))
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
      if (known.has(key) && admit(key, "review")) reviews.set(key, r);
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
        if (admit(key, "review")) reviewRequests.add(key);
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
        (slot.activeSlot < 1 || slot.activeSlot > MAX_ATTENTION_SLOTS)
      )
        continue;
      slots.set(key, slot);
    }
  }
  const now = Date.parse(input.now);
  const rows: Record<FocusLane, FocusRow[]> = {
    blocked: [],
    now: [],
    review: [],
    waiting: [],
    working: [],
  };
  const attention: Attention[] = [];
  for (const [key, thread] of listed) {
    if (!permitted(thread) || incidents.has(key)) continue;
    const wall = walls.get(key);
    const explicit = wall?.kind === "needs_human";
    if (!explicit && effectiveSnoozed(thread, { now: input.now })) continue;
    const status = resolveThreadListStatus(thread);
    const human = !!wall || status === "approval" || status === "input" || status === "request";
    if (!human && (thread.settledOverride === "settled" || thread.settledAt)) continue;
    const state = byEnvironment.get(thread.environmentId)!;
    const slot = slots.get(key);
    const wait = waits.get(key);
    const run = thread.latestRun;
    const task = tasks.get(key);
    const priority = focusPriority(task?.priority);
    const errand = task ? task.errand : thread.source.tags?.includes("errand");
    const cached = reviews.get(key);
    const record = stages.get(key);
    const stage = record?.stage;
    const workflow = thread.id.startsWith("workflow:") || !!thread.workflowRun;
    if (workflow && !stage && !task && !slot && wait?.source !== "checkin" && !human) continue;
    const plan = stage === "plan" || (!stage && planning.has(key));
    const requested = reviewRequests.has(key);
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
    const autonomous =
      !!thread.blockedOnThreadWait ||
      (thread.runningSubagentCount ?? 0) > 0 ||
      thread.pendingBackgroundTasks.length > 0;
    const active = status === "working" || status === "preparing" || autonomous;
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
          (!active && (task?.planReady || task?.cram || task?.queueTopAt))));
    const lane = human
      ? "blocked"
      : background || (active && !quickPlan)
        ? "working"
        : ready && !active
          ? "review"
          : commitment && (plan || !wait)
            ? "now"
            : wait
              ? "working"
              : null;
    if (!lane) continue;
    const rank =
      lane === "blocked"
        ? explicit
          ? 0
          : status === "approval"
            ? 1
            : 2
        : lane === "working"
          ? 8
          : lane === "review" || plan
            ? 4
            : slot || high || thread.pinnedAt
              ? 5
              : 6;
    const row: FocusRow = {
      thread,
      rank,
      ...(priority ? { priority } : {}),
      ...(errand ? { errand } : {}),
      receded: state.status !== "live",
      deadlineAt:
        wall?.deadlineAt ?? record?.checkAfter ?? wait?.deadlineAt ?? slot?.deadlineAt ?? null,
      ...(wall ? { wall: wall.kind } : {}),
      ...(stage ? { stage } : {}),
      ...(lane === "working" && (wait || stage === "waiting") ? { externalWait: true } : {}),
      ...(stage === "waiting" && record?.waitingOn ? { waitingOn: record.waitingOn } : {}),
      ...(overview ? { overview } : {}),
    };
    if (lane === "blocked" || lane === "working") rows[lane].push(row);
    else {
      attention.push({
        row,
        lane,
        pin: slot?.activeSlot,
        cram: task?.cram ?? false,
        queueTopAt: task?.queueTopAt ?? "",
        priority: priority ? priorities.indexOf(priority) : priorities.length,
        unlocks: task?.unlocksCount ?? 0,
        lever: task?.coreLever ?? false,
        started: active || plan,
      });
    }
  }
  rows.blocked.sort((a, b) => a.rank - b.rank);
  const extraBlocked = rows.blocked.splice(2);
  attention.sort(compareImportance);
  // Existing reservations survive a queue boost. Overflow drains before another vacancy opens.
  const occupied = new Map<number, Attention>();
  const queue: Attention[] = [];
  const crammed: Attention[] = [];
  for (const item of attention) {
    if (item.pin && !occupied.has(item.pin)) occupied.set(item.pin, item);
    else if (item.cram) crammed.push(item);
    else queue.push(item);
  }
  const admitted = occupied.size + crammed.length;
  const vacancies = Math.max(0, MAX_ATTENTION_SLOTS - admitted);
  const filling = [...crammed, ...queue.slice(0, vacancies)];
  let next = 0;
  for (let slot = 1; slot <= Math.max(MAX_ATTENTION_SLOTS, admitted); slot++) {
    const item = occupied.get(slot) ?? filling[next++];
    if (item) rows[item.lane].push({ ...item.row, slot });
  }
  for (const { lane, row, started, queueTopAt } of queue.slice(vacancies)) {
    if (lane === "review" || queueTopAt) rows.waiting.push(row);
    else if (started) rows.working.push({ ...row, rank: 8 });
  }
  const deadline = (row: FocusRow) => (row.deadlineAt ? Date.parse(row.deadlineAt) : Infinity);
  rows.working.sort((a, b) => deadline(a) - deadline(b));
  const asOf = servers.flatMap((s) => (s.board ? [s.board.updatedAt] : [])).sort()[0] ?? null;
  const over = Math.max(0, admitted - MAX_ATTENTION_SLOTS);
  const shelf = (lane: FocusLane): FocusShelf => ({
    rows: rows[lane],
    status: shelfStatus(servers, lane, missing.has(lane)),
    asOf,
    over: lane === "now" ? over : 0,
  });
  const shelves = {
    blocked: shelf("blocked"),
    now: shelf("now"),
    review: shelf("review"),
    waiting: shelf("waiting"),
    working: shelf("working"),
  };
  return {
    watch,
    extraBlocked,
    shelves,
    empty:
      !watch.length &&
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
