import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FactoryIncidentFeed,
  taskDomain,
  type FactoryDeliveryProjection,
  type FactoryDigest,
  type FactoryHealth,
  type FactoryIncidentChat,
  type FactoryTaskSnapshot,
  type FactoryBoard,
  type FactoryGraphNode,
  type ProductionHealthSnapshot,
  type ProductionHealthStatus,
  type UnifiedIncident,
  type UnifiedIncidentChat,
  type UnifiedIncidentEdge,
  type UnifiedIncidentEdgeKind,
  type UnifiedIncidentFeed,
  type UnifiedIncidentFix,
  type UnifiedIncidentFixReview,
  type UnifiedIncidentFixStage,
  type UnifiedIncidentStage,
  type UnifiedIncidentStatus,
} from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type {
  API,
  FactoryClient,
  IncidentChatWire,
  IncidentFeedWire,
  IncidentFixWire,
  IncidentWire,
  ProductionHealthWire,
  Task,
  GraphNode as Node,
  Board,
  Graph,
} from "./FactoryClient.ts";
import type { Source, Todo } from "./GraphSource.ts";
import { encodeJson, FactoryError, invalid } from "./ThreadLedger.ts";

const isFactoryError = Schema.is(FactoryError);

export type FactoryNode = Node & { attemptNum?: number };

const doneOutcome = (task: Task) => {
  const outcome = task.done_outcome ?? task.done?.outcome;
  switch (outcome) {
    // Pager closes incidents with outcomes that clients cannot decode.
    case "fixed":
      return "completed";
    case "duplicate":
      return "duplicate_of";
    case "self_recovered":
    case "customer_code":
      return "no_change";
    default:
      return outcome;
  }
};

export function mergedSha(task: Task) {
  return task.merged_sha || (task.done?.outcome === "merged" ? task.done.merged_sha : undefined);
}

function projectDelivery(delivery: Task["delivery"]): FactoryDeliveryProjection | null {
  if (!delivery) return null;
  return {
    phase: delivery.phase,
    ...(delivery.pr_number != null ? { prNumber: delivery.pr_number } : {}),
    ...(delivery.pr_url ? { prUrl: delivery.pr_url } : {}),
    ...(delivery.stage_entered_at !== undefined
      ? { stageEnteredAt: delivery.stage_entered_at }
      : {}),
    ...(delivery.dev_live_at !== undefined ? { devLiveAt: delivery.dev_live_at } : {}),
    ...(delivery.release_pause_reason ? { releasePauseReason: delivery.release_pause_reason } : {}),
    ...(delivery.failed_checks?.length
      ? {
          failedChecks: delivery.failed_checks.map((check) => ({
            name: check.name,
            conclusion: check.conclusion,
            ...(check.details_url ? { detailsUrl: check.details_url } : {}),
          })),
        }
      : {}),
  };
}

const productionHealthStatuses = new Set<ProductionHealthStatus>([
  "healthy",
  "degraded",
  "stalled",
  "unknown",
]);
const incidentStatuses = new Set<UnifiedIncidentStatus>([
  "stalled",
  "degraded",
  "contained",
  "recovered",
]);
const incidentStages = new Set<UnifiedIncidentStage>([
  "diagnosing",
  "contained",
  "patching",
  "deploying",
  "converging",
  "verifying",
  "recovered",
]);
const fixStages = new Set<UnifiedIncidentFixStage>([
  "queued",
  "patching",
  "reviewing",
  "deploying",
  "converging",
  "live",
  "merged",
  "blocked",
  "closed",
]);
const fixReviews = new Set<UnifiedIncidentFixReview>(["none", "blocking", "approved", "post_hoc"]);
const edgeKinds = new Set<UnifiedIncidentEdgeKind>(["absorbed_into", "repaired_by", "audited_by"]);

function projectProductionHealth(health: ProductionHealthWire): ProductionHealthSnapshot {
  const status = productionHealthStatuses.has(health.status as ProductionHealthStatus)
    ? (health.status as ProductionHealthStatus)
    : "unknown";
  return {
    status,
    observedAt: health.observed_at ?? null,
    ...(health.source ? { source: health.source } : {}),
    runningVms: health.running_vms ?? null,
    queuedJobs: health.queued_jobs ?? null,
    oldestQueueWaitSeconds: health.oldest_queue_wait_seconds ?? null,
    stalledRegions: [...(health.stalled_regions ?? [])],
    slowQueries: (health.slow_queries ?? []).map((query) => ({
      name: query.name,
      ...(query.region ? { region: query.region } : {}),
      durationSeconds: query.duration_seconds,
      ...(query.count !== undefined ? { count: query.count } : {}),
    })),
    replicas: (health.replicas ?? []).map((replica) => ({
      name: replica.name,
      role: replica.role === "leader" ? "leader" : "standby",
      version: replica.version,
      ...(replica.ready !== undefined ? { ready: replica.ready } : {}),
    })),
    stale: Boolean(health.stale),
    converged: health.converged ?? null,
  };
}

function projectIncidentChat(chat: IncidentChatWire): UnifiedIncidentChat {
  return {
    taskId: chat.task_id,
    title: chat.title,
    state: chat.state,
    active: Boolean(chat.active),
    ...(chat.role ? { role: chat.role } : {}),
    ...(chat.turn_id ? { turnId: chat.turn_id } : {}),
    ...(chat.thread_id ? { threadId: ThreadId.make(chat.thread_id) } : {}),
    ...(chat.environment_id ? { environmentId: EnvironmentId.make(chat.environment_id) } : {}),
    ...(chat.thread_bookmark_msg_id ? { threadBookmarkMsgId: chat.thread_bookmark_msg_id } : {}),
    model: chat.model
      ? {
          provider: chat.model.provider,
          model: chat.model.model,
          ...(chat.model.service_tier ? { serviceTier: chat.model.service_tier } : {}),
        }
      : null,
    startedAt: chat.started_at ?? null,
    endedAt: chat.ended_at ?? null,
  };
}

function projectIncidentFix(fix: IncidentFixWire): UnifiedIncidentFix {
  const stage = fixStages.has(fix.stage as UnifiedIncidentFixStage)
    ? (fix.stage as UnifiedIncidentFixStage)
    : "queued";
  const review = fixReviews.has(fix.review as UnifiedIncidentFixReview)
    ? (fix.review as UnifiedIncidentFixReview)
    : "none";
  return {
    ...projectIncidentChat(fix),
    ...(fix.repo ? { repo: fix.repo } : {}),
    stage,
    sev1FastPath: Boolean(fix.sev1_fast_path),
    review,
    delivery: projectDelivery(fix.delivery),
    audit: fix.audit ? projectIncidentChat(fix.audit) : null,
  };
}

function projectUnifiedIncident(incident: IncidentWire): UnifiedIncident {
  const status = incidentStatuses.has(incident.status as UnifiedIncidentStatus)
    ? (incident.status as UnifiedIncidentStatus)
    : "degraded";
  const stage = incidentStages.has(incident.stage as UnifiedIncidentStage)
    ? (incident.stage as UnifiedIncidentStage)
    : "diagnosing";
  const edges: UnifiedIncidentEdge[] = [];
  for (const edge of incident.coordination.edges ?? []) {
    if (!edgeKinds.has(edge.kind as UnifiedIncidentEdgeKind)) continue;
    edges.push({
      from: edge.from,
      to: edge.to,
      kind: edge.kind as UnifiedIncidentEdgeKind,
    });
  }
  return {
    id: incident.id,
    title: incident.title,
    incidentKey: incident.incident_key,
    generation: incident.generation,
    platform: Boolean(incident.platform),
    status,
    stage,
    openedAt: incident.opened_at,
    startedAt: incident.started_at,
    containedAt: incident.contained_at ?? null,
    recoveredAt: incident.recovered_at ?? null,
    downtimeSeconds: Math.max(0, incident.downtime_seconds ?? 0),
    alarmState: incident.alarm_state || "none",
    ringAt: incident.ring_at ?? null,
    emergencyDismissedAt: incident.emergency_dismissed_at ?? null,
    regions: [...(incident.regions ?? [])],
    alertCount: incident.alert_count ?? 0,
    affectedCustomers: (incident.affected_customers ?? []).map((customer) => ({
      customer: customer.customer,
      status: customer.status,
      alertCount: customer.alert_count,
      firstSeenAt: customer.first_seen_at,
      lastSeenAt: customer.last_seen_at,
      detectors: (customer.detectors ?? []).map((detector) => ({
        detector: detector.detector,
        ...(detector.region ? { region: detector.region } : {}),
        status: detector.status,
        alertCount: detector.alert_count,
        firstSeenAt: detector.first_seen_at,
        lastSeenAt: detector.last_seen_at,
      })),
    })),
    coordination: {
      commander: projectIncidentChat(incident.coordination.commander),
      supporting: (incident.coordination.supporting ?? []).map(projectIncidentChat),
      fixes: (incident.coordination.fixes ?? []).map(projectIncidentFix),
      activeFixTaskId: incident.coordination.active_fix_task_id ?? null,
      edges,
    },
  };
}

export function projectIncidentFeed(
  feed: IncidentFeedWire,
  environmentId: EnvironmentId,
): UnifiedIncidentFeed {
  return {
    environmentId,
    serverTime: feed.server_time,
    production: projectProductionHealth(feed.production),
    incidents: (feed.incidents ?? []).map(projectUnifiedIncident),
  };
}

export function projectDigest(
  wire: API["DigestResponse"],
  environmentId: EnvironmentId,
): FactoryDigest {
  const thread = (id: string | null) => (id ? ThreadId.make(id) : null);
  const flow = wire.flow_efficiency;
  return {
    environmentId,
    generatedAt: wire.generated_at,
    windowHours: wire.window_hours,
    windowStart: wire.window_start,
    windowEnd: wire.window_end,
    messesAndAlerts: (wire.messes_and_alerts ?? []).map((mess) => ({
      kind: mess.kind,
      taskId: mess.task_id ?? null,
      title: mess.title,
      repo: mess.repo ?? null,
      pauseKind: mess.pause_kind ?? null,
      whatBroke: mess.what_broke ?? null,
      messSummary: mess.mess_summary ?? null,
      blastRadius: mess.blast_radius ?? null,
      threadId: thread(mess.thread_id),
      prNumber: mess.pr_number ?? null,
      prUrl: mess.pr_url ?? null,
      occurredAt: mess.occurred_at,
    })),
    shipped: (wire.shipped ?? []).map((row) => ({
      taskId: row.task_id,
      title: row.title,
      repo: row.repo ?? null,
      lane: row.lane ?? null,
      priority: row.priority,
      doneOutcome: row.done_outcome,
      mergedSha: row.merged_sha ?? null,
      prNumber: row.pr_number ?? null,
      prUrl: row.pr_url ?? null,
      threadId: thread(row.thread_id),
      doneAt: row.done_at,
      turnsTotal: row.turns_total,
      reviewRounds: row.review_rounds,
    })),
    completedOps: (wire.completed_ops ?? []).map((row) => ({
      taskId: row.task_id,
      title: row.title,
      repo: row.repo ?? null,
      lane: row.lane ?? null,
      priority: row.priority,
      doneOutcome: row.done_outcome,
      doneReason: row.done_reason ?? null,
      threadId: thread(row.thread_id),
      doneAt: row.done_at,
      turnsTotal: row.turns_total,
    })),
    flowEfficiency: {
      activeSeconds: flow.active_seconds,
      necessaryHumanWaitSeconds: flow.necessary_human_wait_seconds,
      avoidableHumanWaitSeconds: flow.avoidable_human_wait_seconds,
      otherWaitSeconds: flow.other_wait_seconds,
      totalTrackedSeconds: flow.total_tracked_seconds,
      activePct: flow.active_pct,
      necessaryHumanWaitPct: flow.necessary_human_wait_pct,
      avoidableHumanWaitPct: flow.avoidable_human_wait_pct,
      otherWaitPct: flow.other_wait_pct,
      humanPauses: {
        necessary: flow.human_pauses.necessary,
        avoidable: flow.human_pauses.avoidable,
        byKind: flow.human_pauses.by_kind,
      },
    },
    glanceTelemetry: {
      count: wire.glance_telemetry.count,
      p50Seconds: wire.glance_telemetry.p50_seconds ?? null,
      escalatedCount: wire.glance_telemetry.escalated_count,
    },
    plainText: wire.plain_text,
  };
}

function deliveryFields(task: Task) {
  const outcome = doneOutcome(task);
  const sha = mergedSha(task);
  return {
    ...(outcome ? { doneOutcome: outcome } : {}),
    delivery: projectDelivery(task.delivery),
    deliveryStage:
      task.delivery_stage ??
      (outcome === "superseded"
        ? outcome
        : outcome === "merged" || sha
          ? ("merged" as const)
          : null),
    ...(sha ? { mergedSha: sha } : {}),
    ...(task.delivery_intent_id ? { deliveryIntentId: task.delivery_intent_id } : {}),
  };
}

const SUMMARY_TURN_BRIEF_MAX_CHARS = 240;
const SUMMARY_DONE_TURNS_LIMIT = 3;

function trimSummaryText(value: string | null | undefined, maxChars: number): string | null {
  if (!value) return null;
  if (value.length <= maxChars) return value;
  return value.slice(0, maxChars).trimEnd() + "…";
}

function turnFields(task: Task, options?: { readonly summary?: boolean }) {
  const wait = task.wait_for;
  const agent = task.active_agent;
  const summary = options?.summary === true;
  const rawTurns = task.turns ?? [];
  const keptTurns =
    summary && task.state === "done" && rawTurns.length > SUMMARY_DONE_TURNS_LIMIT
      ? rawTurns.slice(-SUMMARY_DONE_TURNS_LIMIT)
      : rawTurns;
  return {
    ...deliveryFields(task),
    autoStart: task.auto_start ?? false,
    starterTurn: task.starter_turn ?? null,
    turns: keptTurns.map((turn) => ({
      id: turn.id,
      taskId: turn.task_id,
      turnSeq: turn.turn_seq,
      role: turn.role,
      brief: summary
        ? trimSummaryText(turn.brief, SUMMARY_TURN_BRIEF_MAX_CHARS)
        : (turn.brief ?? null),
      threadId: turn.thread_id ? ThreadId.make(turn.thread_id) : null,
      environmentId: turn.environment_id ? EnvironmentId.make(turn.environment_id) : null,
      threadBookmarkMsgId: turn.thread_bookmark_msg_id ?? null,
      reuseThread: turn.reuse_thread,
      reuseThreadRole: turn.reuse_thread_role ?? null,
      state: turn.state,
      ending: turn.ending || null,
      triggeredBy: turn.triggered_by || null,
      startedAt: turn.started_at || null,
      endedAt: turn.ended_at || null,
    })),
    activeAgent: agent
      ? {
          threadId: agent.thread_id ? ThreadId.make(agent.thread_id) : null,
          environmentId: agent.environment_id ? EnvironmentId.make(agent.environment_id) : null,
          threadBookmarkMsgId: agent.thread_bookmark_msg_id ?? null,
          turnId: agent.turn_id,
          turnSeq: agent.turn_seq,
          role: agent.role,
        }
      : null,
    ...(task.inactive_reason ? { inactiveReason: task.inactive_reason } : {}),
    ...(wait && "task_ids" in wait ? { waitOnTasks: wait.task_ids } : {}),
    waitFor:
      wait && "target" in wait
        ? {
            target: wait.target,
            ...(wait.deadline_hours != null ? { deadlineHours: wait.deadline_hours } : {}),
            ...(wait.after_wait_items ? { afterWaitItems: wait.after_wait_items } : {}),
            ...(wait.after_wait_role ? { afterWaitRole: wait.after_wait_role } : {}),
          }
        : null,
    waitDeadlineAt: task.wait_deadline_at ?? null,
    sleepUntil: task.sleep_until ?? null,
    sleepReason: task.sleep_reason ?? null,
    humanQuestion: task.human_question ?? null,
    humanOptions: task.human_options ?? [],
    humanRecommended: task.human_recommended ?? null,
    ...(task.execution_grant ? { executionGrant: task.execution_grant } : {}),
    pauseKind: task.pause_kind ?? null,
    messSummary: task.mess_summary ?? null,
    whatBroke: task.what_broke ?? null,
    blastRadius: task.blast_radius ?? null,
    turnsTotal: Math.max(task.turns_total ?? 0, rawTurns.length),
    turnsWarning: task.turns_warning ?? false,
    nonMergeStreak: task.non_merge_streak ?? 0,
    ...(task.hard_stop_limit != null ? { hardStopLimit: task.hard_stop_limit } : {}),
    isEmergency: task.is_emergency ?? false,
    incidentKey: task.incident_key ?? null,
    ...(task.emergency_phase ? { emergencyPhase: task.emergency_phase } : {}),
    emergencyDismissedAt: task.emergency_dismissed_at ?? null,
    alarmState: task.alarm_state || "none",
    alarmFireAt: task.alarm_fire_at ?? null,
  };
}

function snapshot(
  task: Task,
  blockingDownstreamCount = 0,
  fields = turnFields(task),
  options?: { readonly omitProse?: boolean; readonly summary?: boolean },
): FactoryTaskSnapshot {
  const prUrl = task.pr_url ?? task.delivery?.pr_url;
  const prNumber = task.pr_number ?? task.delivery?.pr_number;
  const omitProse = options?.omitProse === true;
  const trimDoneProse = options?.summary === true && task.state === "done";
  return {
    id: task.id,
    title: task.title,
    state: task.state,
    blockingDownstreamCount,
    ...(task.autonomy ? { autonomy: task.autonomy } : {}),
    ...(prUrl !== undefined ? { prUrl } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
    repo: task.repo ?? null,
    brief: omitProse
      ? null
      : trimDoneProse
        ? trimSummaryText(task.brief, SUMMARY_TURN_BRIEF_MAX_CHARS)
        : (task.brief ?? null),
    acceptance: omitProse
      ? null
      : trimDoneProse
        ? trimSummaryText(task.acceptance, SUMMARY_TURN_BRIEF_MAX_CHARS)
        : (task.acceptance ?? null),
    ...(task.priority ? { priority: task.priority } : {}),
    ...(task.revision != null ? { revision: task.revision } : {}),
    ...fields,
  };
}

export function boardView(
  board: Board,
  nodes?: ReadonlyMap<string, FactoryNode>,
  openDownstreamByTask?: ReadonlyMap<string, ReadonlySet<string>>,
): FactoryBoard {
  const bucket = (tasks: readonly Task[] | undefined) =>
    (tasks ?? []).map((t) => {
      const merged = { ...nodes?.get(t.id)?.task, ...t };
      return snapshot(
        merged,
        openDownstreamByTask?.get(t.id)?.size,
        turnFields(merged, { summary: true }),
        { summary: true },
      );
    });
  return {
    emergencies: bucket(board.emergencies),
    needsYou: bucket(board.needsYou),
    running: bucket(board.running),
    sleeping: bucket(board.sleeping),
    waitingRelease: bucket(board.waitingRelease),
    ready: bucket(board.ready),
    turnsWarnings: bucket(board.turnsWarnings),
    messReports: bucket(
      board.messReports ?? (board.needsYou ?? []).filter((t) => t.pause_kind === "mess_report"),
    ),
    providers: (board.providers ?? []).map((p) => ({
      providerId: p.provider_id,
      status: p.status,
      resetsAt: p.resets_at ?? null,
      lastError: p.last_error ?? null,
    })),
    founderOverrides: (board.founderOverrides ?? board.founder_overrides ?? [])
      .filter((o) => o.status === "pending" || (!o.status && !o.approved))
      .map((o) => ({
        id: o.id,
        requestedByTaskId: o.requested_by_task_id ?? null,
        requestedByThreadId: o.requested_by_thread_id
          ? ThreadId.make(o.requested_by_thread_id)
          : null,
        reason: o.reason ?? "",
        actions: o.actions ?? [],
        status: o.status,
        approved: o.approved,
      })),
  };
}

export function fields(
  node: FactoryNode | undefined,
  mode: Todo["mode"],
  status?: string,
  options?: { readonly summary?: boolean },
) {
  const task = node?.task;
  const autonomy =
    task?.autonomy ?? (mode === "ship" ? "auto" : mode === "probe" ? "human" : "unclassified");
  const summary = options?.summary === true;
  const projected = task ? turnFields(task, summary ? { summary: true } : undefined) : undefined;
  return {
    ...(task && projected
      ? {
          state: task.state,
          // In summary graph responses, node.description/acceptance carry the task prose once.
          factoryTask: snapshot(task, node?.unlocksIds.length, projected, {
            omitProse: summary,
            summary,
          }),
          ...projected,
        }
      : {}),
    autonomy,
    escalated: task ? task.state === "waiting_human" : status === "needs_human",
    gate: null,
    lane: task?.lane ?? null,
    attemptNum: node?.attemptNum ?? null,
    deliveryStage: projected?.deliveryStage ?? null,
  } satisfies Partial<FactoryGraphNode>;
}

export function detail(task: Task, prior?: FactoryNode): FactoryNode {
  const attached = task.source_kind?.startsWith("t3.thread:");
  const agent = task.active_agent;
  const linked = agent?.thread_id || agent?.environment_id ? agent : undefined;
  return {
    ...prior,
    task,
    id: task.id,
    title: task.title,
    updatedAt: task.updated_at ?? prior?.updatedAt ?? "",
    threadId: linked
      ? linked.thread_id || null
      : (prior?.threadId ?? (attached ? task.source_key : null)),
    environmentId: linked
      ? linked.environment_id || null
      : (prior?.environmentId ?? (attached ? task.source_kind.slice("t3.thread:".length) : null)),
    blockedBy: task.blocked_by ?? prior?.blockedBy ?? [],
    unlocksIds: prior?.unlocksIds ?? [],
    display: prior?.display ?? {
      effectivePriority: task.priority ?? "p2",
      blocked: !!task.blocked_by?.length,
      runnable: false,
      unlaunchable: false,
      escalated: task.state === "waiting_human",
    },
  };
}

export function wasSummaryTrimmed(node: Node | undefined): boolean {
  if (!node) return false;
  const rawTurns = node.task.turns ?? [];
  if (node.task.state === "done" && rawTurns.length > SUMMARY_DONE_TURNS_LIMIT) return true;
  if (rawTurns.some((turn) => (turn.brief?.length ?? 0) > SUMMARY_TURN_BRIEF_MAX_CHARS))
    return true;
  return false;
}

function asTodo(node: Node): Todo {
  const { task, threadId, environmentId } = node;
  const doneAt = task.done_at;
  const historicalThreads: Array<{
    thread_id: string;
    environment_id?: string | null;
    role?: string | null;
  }> = [];
  const seenThreads = new Set<string>();
  if (threadId) seenThreads.add(`${environmentId ?? ""}\0${threadId}`);
  for (const turn of task.turns ?? []) {
    if (!turn.thread_id) continue;
    const key = `${turn.environment_id ?? ""}\0${turn.thread_id}`;
    if (seenThreads.has(key)) continue;
    seenThreads.add(key);
    historicalThreads.push({
      thread_id: turn.thread_id,
      ...(turn.environment_id ? { environment_id: turn.environment_id } : {}),
      role: "secondary",
    });
  }
  return {
    id: task.id,
    factoryTask: task,
    title: task.title,
    domain: "factory",
    kind: task.source_kind === "incident" ? "incident" : "task",
    source_key: task.source_key,
    status: task.state,
    triage_state:
      task.state === "unstarted" ? "intake" : task.state === "parked" ? "parked" : "placed",
    mode: task.autonomy === "auto" ? "ship" : "probe",
    project: task.project ?? task.repo,
    landmark: task.landmark,
    priority: task.priority,
    effective_priority: node.display.effectivePriority,
    description: task.brief,
    acceptance: task.acceptance,
    starter_prompt: task.brief,
    blocked_by: node.blockedBy,
    unlocks_count: node.unlocksIds.length,
    t3_thread_id: threadId,
    t3_environment_id: environmentId,
    ...(historicalThreads.length > 0 ? { t3_threads: historicalThreads } : {}),
    t3_status: task.state === "running" ? "running" : null,
    execution:
      task.state === "running" || task.state === "waiting_release"
        ? {
            thread_id: threadId,
            environment_id: environmentId,
            phase: task.state === "running" ? "working" : "proving",
          }
        : null,
    updated_at: node.updatedAt,
    done_at: doneAt ?? (task.state === "done" ? node.updatedAt : null),
    revision: task.revision,
  };
}

function latestTimestamp(values: readonly (string | null | undefined)[]) {
  return values
    .filter((value): value is string => !!value)
    .toSorted((a, b) => (Date.parse(b) || 0) - (Date.parse(a) || 0))[0];
}

const readGraph = Effect.fn("FactoryProjection.graph")(function* (
  client: FactoryClient,
  includeTelemetry = false,
) {
  const page = (cursor?: string) =>
    client.graph(cursor, true, includeTelemetry ? { include_telemetry: true } : {});
  const graph = yield* page();
  const split = (value: Graph) => {
    const all = [...value.nodes, ...value.completedNodes];
    const trashed = all.filter((node) => node.task.state === "trashed");
    return {
      ...value,
      nodes: value.nodes.filter((node) => node.task.state !== "trashed"),
      completedNodes: value.completedNodes.filter((node) => node.task.state !== "trashed"),
      trashedNodes: trashed,
    };
  };
  const initial = split(graph);
  const seen = new Set<string>();
  while (initial.nextCursor) {
    if (seen.has(initial.nextCursor)) return yield* invalid("Factory repeated a graph cursor.");
    seen.add(initial.nextCursor);
    const next = split(yield* page(initial.nextCursor));
    initial.nodes.push(...next.nodes);
    initial.completedNodes.push(...next.completedNodes);
    initial.trashedNodes.push(...next.trashedNodes);
    initial.edges.push(...next.edges);
    initial.nextCursor = next.nextCursor;
  }
  return initial;
});

function healthView(
  graph: Graph | null,
  board: Board | null,
  health: API["Health"] | null,
): FactoryHealth {
  const lanes = health?.lanes ?? board?.lanes ?? [];
  const loops = health?.doom_loop_warnings ?? [];
  const long = health?.auto_no_commit_over_2h ?? [];
  const connected = !!(graph && board && health);
  const items: FactoryHealth["items"][number][] = [];
  if (!connected) {
    const missing = [!graph && "graph", !board && "board", !health && "health"].filter(Boolean);
    items.push({
      key: "factory_unavailable",
      severity: "critical",
      title: "Factory data incomplete",
      summary: "Unavailable: " + missing.join(", ") + ". Counts may be incomplete.",
    });
  }
  for (const taskId of loops)
    items.push({
      key: "doom_loop:" + taskId,
      taskId,
      severity: "warn",
      title: "Repeated failures",
      summary: "This attempt is repeating the same failing action.",
    });
  for (const taskId of long)
    items.push({
      key: "long_auto:" + taskId,
      taskId,
      severity: "warn",
      title: "No commit in two hours",
      summary: "This automatic task has been running for over two hours without a commit.",
    });
  return {
    connected,
    unlaunchableCount: health?.unlaunchable_count ?? board?.unlaunchableCount ?? 0,
    runningCount: board?.running?.length ?? lanes.reduce((sum, lane) => sum + lane.occupied, 0),
    queuedCount: lanes.length
      ? lanes.reduce((sum, lane) => sum + lane.runnable, 0)
      : (board?.autoQueued ?? 0),
    escalatedCount:
      board?.needsYou?.length ??
      board?.escalated ??
      graph?.nodes.filter((n) => n.display.escalated).length ??
      0,
    shippedCount:
      graph?.nodes.filter(
        ({ task }) =>
          task.state === "waiting_release" && !(task.wait_for && "task_ids" in task.wait_for),
      ).length ?? 0,
    doomLoopWarnings: loops.length,
    longAutoWarnings: long.length,
    lanes: lanes.map(({ lane, occupied, capacity, runnable }) => ({
      lane,
      active: occupied,
      cap: capacity,
      queued: runnable,
    })),
    items,
  };
}

interface LocalBinding {
  readonly taskId: string;
  readonly threadId: string;
  readonly environmentId: string;
  readonly turnId: string | null;
  readonly state: string;
}

const decodeIncidentFeed = Schema.decodeSync(FactoryIncidentFeed);

function encodeIncidents(
  feed: API["IncidentFeed"],
  bindings: ReadonlyMap<string, LocalBinding>,
): typeof FactoryIncidentFeed.Encoded {
  const chat = (value: API["IncidentChat"]): typeof FactoryIncidentChat.Encoded => {
    // Factory can list an active turn before it learns which thread runs it.
    const local = value.active ? bindings.get(value.task_id) : undefined;
    const link =
      local?.state === "active" &&
      (!value.turn_id || value.turn_id === local.turnId) &&
      (!value.thread_id || value.thread_id === local.threadId) &&
      (!value.environment_id || value.environment_id === local.environmentId)
        ? local
        : undefined;
    const threadId = value.thread_id || link?.threadId;
    const environmentId = value.environment_id || link?.environmentId;
    return {
      taskId: value.task_id,
      title: value.title,
      state: value.state,
      active: value.active,
      ...(value.role ? { role: value.role } : {}),
      ...(value.turn_id ? { turnId: value.turn_id } : {}),
      ...(threadId ? { threadId } : {}),
      ...(environmentId ? { environmentId } : {}),
      ...(value.thread_bookmark_msg_id
        ? { threadBookmarkMsgId: value.thread_bookmark_msg_id }
        : {}),
      model: value.model
        ? {
            provider: value.model.provider,
            model: value.model.model,
            ...(value.model.service_tier ? { serviceTier: value.model.service_tier } : {}),
          }
        : null,
      startedAt: value.started_at,
      endedAt: value.ended_at,
    };
  };
  const signal = (value: {
    alert_count: number;
    first_seen_at: string;
    last_seen_at: string;
    status: API["CustomerStatus"];
  }) => ({
    status: value.status,
    alertCount: value.alert_count,
    firstSeenAt: value.first_seen_at,
    lastSeenAt: value.last_seen_at,
  });
  const incident = (
    value: API["Incident"],
  ): (typeof FactoryIncidentFeed.Encoded)["incidents"][0] => ({
    id: value.id,
    title: value.title,
    incidentKey: value.incident_key,
    generation: value.generation,
    platform: value.platform,
    status: value.status,
    stage: value.stage,
    openedAt: value.opened_at,
    startedAt: value.started_at,
    containedAt: value.contained_at,
    recoveredAt: value.recovered_at,
    downtimeSeconds: value.downtime_seconds,
    alarmState: value.alarm_state,
    ringAt: value.ring_at,
    emergencyDismissedAt: value.emergency_dismissed_at,
    regions: value.regions,
    alertCount: value.alert_count,
    affectedCustomers: value.affected_customers.map((row) => ({
      customer: row.customer,
      ...signal(row),
      detectors: row.detectors.map((detector) => ({
        detector: detector.detector,
        ...(detector.region ? { region: detector.region } : {}),
        ...signal(detector),
      })),
    })),
    coordination: {
      commander: chat(value.coordination.commander),
      supporting: value.coordination.supporting.map(chat),
      fixes: value.coordination.fixes.map((fix) => ({
        ...chat(fix),
        ...(fix.repo ? { repo: fix.repo } : {}),
        stage: fix.stage,
        sev1FastPath: fix.sev1_fast_path,
        review: fix.review,
        delivery: projectDelivery(fix.delivery),
        audit: fix.audit ? chat(fix.audit) : null,
      })),
      activeFixTaskId: value.coordination.active_fix_task_id,
      edges: value.coordination.edges,
    },
  });
  const { production } = feed;
  return {
    serverTime: feed.server_time,
    production: {
      status: production.status,
      observedAt: production.observed_at,
      ...(production.source ? { source: production.source } : {}),
      runningVms: production.running_vms,
      queuedJobs: production.queued_jobs,
      oldestQueueWaitSeconds: production.oldest_queue_wait_seconds,
      stalledRegions: production.stalled_regions,
      slowQueries: production.slow_queries.map((query) => ({
        name: query.name,
        ...(query.region ? { region: query.region } : {}),
        durationSeconds: query.duration_seconds,
        ...(query.count !== undefined ? { count: query.count } : {}),
      })),
      replicas: production.replicas,
      stale: production.stale,
      converged: production.converged,
    },
    incidents: feed.incidents.map(incident),
  };
}

/** One unreadable field would otherwise fail the whole board on the wire. */
const projectIncidents = (feed: API["IncidentFeed"], bindings: ReadonlyMap<string, LocalBinding>) =>
  Effect.try({
    try: () => decodeIncidentFeed(encodeIncidents(feed, bindings)),
    catch: (cause) =>
      new FactoryError({ status: 503, message: "Invalid Factory incident feed.", cause }),
  }).pipe(
    Effect.tapError((error) => Effect.logWarning(error.message, { error })),
    Effect.orElseSucceed(() => null),
  );

const activeBindingsQuery = (sql: SqlClient.SqlClient) =>
  sql<
    LocalBinding & { attemptNum: number }
  >`SELECT factory_task_id taskId, thread_id threadId, environment_id environmentId, attempt_num attemptNum,
      state, json_extract(lease_json,'$.turn.id') turnId
    FROM factory_leases WHERE state IN ('launching','active','cancelling')`;

const addCoveredIncidentTasks = (covered: Set<string>, item: API["Incident"]) => {
  covered.add(item.id);
  for (const support of item.coordination.supporting) covered.add(support.task_id);
  for (const fix of item.coordination.fixes) covered.add(fix.task_id);
};

/**
 * Older Factory servers cap `GET /v1/incidents` across open and closed outages alike.
 * Resolve any open or undismissed emergency missing from the feed via `GET /v1/incidents/{id}`
 * so an active outage can never drop off the HUD or War Room.
 */
const backfillMissingOpenIncidents = Effect.fn("FactoryProjection.backfillMissingOpenIncidents")(
  function* (
    client: FactoryClient,
    feed: API["IncidentFeed"],
    board: Board | null,
    nodes: ReadonlyMap<string, FactoryNode>,
    onGap?: () => void,
  ) {
    const listed = Array.isArray(feed.incidents) ? feed.incidents : [];
    const covered = new Set<string>();
    const byId = new Set<string>();
    for (const item of listed) {
      byId.add(item.id);
      addCoveredIncidentTasks(covered, item);
    }
    const missing = new Set<string>();
    for (const task of board?.emergencies ?? []) {
      if (task.state !== "trashed" && !covered.has(task.id)) missing.add(task.id);
    }
    for (const node of nodes.values()) {
      const task = node.task;
      if (
        task.is_emergency &&
        !task.done_duplicate_of &&
        task.state !== "done" &&
        task.state !== "trashed" &&
        !covered.has(task.id)
      ) {
        missing.add(task.id);
      }
    }
    if (missing.size === 0) return feed;
    const resolved = yield* Effect.forEach(
      [...missing],
      (taskId) =>
        client.incident(taskId).pipe(
          Effect.catch((error) =>
            Effect.sync(() => {
              if (error.status !== 404) onGap?.();
              return null;
            }),
          ),
        ),
      { concurrency: 4 },
    );
    const added: API["Incident"][] = [];
    for (const entry of resolved) {
      for (const item of entry?.incidents ?? []) {
        if (byId.has(item.id)) continue;
        byId.add(item.id);
        addCoveredIncidentTasks(covered, item);
        added.push(item);
      }
    }
    return added.length > 0 ? { ...feed, incidents: [...listed, ...added] } : feed;
  },
);

/**
 * Synthesizes a fast UnifiedIncidentFeed from production health and already-cached emergency
 * tasks when the upstream `/v1/incidents` query times out or is unavailable.
 */
export function synthesizeIncidentFeed(input: {
  readonly environmentId: EnvironmentId;
  readonly serverTime: string;
  readonly production: ProductionHealthWire | null;
  readonly board: Board | null | undefined;
  readonly nodes: ReadonlyMap<string, FactoryNode> | undefined;
  readonly bindings: ReadonlyMap<string, LocalBinding>;
  readonly recentHours?: number;
  readonly limit?: number;
}): UnifiedIncidentFeed {
  const production: ProductionHealthSnapshot = input.production
    ? projectProductionHealth(input.production)
    : {
        status: "unknown",
        observedAt: null,
        runningVms: null,
        queuedJobs: null,
        oldestQueueWaitSeconds: null,
        stalledRegions: [],
        slowQueries: [],
        replicas: [],
        stale: true,
        converged: null,
      };
  const nowMs = Date.parse(input.serverTime);
  const cutoffMs =
    input.recentHours !== undefined && Number.isFinite(nowMs)
      ? nowMs - input.recentHours * 3_600_000
      : null;
  const leads = new Map<string, Task>();
  for (const task of input.board?.emergencies ?? []) {
    if (task.state !== "trashed" && !task.done_duplicate_of) {
      leads.set(task.id, task);
    }
  }
  for (const node of input.nodes?.values() ?? []) {
    const task = node.task;
    if (!task.is_emergency || task.state === "trashed" || task.done_duplicate_of) continue;
    if (task.state !== "done" || !task.emergency_dismissed_at) {
      if (!leads.has(task.id)) leads.set(task.id, task);
      continue;
    }
    if (cutoffMs !== null) {
      const doneAt = Date.parse(task.done_at ?? task.updated_at ?? "");
      if (Number.isFinite(doneAt) && doneAt >= cutoffMs && !leads.has(task.id)) {
        leads.set(task.id, task);
      }
    }
  }
  const chatOf = (task: Task): UnifiedIncidentChat => {
    const activeTurn = [...(task.turns ?? [])].reverse().find((turn) => turn.state === "active");
    const latestStartedTurn =
      activeTurn ?? [...(task.turns ?? [])].reverse().find((turn) => Boolean(turn.started_at));
    const active = Boolean(task.active_agent || activeTurn || task.state === "running");
    const local = active ? input.bindings.get(task.id) : undefined;
    const turnId = task.active_agent?.turn_id ?? activeTurn?.id ?? latestStartedTurn?.id;
    const rawThreadId =
      task.active_agent?.thread_id ?? activeTurn?.thread_id ?? latestStartedTurn?.thread_id;
    const rawEnvId =
      task.active_agent?.environment_id ??
      activeTurn?.environment_id ??
      latestStartedTurn?.environment_id;
    const role = task.active_agent?.role ?? activeTurn?.role ?? latestStartedTurn?.role;
    const link =
      local?.state === "active" &&
      (!turnId || turnId === local.turnId) &&
      (!rawThreadId || rawThreadId === local.threadId) &&
      (!rawEnvId || rawEnvId === local.environmentId)
        ? local
        : undefined;
    const threadId = rawThreadId || link?.threadId;
    const envId = rawEnvId || link?.environmentId;
    const bookmark =
      task.active_agent?.thread_bookmark_msg_id ??
      activeTurn?.thread_bookmark_msg_id ??
      latestStartedTurn?.thread_bookmark_msg_id;
    return {
      taskId: task.id,
      title: task.title,
      state: task.state,
      active,
      ...(role ? { role } : {}),
      ...(turnId ? { turnId } : {}),
      ...(threadId ? { threadId: ThreadId.make(threadId) } : {}),
      ...(envId ? { environmentId: EnvironmentId.make(envId) } : {}),
      ...(bookmark ? { threadBookmarkMsgId: bookmark } : {}),
      model: null,
      startedAt: latestStartedTurn?.started_at ?? null,
      endedAt: latestStartedTurn?.ended_at ?? null,
    };
  };
  const incidents: UnifiedIncident[] = [];
  for (const task of leads.values()) {
    const startedAt = task.created_at ?? task.updated_at ?? input.serverTime;
    const recoveredAt = task.state === "done" ? (task.done_at ?? task.updated_at ?? null) : null;
    const status: UnifiedIncidentStatus =
      recoveredAt !== null
        ? "recovered"
        : task.emergency_phase && task.emergency_phase !== "active_fire"
          ? "contained"
          : production.status === "stalled" && !production.stale
            ? "stalled"
            : "degraded";
    const stage: UnifiedIncidentStage =
      status === "recovered"
        ? "recovered"
        : status === "contained"
          ? "contained"
          : task.state === "waiting_release"
            ? "deploying"
            : "diagnosing";
    const startMs = Date.parse(startedAt);
    const endMs = recoveredAt ? Date.parse(recoveredAt) : nowMs;
    const downtimeSeconds =
      Number.isFinite(startMs) && Number.isFinite(endMs)
        ? Math.max(0, (endMs - startMs) / 1000)
        : 0;
    const waitTaskIds = task.wait_for && "task_ids" in task.wait_for ? task.wait_for.task_ids : [];
    const fixes: UnifiedIncidentFix[] = [];
    const edges: UnifiedIncidentEdge[] = [];
    for (const fixId of waitTaskIds) {
      const fixTask = input.nodes?.get(fixId)?.task;
      if (!fixTask || fixTask.is_emergency) continue;
      const fixStage: UnifiedIncidentFixStage =
        fixTask.state === "done"
          ? mergedSha(fixTask)
            ? "merged"
            : "closed"
          : fixTask.state === "waiting_release"
            ? "deploying"
            : fixTask.state === "running"
              ? "patching"
              : fixTask.state === "waiting_human" || fixTask.state === "parked"
                ? "blocked"
                : "queued";
      fixes.push({
        ...chatOf(fixTask),
        ...(fixTask.repo ? { repo: fixTask.repo } : {}),
        stage: fixStage,
        sev1FastPath: false,
        review: "none",
        delivery: projectDelivery(fixTask.delivery),
        audit: null,
      });
      edges.push({ from: task.id, to: fixTask.id, kind: "repaired_by" });
    }
    incidents.push({
      id: task.id,
      title: task.title,
      incidentKey: task.incident_key ?? task.id,
      generation: typeof task.generation === "number" ? task.generation : 1,
      platform: false,
      status,
      stage,
      openedAt: startedAt,
      startedAt,
      containedAt: null,
      recoveredAt,
      downtimeSeconds,
      alarmState: task.alarm_state || "none",
      ringAt: task.alarm_fire_at ?? null,
      emergencyDismissedAt: task.emergency_dismissed_at ?? null,
      regions: [...production.stalledRegions],
      alertCount: 0,
      affectedCustomers: [],
      coordination: {
        commander: chatOf(task),
        supporting: [],
        fixes,
        activeFixTaskId: fixes[0]?.taskId ?? null,
        edges,
      },
    });
  }
  const openRank = (item: UnifiedIncident) =>
    item.status === "recovered" ? 1 : item.status === "contained" ? 0.5 : 0;
  incidents.sort(
    (a, b) =>
      openRank(a) - openRank(b) ||
      (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0) ||
      a.id.localeCompare(b.id),
  );
  const capped =
    input.limit !== undefined
      ? [
          ...incidents.filter((item) => item.status !== "recovered" || !item.emergencyDismissedAt),
          ...incidents
            .filter((item) => item.status === "recovered" && Boolean(item.emergencyDismissedAt))
            .slice(0, input.limit),
        ]
      : incidents;
  return {
    environmentId: input.environmentId,
    serverTime: input.serverTime,
    production,
    incidents: capped,
  };
}

/** Reads the unified incident feed with a bounded timeout, falling back to production health + cached emergencies when slow. */
export const readUnifiedIncidents = Effect.fn("FactoryProjection.readUnifiedIncidents")(function* (
  client: FactoryClient,
  environmentId: EnvironmentId,
  options?: {
    readonly recentHours?: number;
    readonly limit?: number;
    readonly timeoutMs?: number;
    readonly skipUpstream?: boolean;
    readonly allowFallback?: boolean;
    readonly onUpstreamFailure?: () => void;
    readonly onUpstreamSuccess?: () => void;
    /** The feed is live but an open emergency missing from it could not be looked up. */
    readonly onGap?: () => void;
    readonly coverage?: {
      readonly board: Board | null | undefined;
      readonly nodes: ReadonlyMap<string, FactoryNode>;
      readonly serverTime: string;
    };
    readonly fallback?: {
      readonly board: Board | null | undefined;
      readonly nodes: ReadonlyMap<string, FactoryNode>;
      readonly serverTime: string;
    };
  },
) {
  const coverage = options?.coverage ?? options?.fallback;
  const fallbackEnabled =
    coverage !== undefined && (options?.allowFallback ?? options?.fallback !== undefined);
  const loadBindings = Effect.gen(function* () {
    const maybeSql = yield* Effect.serviceOption(SqlClient.SqlClient);
    const bindings = Option.isSome(maybeSql)
      ? yield* activeBindingsQuery(maybeSql.value).pipe(Effect.orElseSucceed(() => []))
      : [];
    return new Map(bindings.map((binding) => [binding.taskId, binding]));
  });
  const synthesizeFallback = Effect.gen(function* () {
    const [production, bindingByTask] = yield* Effect.all(
      [
        client.productionHealth().pipe(
          Effect.timeout(800),
          Effect.orElseSucceed(() => null),
        ),
        loadBindings,
      ],
      { concurrency: 2 },
    );
    return synthesizeIncidentFeed({
      environmentId,
      serverTime: coverage!.serverTime,
      production,
      board: coverage!.board,
      nodes: coverage!.nodes,
      bindings: bindingByTask,
      ...(options?.recentHours !== undefined ? { recentHours: options.recentHours } : {}),
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
    });
  });
  if (options?.skipUpstream && fallbackEnabled) {
    return yield* synthesizeFallback;
  }
  const upstream = client
    .incidents({
      ...(options?.recentHours !== undefined ? { recent_hours: options.recentHours } : {}),
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
    })
    .pipe(
      options?.timeoutMs !== undefined ? Effect.timeout(options.timeoutMs) : (effect) => effect,
      Effect.mapError((cause) =>
        isFactoryError(cause)
          ? cause
          : new FactoryError({ status: 503, message: "Factory incidents timed out", cause }),
      ),
    );
  const feed = yield* upstream.pipe(
    Effect.tap(() => Effect.sync(() => options?.onUpstreamSuccess?.())),
    Effect.flatMap((wire) =>
      Effect.gen(function* () {
        const covered = coverage
          ? yield* backfillMissingOpenIncidents(
              client,
              wire,
              coverage.board ?? null,
              coverage.nodes,
              options?.onGap,
            )
          : wire;
        const bindingByTask = yield* loadBindings;
        const validated = yield* projectIncidents(covered, bindingByTask);
        return validated
          ? ({ environmentId, ...validated } satisfies UnifiedIncidentFeed)
          : projectIncidentFeed(covered, environmentId);
      }),
    ),
    Effect.catch((error) => {
      const transient = !isFactoryError(error) || error.status >= 500 || error.status === 429;
      if (transient) options?.onUpstreamFailure?.();
      if (!transient || !fallbackEnabled) return Effect.fail(error);
      return synthesizeFallback;
    }),
  );
  return feed;
});

/** Resolve one outage (or an absorbed fire / repair task) directly from Factory. */
export const readIncident = Effect.fn("FactoryProjection.readIncident")(function* (
  client: FactoryClient,
  taskId: string,
) {
  const feed = yield* client.incident(taskId).pipe(
    Effect.catchIf(
      (error) => error.status === 404,
      () => Effect.succeed(null),
    ),
  );
  if (!feed) return null;
  const maybeSql = yield* Effect.serviceOption(SqlClient.SqlClient);
  const bindings = Option.isSome(maybeSql)
    ? yield* activeBindingsQuery(maybeSql.value).pipe(Effect.orElseSucceed(() => []))
    : [];
  const bindingByTask = new Map(bindings.map((binding) => [binding.taskId, binding]));
  return yield* projectIncidents(feed, bindingByTask);
});

export const read = Effect.fn("FactoryProjection.read")(function* (
  client: FactoryClient,
  localEnvironmentId: EnvironmentId,
  options?: { readonly includeTelemetry?: boolean; readonly includeIncidents?: boolean },
) {
  const sql = yield* SqlClient.SqlClient;
  const fetchIncidents = options?.includeIncidents !== false;
  const [graph, board, health, incidents] = yield* Effect.all(
    [
      readGraph(client, options?.includeTelemetry).pipe(Effect.orElseSucceed(() => null)),
      client.board().pipe(Effect.orElseSucceed(() => null)),
      client.health().pipe(Effect.orElseSucceed(() => null)),
      fetchIncidents
        ? client.incidents({ limit: 100 }).pipe(Effect.orElseSucceed(() => null))
        : Effect.succeed(null),
    ],
    { concurrency: 4 },
  );
  const nodes = new Map<string, FactoryNode>();
  const trashed = new Map<string, FactoryNode>();
  for (const node of graph?.trashedNodes ?? []) {
    if (!trashed.has(node.id)) trashed.set(node.id, node);
  }
  for (const node of [...(graph?.nodes ?? []), ...(graph?.completedNodes ?? [])]) {
    if (!nodes.has(node.id)) nodes.set(node.id, detail(node.task, node));
  }
  if (board) {
    for (const bucket of [
      board.tasks,
      board.queuePinnedTasks,
      board.ready,
      board.running,
      board.sleeping,
      board.waitingRelease,
      board.needsYou,
      board.emergencies,
      board.turnsWarnings,
    ]) {
      for (const task of bucket ?? []) {
        const target = task.state === "trashed" ? trashed : nodes;
        const other = target === nodes ? trashed : nodes;
        const prior = target.get(task.id) ?? other.get(task.id);
        other.delete(task.id);
        target.set(task.id, detail({ ...prior?.task, ...task }, prior));
      }
    }
  }
  const openDownstreamByTask = new Map<string, Set<string>>();
  const addBlock = (from: string, to: string) => {
    const target = nodes.get(to);
    if (from === to || !target || target.task.state === "done" || target.task.state === "trashed")
      return;
    const downstream = openDownstreamByTask.get(from) ?? new Set<string>();
    downstream.add(to);
    openDownstreamByTask.set(from, downstream);
  };
  for (const edge of graph?.edges ?? []) {
    if (edge.kind === "blocks") addBlock(edge.from, edge.to);
  }
  for (const node of graph?.nodes ?? []) {
    for (const from of node.blockedBy ?? []) addBlock(from, node.id);
  }
  for (const node of nodes.values()) {
    for (const from of node.task.blocked_by ?? []) addBlock(from, node.id);
    for (const to of node.unlocksIds) addBlock(node.id, to);
  }
  for (const node of nodes.values())
    node.unlocksIds = [...(openDownstreamByTask.get(node.id) ?? [])];
  const bindings = yield* activeBindingsQuery(sql);
  for (const b of bindings) {
    const node = nodes.get(b.taskId);
    if (
      node?.task.state === "running" &&
      node.threadId === b.threadId &&
      node.environmentId === b.environmentId
    )
      node.attemptNum = b.attemptNum;
  }
  const bindingByTask = new Map(bindings.map((binding) => [binding.taskId, binding]));
  const fullIncidents = incidents
    ? yield* backfillMissingOpenIncidents(client, incidents, board, nodes)
    : null;
  const incidentFeed = fullIncidents ? yield* projectIncidents(fullIncidents, bindingByTask) : null;
  const historyEntries = board?.lineup.history ?? [];
  const historyNodes = historyEntries.flatMap((entry) => {
    const node = nodes.get(entry.task_id) ?? trashed.get(entry.task_id);
    if (!node) return [];
    const binding = bindingByTask.get(entry.task_id);
    if (
      !node.threadId &&
      binding &&
      (!node.environmentId || node.environmentId === binding.environmentId)
    ) {
      node.threadId = binding.threadId;
      node.environmentId = binding.environmentId;
    }
    return [{ entry, node }];
  });
  const threadIds = [
    ...new Set(
      historyNodes.flatMap(({ node }) =>
        node.threadId && node.environmentId === localEnvironmentId ? [node.threadId] : [],
      ),
    ),
  ];
  const threadActivity = threadIds.length
    ? yield* sql<{
        threadId: string;
        lastMessageAt: string | null;
        threadUpdatedAt: string | null;
      }>`SELECT t.thread_id threadId, max(m.created_at) lastMessageAt, t.updated_at threadUpdatedAt
        FROM orchestration_v2_projection_threads t
        LEFT JOIN orchestration_v2_projection_messages m ON m.thread_id=t.thread_id
        WHERE t.thread_id IN (SELECT value FROM json_each(${encodeJson(threadIds)}))
        GROUP BY t.thread_id, t.updated_at`
    : [];
  const activityByThread = new Map(threadActivity.map((row) => [row.threadId, row]));
  const lineupHistory = historyNodes
    .map(({ entry, node }) => {
      const thread =
        node.threadId && node.environmentId === localEnvironmentId
          ? activityByThread.get(node.threadId)
          : undefined;
      const lastMessageAt = latestTimestamp([thread?.lastMessageAt, thread?.threadUpdatedAt]);
      const task = node.task;
      const outcome = doneOutcome(task);
      const lastActivityAt =
        latestTimestamp([
          lastMessageAt,
          node.updatedAt,
          entry.last_removed_at,
          entry.last_added_at,
        ]) ?? node.updatedAt;
      return {
        nodeId: node.id,
        title: node.title,
        ...(task.landmark ? { landmark: task.landmark } : {}),
        state: task.state,
        ...(outcome ? { doneOutcome: outcome } : {}),
        ...(task.autonomy ? { autonomy: task.autonomy } : {}),
        ...(task.lane !== undefined ? { lane: task.lane } : {}),
        ...(task.priority ? { priority: task.priority } : {}),
        project: task.project ?? task.repo ?? null,
        starterPrompt: task.brief ?? null,
        threadId: node.threadId ? ThreadId.make(node.threadId) : null,
        environmentId: node.environmentId ? EnvironmentId.make(node.environmentId) : null,
        firstAddedAt: entry.first_added_at,
        lastAddedAt: entry.last_added_at,
        lastRemovedAt: entry.last_removed_at,
        lastReason: entry.last_reason,
        lastActivityAt,
        updatedAt: node.updatedAt,
        revision: task.revision ?? null,
      };
    })
    .toSorted(
      (a, b) =>
        (Date.parse(b.lastActivityAt) || 0) - (Date.parse(a.lastActivityAt) || 0) ||
        a.nodeId.localeCompare(b.nodeId),
    );
  const pool = health?.pool ?? board?.pool;
  const slots =
    board || pool
      ? {
          used: pool?.occupied ?? board?.lanes.reduce((n, l) => n + l.occupied, 0) ?? 0,
          cap: pool?.global_capacity ?? board?.lanes.reduce((n, l) => n + l.capacity, 0) ?? 0,
        }
      : { used: null, cap: null };
  return {
    nodes,
    trashed,
    edges: graph?.edges ?? [],
    board,
    view: board ? boardView(board, nodes, openDownstreamByTask) : undefined,
    lineupHistory,
    slots,
    health: healthView(graph, board, health),
    incidentFeed,
  };
});
export type Snapshot = Effect.Success<ReturnType<typeof read>>;

export const fromCheckIn = (t: Todo) => personal(t) || t.kind === "incident";
export const personal = (t: Todo) => t.kind === "goal" || taskDomain(t) === "personal";

export const asPersonal = (t: Todo): Todo => ({
  ...t,
  domain: t.kind === "incident" ? "factory" : "personal",
});

export function join(checkin: Source, factory: Snapshot): Source {
  const moved = new Map(
    [...factory.nodes.values(), ...factory.trashed.values()]
      .filter(({ task }) => task.source_kind === "t3.personal")
      .map(({ task }) => [task.source_key, task.id]),
  );
  const originals = new Map(
    [
      ...checkin.nodes,
      ...(checkin.completed ?? checkin.completed_nodes ?? []),
      ...(checkin.trashed ?? []),
    ].map((t) => [t.id, t]),
  );
  const keep = (t: Todo) => fromCheckIn(t) && !factory.nodes.has(t.id) && !moved.has(t.id);
  const personalRows = (rows: readonly Todo[]): Todo[] =>
    rows.filter(keep).map((t) => ({
      ...asPersonal(t),
      blocks: t.blocks?.filter((id) => !factory.nodes.has(id)),
    }));
  const nodes = personalRows(checkin.nodes);
  const completed = personalRows(checkin.completed ?? checkin.completed_nodes ?? []);
  const trashed = [...(checkin.trashed ?? [])].filter(keep).map(asPersonal);
  const personalIds = new Set([...nodes, ...completed].map((t) => t.id));
  for (const node of factory.nodes.values()) {
    const original =
      node.task.source_kind === "t3.personal" && !node.threadId && node.task.source_key
        ? originals.get(node.task.source_key)
        : undefined;
    const todo = asTodo(node);
    (node.task.state === "done" ? completed : nodes).push(
      original
        ? {
            ...todo,
            t3_thread_id: original.t3_thread_id,
            t3_environment_id: original.t3_environment_id,
            t3_threads: [...(original.t3_threads ?? []), ...(todo.t3_threads ?? [])],
          }
        : todo,
    );
  }
  for (const node of factory.trashed.values()) {
    const original =
      node.task.source_kind === "t3.personal" && !node.threadId && node.task.source_key
        ? originals.get(node.task.source_key)
        : undefined;
    const todo = asTodo(node);
    trashed.push(
      original
        ? {
            ...todo,
            t3_thread_id: original.t3_thread_id,
            t3_environment_id: original.t3_environment_id,
            t3_threads: [...(original.t3_threads ?? []), ...(todo.t3_threads ?? [])],
          }
        : todo,
    );
  }
  // Factory parent edges point to children. T3 derives the reverse edge from parentId.
  const edges = [
    ...[...checkin.edges, ...(checkin.completed_edges ?? [])]
      .map((e) => ({
        ...e,
        from: moved.get(e.from) ?? e.from,
        to: moved.get(e.to) ?? e.to,
      }))
      .filter((e) => personalIds.has(e.to) || (e.kind !== "blocks" && personalIds.has(e.from))),
    ...factory.edges.filter((e) => e.kind === "blocks"),
  ];
  return {
    ok: true,
    generated_at: checkin.generated_at,
    nodes,
    completed,
    trashed,
    edges,
    factory,
    open_cursor: checkin.open_cursor,
    completed_cursor: checkin.completed_cursor,
    active_slots: factory.slots,
  };
}
