import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  FactoryGraphEdge,
  FactoryClusterCounts,
  FactoryGraphResponse,
  taskDomain,
  type FactoryGraphNode,
  type ThreadStage,
} from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Task } from "./FactoryClient.ts";
import * as FactoryProjection from "./FactoryProjection.ts";
import { compact } from "./ThreadLedger.ts";
import { record } from "./CheckInSource.ts";
import { decode, type SourceIO } from "./SourceIO.ts";

const text = Schema.optional(Schema.NullOr(Schema.String));
const ids = Schema.optional(Schema.NullOr(Schema.Array(Schema.String)));
const task = {
  id: Schema.NonEmptyString,
  title: Schema.String,
  landmark: text,
  description: text,
  kind: text,
  icon: text,
  starter_prompt: text,
  priority: text,
};
export const todo = Schema.Struct({
  ...record.fields,
  ...task,
  project: text,
  parent_todo_id: text,
  effective_priority: text,
  summary: text,
  notes: text,
  t3_summary: text,
  thread_title: text,
  t3_thread_title: text,
  detail_loaded: Schema.optional(Schema.Boolean),
  has_starter_prompt: Schema.optional(Schema.Boolean),
  t3_status: text,
  done_at: text,
  completed_at: text,
  acceptance: text,
  context_packet: text,
  report_ref: text,
  report_summary: text,
  completion_note: text,
  revision: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Int]))),
  proposed_prereqs: Schema.optional(Schema.NullOr(Schema.Array(Schema.Struct(task)))),
  blocks: ids,
  // The graph returns IDs. The list and mutation receipts return blocker summaries.
  blocked_by: Schema.optional(
    Schema.NullOr(
      Schema.Array(Schema.Union([Schema.String, Schema.Struct({ id: Schema.String })])),
    ),
  ),
  depends_on: ids,
  retires: ids,
  unlocks_ids: ids,
  unlocks_count: Schema.optional(Schema.Int),
  origin: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        kind: Schema.Literals(["chat", "incident", "system", "legacy"]),
        threadId: Schema.optionalKey(Schema.String),
        environmentId: Schema.optionalKey(Schema.String),
        incidentKey: Schema.optionalKey(Schema.String),
        prUrl: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});
export type Todo = typeof todo.Type & { readonly factoryTask?: Task };

const readGraph = decode(
  "Check-In graph",
  Schema.Struct({
    ok: Schema.Literal(true),
    generated_at: text,
    summary: Schema.optional(Schema.Boolean),
    open_total: Schema.optional(Schema.Int),
    open_cursor: text,
    completed_total: Schema.optional(Schema.Int),
    completed_cursor: text,
    cluster_counts: Schema.optional(FactoryClusterCounts),
    nodes: Schema.Array(todo),
    completed: Schema.optional(Schema.Array(todo)),
    completed_nodes: Schema.optional(Schema.Array(todo)),
    trashed: Schema.optional(Schema.Array(todo)),
    trashed_nodes: Schema.optional(Schema.Array(todo)),
    edges: Schema.Array(FactoryGraphEdge),
    completed_edges: Schema.optional(Schema.Array(FactoryGraphEdge)),
    leverage_ranking: Schema.optional(Schema.Array(Schema.Struct({ id: Schema.String }))),
    intake_count: Schema.optional(Schema.Int),
    active_slots: Schema.optional(FactoryGraphResponse.fields.activeSlots),
  }),
);
export const list = decode(
  "Check-In list",
  Schema.Struct({ ok: Schema.Literal(true), todos: Schema.Array(todo) }),
);
export const receipt = decode("Check-In", Schema.Struct({ ok: Schema.Literal(true), todo }));

export const searchPage = decode(
  "Check-In search",
  Schema.Struct({
    ok: Schema.Literal(true),
    items: Schema.Array(todo),
    total: Schema.Int,
    next_cursor: Schema.NullOr(Schema.String),
    query: Schema.String,
  }),
);

export const byThread = (
  io: SourceIO,
  threadId: string,
  environmentId: EnvironmentId,
  sourceKey?: string,
) => {
  const params = new URLSearchParams({
    thread_id: threadId,
    environment_id: environmentId,
    include_done: "1",
  });
  if (sourceKey) params.set("source_key", sourceKey);
  return io.todo("GET", "/by-thread?" + params).pipe(
    Effect.catchIf(
      (error) => error.status === 404,
      () => io.todo("GET", "?owner=all&status=all"),
    ),
    Effect.flatMap(list),
  );
};

export const load = Effect.fn("FactoryGraph.load")(function* (
  io: SourceIO,
  includeIds: readonly string[] = [],
  completedCursor?: string,
  completedLimit = 50,
) {
  const include = includeIds.length ? "&include_ids=" + includeIds.join(",") : "";
  const cursor = completedCursor ? "&completed_cursor=" + encodeURIComponent(completedCursor) : "";
  return yield* io
    .todo(
      "GET",
      "/graph?include_parked=1&include_trashed=1&summary=1&open_limit=500&completed_limit=" +
        completedLimit +
        include +
        cursor,
    )
    .pipe(
      Effect.flatMap(readGraph),
      Effect.map((graph) => {
        const trashed = [
          ...(graph.trashed ?? []),
          ...(graph.trashed_nodes ?? []),
          ...graph.nodes.filter((t) => t.status === "trashed"),
          ...(graph.completed ?? []).filter((t) => t.status === "trashed"),
          ...(graph.completed_nodes ?? []).filter((t) => t.status === "trashed"),
        ];
        const trashedIds = new Set(trashed.map((t) => t.id));
        return {
          ...graph,
          nodes: graph.nodes.filter((t) => t.status !== "trashed"),
          completed: graph.completed?.filter((t) => t.status !== "trashed"),
          completed_nodes: graph.completed_nodes?.filter((t) => t.status !== "trashed"),
          trashed: [...new Map(trashed.map((t) => [t.id, t])).values()],
          edges: graph.edges.filter((e) => !trashedIds.has(e.from) && !trashedIds.has(e.to)),
          completed_edges: graph.completed_edges?.filter(
            (e) => !trashedIds.has(e.from) && !trashedIds.has(e.to),
          ),
        };
      }),
      Effect.catchIf(
        (error) => error.status === 404,
        () =>
          io.hub("todos", "list", "--owner", "all", "--status", "all").pipe(
            Effect.flatMap(list),
            Effect.map(({ todos }): Effect.Success<ReturnType<typeof readGraph>> => ({
              ok: true,
              nodes: todos.filter((t) => t.status !== "done" && t.status !== "trashed"),
              completed: todos
                .filter((t) => t.status === "done")
                .toSorted((a, b) =>
                  (b.done_at ?? b.updated_at ?? "").localeCompare(a.done_at ?? a.updated_at ?? ""),
                ),
              trashed: todos.filter((t) => t.status === "trashed"),
              edges: [],
            })),
          ),
      ),
    );
});

export type Source = Effect.Success<ReturnType<typeof load>> & {
  readonly factory?: FactoryProjection.Snapshot;
};

export function threadLandmark(title: string) {
  const name = compact(title, 32).trim();
  return !name || /^(?:new|untitled)(?: chat| thread| conversation)?$/i.test(name)
    ? undefined
    : name;
}

export function taskLinks(t: Todo) {
  const links = [];
  if (t.execution?.thread_id)
    links.push({ thread_id: t.execution.thread_id, environment_id: t.execution.environment_id });
  if (t.t3_thread_id)
    links.push({ thread_id: t.t3_thread_id, environment_id: t.t3_environment_id });
  return [...links, ...(t.t3_threads ?? [])].filter((link) => !!link.thread_id);
}

const NON_OWNING_THREAD_ROLES = new Set([
  "related",
  "reference",
  "reviewer",
  "watcher",
  "secondary",
]);

function sameLinkEnvironment(a?: string | null, b?: string | null) {
  return !a || !b || a === b;
}

function isNonOwningRole(role?: string | null) {
  return Boolean(role && NON_OWNING_THREAD_ROLES.has(role.trim().toLowerCase()));
}

function owningRoleRank(role?: string | null) {
  switch (role?.trim().toLowerCase()) {
    case "primary":
      return 3;
    case "lead":
      return 2;
    case "agent":
    case "prep":
      return 1;
    default:
      return 0;
  }
}

// Single source of truth for the task's owning thread link (shared by completion, Lineup, and graph display).
// Priority: active execution > explicit primary > lead > agent/prep > legacy t3_thread_id (unless marked non-owning).
function owningTaskLink(t: Todo): { thread_id: string; environment_id?: string | null } | null {
  if (t.execution?.thread_id) {
    return {
      thread_id: t.execution.thread_id,
      environment_id: t.execution.environment_id ?? null,
    };
  }
  const threads = t.t3_threads ?? [];
  let best: (typeof threads)[number] | null = null;
  let bestRank = 0;
  for (const link of threads) {
    if (!link.thread_id) continue;
    const rank = owningRoleRank(link.role);
    if (rank > bestRank) {
      best = link;
      bestRank = rank;
    } else if (
      rank > 0 &&
      rank === bestRank &&
      link.thread_id === t.t3_thread_id &&
      sameLinkEnvironment(link.environment_id, t.t3_environment_id) &&
      best?.thread_id !== t.t3_thread_id
    ) {
      best = link;
    }
  }
  if (best) {
    return { thread_id: best.thread_id, environment_id: best.environment_id ?? null };
  }
  if (
    t.t3_thread_id &&
    !threads.some(
      (l) =>
        l.thread_id === t.t3_thread_id &&
        sameLinkEnvironment(l.environment_id, t.t3_environment_id) &&
        isNonOwningRole(l.role),
    )
  ) {
    return { thread_id: t.t3_thread_id, environment_id: t.t3_environment_id ?? null };
  }
  return null;
}

// Only the current execution (or its primary/owning thread link) owns completion and Lineup identity.
// Links marked related/reference/reviewer/watcher/secondary never own completion, and a link on
// another machine never owns local completion.
export function primaryTaskThread(t: Todo, environmentId: EnvironmentId) {
  const link = owningTaskLink(t);
  if (!link?.thread_id) return null;
  const machine =
    link.environment_id ??
    taskLinks(t).find((l) => l.thread_id === link.thread_id && l.environment_id)?.environment_id;
  return machine && machine !== environmentId ? null : link.thread_id;
}

export function settlementTask(t: Todo, owner: string | null) {
  if (
    !owner ||
    t.owner !== owner ||
    t.status === "done" ||
    typeof t.revision !== "number" ||
    !["task", "lever", "goal", "commitment", "errand"].includes(t.kind ?? "")
  )
    return null;
  return { landmark: t.landmark?.trim() || t.title, revision: t.revision };
}

export function tasks(source: Source) {
  const records = new Map<string, Todo>();
  for (const t of [...source.nodes, ...(source.completed ?? source.completed_nodes ?? [])])
    if (!records.has(t.id)) records.set(t.id, t);
  return [...records.values()];
}

export interface LocalThread {
  id: string;
  title?: string;
  project: string | null;
  status: string;
  stage: ThreadStage | null;
  isFactory?: number | boolean;
  updatedAt: string;
}

function taskFields(t: Pick<Todo, keyof typeof task>) {
  const kind: FactoryGraphNode["kind"] =
    t.kind === "goal" || t.kind === "lever" || t.kind === "incident" || t.kind === "errand"
      ? t.kind
      : "task";
  return {
    id: t.id,
    title: t.title,
    landmark: t.landmark ?? null,
    kind,
    icon: t.icon ?? null,
    priority: t.priority ?? "p2",
    starterPrompt: t.starter_prompt ?? null,
    description: t.description ?? "",
  };
}

function projectRecords(
  source: Source,
  environmentId: EnvironmentId,
  updatedAt: string,
  local: ReadonlyMap<string, LocalThread>,
  includeParked: boolean,
  neighborhood = false,
  options?: { readonly summary?: boolean; readonly onlyNodeId?: string },
) {
  const records = tasks(source).filter(
    (t) => t.status === "done" || includeParked || t.triage_state !== "parked",
  );
  const indexed = new Map(records.map((t) => [t.id, t]));
  const edges = new Map<string, FactoryGraphEdge>();
  const next = new Map<string, Set<string>>();
  const previous = new Map<string, Set<string>>();
  function add(from: string, to: string, kind: FactoryGraphEdge["kind"]) {
    if (kind === "blocks" && source.factory?.nodes.has(to) && !source.factory.nodes.has(from))
      return;
    if (from === to || (!neighborhood && (!indexed.has(from) || !indexed.has(to)))) return;
    edges.set(JSON.stringify([from, to, kind]), { from, to, kind });
    if (kind !== "blocks") return;
    const targets = next.get(from) ?? new Set<string>();
    targets.add(to);
    next.set(from, targets);
    if (indexed.get(from)?.status !== "done") {
      const blockers = previous.get(to) ?? new Set<string>();
      blockers.add(from);
      previous.set(to, blockers);
    }
  }
  for (const edge of [...source.edges, ...(source.completed_edges ?? [])])
    add(edge.from, edge.to, edge.kind);
  for (const t of records) {
    for (const id of t.blocks ?? []) add(t.id, id, "blocks");
    for (const ref of [...(t.depends_on ?? []), ...(t.blocked_by ?? [])])
      add(typeof ref === "string" ? ref : ref.id, t.id, "blocks");
    for (const id of t.retires ?? []) add(t.id, id, "retires");
    if (t.parent_todo_id) add(t.id, t.parent_todo_id, "parent");
  }

  const onlyNodeId = options?.onlyNodeId;
  const ranking: { id: string; count: number; lever: boolean }[] = [];
  const nodes: FactoryGraphNode[] = [];
  const completedNodes: FactoryGraphNode[] = [];
  for (const t of records) {
    if (onlyNodeId && t.id !== onlyNodeId) continue;
    const links = taskLinks(t);
    const attempt = t.execution;
    const ownerLink = owningTaskLink(t);
    const primary = primaryTaskThread(t, environmentId);
    const link =
      ownerLink ??
      links.find(
        (l) => (!l.environment_id || l.environment_id === environmentId) && local.has(l.thread_id),
      ) ??
      links[0];
    const topLevelTitle = t.thread_title || t.t3_thread_title || null;
    const topLevelTitleMatchesLink =
      !link ||
      (attempt?.thread_id
        ? link.thread_id === attempt.thread_id &&
          sameLinkEnvironment(link.environment_id, attempt.environment_id)
        : !t.t3_thread_id ||
          (link.thread_id === t.t3_thread_id &&
            sameLinkEnvironment(link.environment_id, t.t3_environment_id) &&
            !t.t3_threads?.some(
              (l) =>
                l.thread_id === link.thread_id &&
                !sameLinkEnvironment(l.environment_id, link.environment_id) &&
                Boolean(topLevelTitle) &&
                l.thread_title === topLevelTitle,
            )));
    const machine = link
      ? link.environment_id
        ? EnvironmentId.make(link.environment_id)
        : environmentId
      : null;
    const thread = machine === environmentId && link ? local.get(link.thread_id) : undefined;
    const slot = Number(t.active_slot);
    const complete = t.status === "done";
    let unlocksIds = t.unlocks_ids;
    if (!unlocksIds || complete) {
      const reachable = new Set(next.get(t.id));
      for (const id of reachable) for (const other of next.get(id) ?? []) reachable.add(other);
      reachable.delete(t.id);
      unlocksIds = [...reachable].toSorted();
    }
    if (!source.leverage_ranking && !complete && t.kind !== "goal") {
      const count = unlocksIds.filter((id) => {
        const goal = indexed.get(id);
        return goal?.kind === "goal" && (goal.priority === "p0" || goal.priority === "p1");
      }).length;
      if (count) ranking.push({ id: t.id, count, lever: t.kind === "lever" });
    }
    const summary = options?.summary === true;
    const factoryNode = source.factory?.nodes.get(t.id);
    const projectedFactory = FactoryProjection.fields(
      factoryNode,
      t.mode,
      thread?.status,
      summary ? { summary: true } : undefined,
    );
    const trimmedFactory =
      summary &&
      (FactoryProjection.wasSummaryTrimmed(factoryNode) ||
        (projectedFactory.turns !== undefined &&
          (projectedFactory.turnsTotal ?? 0) > projectedFactory.turns.length));
    (complete ? completedNodes : nodes).push({
      ...taskFields(t),
      ...projectedFactory,
      origin: t.origin ?? null,
      detailLoaded: t.detail_loaded !== false && !trimmedFactory,
      hasStarterPrompt: Boolean(
        t.has_starter_prompt || t.starter_prompt?.trim() || t.context_packet?.trim(),
      ),
      threadTitle:
        thread?.title ||
        t.t3_threads?.find(
          (l) =>
            l.thread_id === link?.thread_id &&
            sameLinkEnvironment(l.environment_id, link?.environment_id) &&
            l.thread_title,
        )?.thread_title ||
        (topLevelTitleMatchesLink ? topLevelTitle : null) ||
        null,
      domain: taskDomain(t),
      ...(t.owner ? { owner: t.owner } : {}),
      status: t.status,
      triageState:
        t.triage_state === "intake" || t.triage_state === "parked" ? t.triage_state : "placed",
      effectivePriority: t.effective_priority ?? t.priority ?? "p2",
      mode: t.mode === "ship" ? "ship" : "probe",
      activeSlot:
        t.kind !== "errand" && Number.isInteger(slot) && slot >= 1 && slot <= 4 ? slot : null,
      ...(!complete && t.triage_state !== "parked" && t.queue_top_at
        ? { queueTopAt: t.queue_top_at }
        : {}),
      ...(!complete && t.triage_state !== "parked" && t.crammed_at
        ? { crammedAt: t.crammed_at }
        : {}),
      unlocksIds,
      unlocksCount: complete ? unlocksIds.length : (t.unlocks_count ?? unlocksIds.length),
      blockedBy:
        source.factory?.nodes.get(t.id)?.blockedBy ??
        (complete
          ? []
          : [
              ...new Set([
                ...(previous.get(t.id) ?? []),
                ...(t.blocked_by ?? [])
                  .map((b) => (typeof b === "string" ? b : b.id))
                  .filter((id) => indexed.get(id)?.status !== "done"),
              ]),
            ]),
      parentId: t.parent_todo_id ?? null,
      project: t.project || thread?.project || null,
      description: t.description || t.notes || t.detail || t.summary || t.t3_summary || "",
      acceptance: t.acceptance || null,
      contextPacket: t.context_packet || null,
      reportSummary: t.report_summary || t.completion_note || null,
      reportRef: t.report_ref ?? null,
      proposedPrereqs: (t.proposed_prereqs ?? []).map(taskFields),
      execution: attempt
        ? {
            attemptId: attempt.attempt_id ?? null,
            environmentId: attempt.environment_id
              ? EnvironmentId.make(attempt.environment_id)
              : null,
            threadId: attempt.thread_id ? ThreadId.make(attempt.thread_id) : null,
            phase: attempt.phase,
          }
        : null,
      threadId: link ? ThreadId.make(link.thread_id) : null,
      environmentId: machine,
      threadStatus: thread?.status ?? t.t3_status ?? null,
      ...(thread?.stage && thread.isFactory && thread.id === primary
        ? { threadStage: thread.stage }
        : {}),
      deadlineAt: t.deadline || t.due_at || null,
      doneAt: t.done_at || t.completed_at || (complete ? t.updated_at : null) || null,
      updatedAt: t.updated_at ?? thread?.updatedAt ?? updatedAt,
      revision: t.revision ?? null,
    });
  }
  return {
    ...(source.factory ? { factoryHealth: source.factory.health } : {}),
    nodes,
    completedNodes,
    ...(source.open_total !== undefined ? { openTotal: source.open_total } : {}),
    ...(source.open_cursor !== undefined ? { openCursor: source.open_cursor } : {}),
    ...(source.completed_total !== undefined ? { completedTotal: source.completed_total } : {}),
    ...(source.completed_cursor !== undefined ? { completedCursor: source.completed_cursor } : {}),
    ...(source.cluster_counts ? { clusterCounts: source.cluster_counts } : {}),
    edges: [...edges.values()],
    leverageRanking: (
      source.leverage_ranking ??
      ranking.sort(
        (a, b) =>
          b.count - a.count || Number(b.lever) - Number(a.lever) || a.id.localeCompare(b.id),
      )
    )
      .map((r) => r.id)
      .filter((id) => indexed.has(id)),
    intakeCount: source.intake_count ?? nodes.filter((t) => t.triageState === "intake").length,
  };
}

export function project(
  source: Source,
  environmentId: EnvironmentId,
  updatedAt: string,
  local: ReadonlyMap<string, LocalThread>,
  includeParked: boolean,
  neighborhood = false,
  options?: { readonly summary?: boolean; readonly onlyNodeId?: string },
) {
  const view = projectRecords(
    source,
    environmentId,
    updatedAt,
    local,
    includeParked,
    neighborhood,
    options,
  );
  if (!source.trashed?.length) return view;
  const trashed = projectRecords(
    {
      ...source,
      nodes: source.trashed,
      completed: [],
      completed_nodes: [],
      trashed: [],
      edges: [],
      completed_edges: [],
    },
    environmentId,
    updatedAt,
    local,
    true,
    true,
    options,
  ).nodes;
  return { ...view, trashedNodes: trashed };
}
