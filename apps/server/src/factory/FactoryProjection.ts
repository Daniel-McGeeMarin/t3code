import {
  EnvironmentId,
  ThreadId,
  taskDomain,
  type FactoryHealth,
  type FactoryGraphNode,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { API, FactoryClient } from "./FactoryClient.ts";
import type { Source, Todo, LocalThread } from "./GraphSource.ts";
import { encodeJson, invalid } from "./ThreadLedger.ts";

type Node = API["GraphNode"];
export type FactoryNode = Node & {
  origin?: FactoryGraphNode["origin"];
  attemptNum?: number;
  deliveryStage?: API["DeliveryStage"];
};

function restoreThreadAttachment(node: FactoryNode): FactoryNode {
  if (!node.task.source_kind?.startsWith("t3.thread:")) return node;
  const origin = node.task.origin;
  if (origin?.kind === "chat" && origin.thread_id && origin.environment_id) {
    node.threadId ??= origin.thread_id;
    node.environmentId ??= origin.environment_id;
  } else if (!origin) {
    node.threadId ??= node.task.source_key;
    node.environmentId ??= node.task.source_kind.slice("t3.thread:".length);
  }
  return node;
}

export function fields(node: FactoryNode | undefined, mode: Todo["mode"], status?: string) {
  const task = node?.task;
  const autonomy =
    task?.autonomy ?? (mode === "ship" ? "auto" : mode === "probe" ? "human" : "unclassified");
  const gate = task?.gate;
  const outcome = task?.done?.outcome;
  return {
    autonomy,
    escalated:
      task?.state !== "done" &&
      status !== "settled" &&
      status !== "archived" &&
      // An andon is an ask for a person, including one a bound thread raised on a human task.
      (status === "needs_human" ||
        gate?.kind === "andon" ||
        (autonomy === "auto" && gate?.kind === "retry_limit")),
    gate: gate
      ? {
          kind: gate.kind,
          question: gate.question,
          raisedAt: gate.raised_at,
          options: gate.options.map(({ id, effect }) => ({
            id,
            label: id,
            effect,
            recommended: id === gate.recommended,
          })),
        }
      : null,
    lane: task?.lane ?? null,
    attemptNum: node?.attemptNum ?? null,
    deliveryStage:
      outcome === "merged" || outcome === "superseded" ? outcome : (node?.deliveryStage ?? null),
  } satisfies Partial<FactoryGraphNode>;
}

export function detail(task: API["Task"]): FactoryNode {
  return restoreThreadAttachment({
    task,
    id: task.id,
    title: task.title,
    origin: task.origin
      ? {
          kind: task.origin.kind,
          ...(task.origin.thread_id ? { threadId: task.origin.thread_id } : {}),
          ...(task.origin.environment_id ? { environmentId: task.origin.environment_id } : {}),
          ...(task.origin.incident_key ? { incidentKey: task.origin.incident_key } : {}),
          ...(task.origin.pr_url ? { prUrl: task.origin.pr_url } : {}),
        }
      : null,
    updatedAt: task.updated_at,
    threadId: null,
    environmentId: null,
    parentId: task.parent_id ?? null,
    blockedBy: task.blocked_by ?? [],
    unlocksIds: [],
    display: {
      effectivePriority: task.priority,
      blocked: !!task.blocked_by?.length,
      runnable: false,
      unlaunchable: false,
      escalated: false,
    },
  });
}

function asTodo(node: Node): Todo {
  const { task, threadId, environmentId } = node;
  const doneAt = (task as API["Task"] & { done_at?: string | null }).done_at;
  return {
    id: task.id,
    factoryTask: task,
    origin: task.origin
      ? {
          kind: task.origin.kind,
          ...(task.origin.thread_id ? { threadId: task.origin.thread_id } : {}),
          ...(task.origin.environment_id ? { environmentId: task.origin.environment_id } : {}),
          ...(task.origin.incident_key ? { incidentKey: task.origin.incident_key } : {}),
          ...(task.origin.pr_url ? { prUrl: task.origin.pr_url } : {}),
        }
      : null,
    title: task.title,
    domain: "factory",
    kind: task.source_kind === "incident" ? "incident" : "task",
    source_key: task.source_key,
    status: task.state,
    triage_state:
      task.state === "received" ? "intake" : task.state === "parked" ? "parked" : "placed",
    mode: task.autonomy === "auto" ? "ship" : "probe",
    project: task.project ?? task.repo,
    landmark: task.landmark,
    priority: task.priority,
    effective_priority: node.display.effectivePriority,
    description: task.brief,
    acceptance: task.acceptance,
    starter_prompt: task.brief,
    blocked_by: node.blockedBy,
    parent_todo_id: node.parentId,
    t3_thread_id: threadId,
    t3_environment_id: environmentId,
    t3_status: task.state === "running" ? "running" : null,
    execution:
      task.state === "running" || task.state === "shipped"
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

const readGraph = Effect.fn("FactoryProjection.graph")(function* (client: FactoryClient) {
  const graph = yield* client.graph(undefined, true);
  const split = (value: API["Graph"]) => {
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
    const next = split(yield* client.graph(initial.nextCursor, true));
    initial.nodes.push(...next.nodes);
    initial.completedNodes.push(...next.completedNodes);
    initial.trashedNodes.push(...next.trashedNodes);
    initial.edges.push(...next.edges);
    initial.nextCursor = next.nextCursor;
  }
  return initial;
});

function healthView(
  graph: API["Graph"] | null,
  board: API["Board"] | null,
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
    runningCount:
      board?.factoryRunning.length ?? lanes.reduce((sum, lane) => sum + lane.occupied, 0),
    queuedCount: lanes.length
      ? lanes.reduce((sum, lane) => sum + lane.runnable, 0)
      : (board?.autoQueued ?? 0),
    escalatedCount: board?.escalated ?? graph?.nodes.filter((n) => n.display.escalated).length ?? 0,
    shippedCount: graph?.nodes.filter((n) => n.task.state === "shipped").length ?? 0,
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

export const read = Effect.fn("FactoryProjection.read")(function* (client: FactoryClient) {
  const sql = yield* SqlClient.SqlClient;
  const [graph, board, health] = yield* Effect.all(
    [
      readGraph(client).pipe(Effect.orElseSucceed(() => null)),
      client.board().pipe(Effect.orElseSucceed(() => null)),
      client.health().pipe(Effect.orElseSucceed(() => null)),
    ],
    { concurrency: 3 },
  );
  const nodes = new Map<string, FactoryNode>();
  const trashed = new Map<string, FactoryNode>();
  for (const node of graph?.trashedNodes ?? []) {
    if (!trashed.has(node.id)) trashed.set(node.id, node);
  }
  for (const node of [
    ...(graph?.nodes ?? []),
    ...(graph?.completedNodes ?? []),
    ...(board?.needsYou ?? []),
  ]) {
    restoreThreadAttachment(node);
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  }
  // The v1 graph has no attempt or delivery fields. Never attach a prior lease to a retry.
  const bindings = yield* sql<{
    taskId: string;
    threadId: string;
    environmentId: string;
    attemptNum: number;
    intent: string | null;
    stage: API["ShipReceipt"]["stage"] | null;
  }>`SELECT factory_task_id taskId, thread_id threadId, environment_id environmentId,
    attempt_num attemptNum, json_extract(receipt_json,'$.intent_id') intent,
    json_extract(receipt_json,'$.stage') stage FROM factory_leases
    WHERE state IN ('launching','active','cancelling','shipped')`;
  for (const b of bindings) {
    const node = nodes.get(b.taskId);
    if (!node) continue;
    if (
      node.task.state === "running" &&
      node.threadId === b.threadId &&
      node.environmentId === b.environmentId
    )
      node.attemptNum = b.attemptNum;
    if (node.task.state === "shipped" && b.intent === node.task.delivery_intent_id && b.stage) {
      node.attemptNum = b.attemptNum;
      node.deliveryStage = b.stage;
    }
  }
  const bindingByTask = new Map(bindings.map((binding) => [binding.taskId, binding]));
  const historyEntries = board?.lineup.history ?? [];
  const historyNodes = historyEntries.flatMap((entry) => {
    const node = nodes.get(entry.task_id) ?? trashed.get(entry.task_id);
    if (!node) return [];
    restoreThreadAttachment(node);
    const binding = bindingByTask.get(entry.task_id);
    if (!node.threadId && binding) {
      node.threadId = binding.threadId;
      node.environmentId = binding.environmentId;
    }
    return [{ entry, node }];
  });
  const threadIds = [
    ...new Set(
      historyNodes.flatMap(({ node }) =>
        node.threadId && node.environmentId ? [node.threadId] : [],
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
        node.threadId && node.environmentId ? activityByThread.get(node.threadId) : undefined;
      const lastMessageAt = latestTimestamp([thread?.lastMessageAt, thread?.threadUpdatedAt]);
      const task = node.task;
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
        ...(task.done?.outcome ? { doneOutcome: task.done.outcome } : {}),
        ...(task.autonomy ? { autonomy: task.autonomy } : {}),
        ...(task.lane !== undefined ? { lane: task.lane } : {}),
        priority: task.priority,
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
        revision: task.revision,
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
    lineupHistory,
    slots,
    health: healthView(graph, board, health),
  };
});
export type Snapshot = Effect.Success<ReturnType<typeof read>>;

export function attention(
  snapshot: Snapshot,
  local: ReadonlyMap<string, LocalThread>,
  environmentId: string,
): Snapshot {
  const status = (node: Node) =>
    node.environmentId === environmentId && node.threadId
      ? local.get(node.threadId)?.status
      : undefined;
  const board = snapshot.board;
  const escalatedCount = [...snapshot.nodes.values()].filter(
    (node) => fields(node, undefined, status(node)).escalated,
  ).length;
  return {
    ...snapshot,
    health: snapshot.nodes.size ? { ...snapshot.health, escalatedCount } : snapshot.health,
    board: board && {
      ...board,
      needsYou: board.needsYou.filter((node) => {
        const state = status(node);
        return state !== "settled" && state !== "archived";
      }),
    },
  };
}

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
      node.task.source_kind === "t3.personal" &&
      !node.threadId &&
      (!node.task.origin || node.task.origin.kind === "legacy")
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
      node.task.source_kind === "t3.personal" &&
      !node.threadId &&
      (!node.task.origin || node.task.origin.kind === "legacy")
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
