import {
  EnvironmentId,
  FactoryGraphEdge,
  FactoryGraphResponse,
  ThreadId,
  taskDomain,
  type FactoryGraphNode,
  type ThreadStage,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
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
});
export type Todo = typeof todo.Type;

const readGraph = decode(
  "Check-In graph",
  Schema.Struct({
    ok: Schema.Literal(true),
    generated_at: text,
    nodes: Schema.Array(todo),
    completed: Schema.optional(Schema.Array(todo)),
    completed_nodes: Schema.optional(Schema.Array(todo)),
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

export const load = Effect.fn("FactoryGraph.load")(function* (io: SourceIO) {
  return yield* io.todo("GET", "/graph?include_parked=1&completed_limit=250").pipe(
    Effect.flatMap(readGraph),
    Effect.catchIf(
      (error) => error.status !== 401,
      () =>
        io.hub("todos", "list", "--owner", "all", "--status", "all").pipe(
          Effect.flatMap(list),
          Effect.map(({ todos }): Effect.Success<ReturnType<typeof readGraph>> => ({
            ok: true,
            nodes: todos.filter((t) => t.status !== "done"),
            completed: todos
              .filter((t) => t.status === "done")
              .toSorted((a, b) =>
                (b.done_at ?? b.updated_at ?? "").localeCompare(a.done_at ?? a.updated_at ?? ""),
              )
              .slice(0, 250),
            edges: [],
          })),
        ),
    ),
  );
});

type Source = Effect.Success<ReturnType<typeof load>>;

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

// Only the current execution (or its legacy primary link) owns completion.
// A thread in the related list may belong to a different machine or a past cycle.
export function primaryTaskThread(t: Todo, environmentId: EnvironmentId) {
  const link = t.execution?.thread_id
    ? t.execution
    : t.t3_thread_id
      ? { thread_id: t.t3_thread_id, environment_id: t.t3_environment_id }
      : t.t3_threads?.find((l) => l.role === "primary");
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

export function project(
  source: Source,
  environmentId: EnvironmentId,
  updatedAt: string,
  local: ReadonlyMap<string, LocalThread>,
  includeParked: boolean,
) {
  const records = tasks(source).filter(
    (t) => t.status === "done" || includeParked || t.triage_state !== "parked",
  );
  const indexed = new Map(records.map((t) => [t.id, t]));
  const edges = new Map<string, FactoryGraphEdge>();
  const next = new Map<string, Set<string>>();
  const previous = new Map<string, Set<string>>();
  function add(from: string, to: string, kind: FactoryGraphEdge["kind"]) {
    if (from === to || !indexed.has(from) || !indexed.has(to)) return;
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

  const ranking: { id: string; count: number; lever: boolean }[] = [];
  const nodes: FactoryGraphNode[] = [];
  const completedNodes: FactoryGraphNode[] = [];
  for (const t of records) {
    const links = taskLinks(t);
    const attempt = t.execution;
    const primary = primaryTaskThread(t, environmentId);
    const link = attempt?.thread_id
      ? links[0]
      : (links.find((l) => l.thread_id === primary && local.has(l.thread_id)) ??
        links.find(
          (l) =>
            (!l.environment_id || l.environment_id === environmentId) && local.has(l.thread_id),
        ) ??
        links[0]);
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
    (complete ? completedNodes : nodes).push({
      ...taskFields(t),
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
      blockedBy: complete
        ? []
        : [
            ...new Set([
              ...(previous.get(t.id) ?? []),
              ...(t.blocked_by ?? [])
                .map((b) => (typeof b === "string" ? b : b.id))
                .filter((id) => indexed.get(id)?.status !== "done"),
            ]),
          ],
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
    nodes,
    completedNodes,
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
