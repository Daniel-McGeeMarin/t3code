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
      role: replica.role,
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

function turnFields(task: Task) {
  const wait = task.wait_for;
  const agent = task.active_agent;
  return {
    ...deliveryFields(task),
    autoStart: task.auto_start ?? false,
    starterTurn: task.starter_turn ?? null,
    turns: (task.turns ?? []).map((turn) => ({
      id: turn.id,
      taskId: turn.task_id,
      turnSeq: turn.turn_seq,
      role: turn.role,
      brief: turn.brief ?? null,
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
    turnsTotal: task.turns_total ?? 0,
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
): FactoryTaskSnapshot {
  const prUrl = task.pr_url ?? task.delivery?.pr_url;
  const prNumber = task.pr_number ?? task.delivery?.pr_number;
  return {
    id: task.id,
    title: task.title,
    state: task.state,
    blockingDownstreamCount,
    ...(task.autonomy ? { autonomy: task.autonomy } : {}),
    ...(prUrl !== undefined ? { prUrl } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
    repo: task.repo ?? null,
    brief: task.brief ?? null,
    acceptance: task.acceptance ?? null,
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
    (tasks ?? []).map((t) =>
      snapshot({ ...nodes?.get(t.id)?.task, ...t }, openDownstreamByTask?.get(t.id)?.size),
    );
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

export function fields(node: FactoryNode | undefined, mode: Todo["mode"], status?: string) {
  const task = node?.task;
  const autonomy =
    task?.autonomy ?? (mode === "ship" ? "auto" : mode === "probe" ? "human" : "unclassified");
  const fields = task ? turnFields(task) : undefined;
  return {
    ...(task && fields
      ? {
          state: task.state,
          factoryTask: snapshot(task, node?.unlocksIds.length, fields),
          ...fields,
        }
      : {}),
    autonomy,
    escalated: task ? task.state === "waiting_human" : status === "needs_human",
    gate: null,
    lane: task?.lane ?? null,
    attemptNum: node?.attemptNum ?? null,
    deliveryStage: fields?.deliveryStage ?? null,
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

function asTodo(node: Node): Todo {
  const { task, threadId, environmentId } = node;
  const doneAt = task.done_at;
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
  ) {
    if (!Array.isArray(feed.incidents)) return feed;
    const covered = new Set<string>();
    const byId = new Set<string>();
    for (const item of feed.incidents) {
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
      (taskId) => client.incident(taskId).pipe(Effect.orElseSucceed(() => null)),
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
    return added.length > 0 ? { ...feed, incidents: [...feed.incidents, ...added] } : feed;
  },
);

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
  options?: { readonly includeTelemetry?: boolean },
) {
  const sql = yield* SqlClient.SqlClient;
  const [graph, board, health, incidents] = yield* Effect.all(
    [
      readGraph(client, options?.includeTelemetry).pipe(Effect.orElseSucceed(() => null)),
      client.board().pipe(Effect.orElseSucceed(() => null)),
      client.health().pipe(Effect.orElseSucceed(() => null)),
      client.incidents({ limit: 100 }).pipe(Effect.orElseSucceed(() => null)),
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
            t3_threads: original.t3_threads,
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
            t3_threads: original.t3_threads,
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
