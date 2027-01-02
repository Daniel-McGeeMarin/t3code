import {
  taskDomain,
  type FactoryGraphEdge,
  type FactoryGetTaskResult,
  type FactoryGraphNode,
  type FactoryGraphResponse,
  type FactorySearchTasksInput,
  type FactorySearchTasksResult,
  type FactoryTaskSearchMatch,
  type TaskDomain,
} from "@t3tools/contracts/factory";
import { type EnvironmentId, type ProjectId } from "@t3tools/contracts/baseSchemas";
import { matchesFactoryTaskQuery } from "@t3tools/shared/factorySearch";
import { foldSearchQuery } from "@t3tools/shared/paletteSearch";
import { mSource, msg, type M } from "gt-i18n";
import { workflowOneLine } from "../workflows.ts";

// A tech tree reads top to bottom: what is proved, what can run now, what waits on it, what is shelved.
const taskBands = ["completed", "frontier", "blocked", "parked"] as const;
export type TaskBand = (typeof taskBands)[number];
export type Task = FactoryGraphNode;

interface TaskRows {
  readonly items: readonly Task[];
  readonly matches: Readonly<Record<string, FactoryTaskSearchMatch>>;
  readonly total: number | undefined;
  readonly settledQuery: string;
}
const emptyRows: TaskRows = { items: [], matches: {}, total: undefined, settledQuery: "" };

interface TaskPages {
  readonly scope: string;
  readonly query: string;
  readonly cursor: string | null;
  readonly page: FactorySearchTasksResult | null;
  readonly previous: TaskRows;
  readonly shown: TaskRows;
}

// A related query can keep the last rows on screen, but it must start its own pagination.
export function taskPageRequest(
  input: FactorySearchTasksInput,
  start: string | null,
  state?: TaskPages,
): TaskPages {
  const { q: query = "", ...filters } = input;
  const scope = JSON.stringify([filters, start]);
  if (state?.scope === scope && state.query === query) return state;
  const before = foldSearchQuery(state?.shown.settledQuery ?? "");
  const current = foldSearchQuery(query);
  const keep =
    state?.scope === scope &&
    before &&
    current &&
    (before.startsWith(current) || current.startsWith(before));
  return {
    scope,
    query,
    cursor: start,
    page: null,
    previous: emptyRows,
    shown: keep ? state.shown : emptyRows,
  };
}

export function receiveTaskPage(
  state: TaskPages,
  page: FactorySearchTasksResult | null,
): TaskPages {
  if (!page || state.page === page) return state;
  const rows = new Map(state.previous.items.map((node) => [node.id, node]));
  const matches = { ...state.previous.matches };
  for (const node of page.items) {
    rows.set(node.id, node);
    delete matches[node.id];
  }
  return {
    ...state,
    page,
    shown: {
      items: [...rows.values()],
      matches: { ...matches, ...page.matches },
      total: page.total,
      settledQuery: state.query,
    },
  };
}

export function nextTaskPage(state: TaskPages): TaskPages | null {
  const cursor = state.page?.nextCursor;
  return cursor && cursor !== state.cursor
    ? { ...state, cursor, previous: state.shown, page: null }
    : null;
}

/** A summary row can carry its turn count without the turns, or leave its details out. */
export function needsTaskDetail(task: Task) {
  return task.detailLoaded === false || (task.turnsTotal ?? 0) > (task.turns?.length ?? 0);
}

const turnCount = (task: Task) => Math.max(task.turnsTotal ?? 0, task.turns?.length ?? 0);

/** Above zero when `a` is the newer copy of a task. Zero when nothing tells them apart. */
function compareTaskFreshness(a: Task, b: Task): number {
  // Older servers send an unordered string revision, so only numbers compare.
  if (typeof a.revision === "number" && typeof b.revision === "number" && a.revision !== b.revision)
    return a.revision - b.revision;
  return Date.parse(a.updatedAt) - Date.parse(b.updatedAt) || turnCount(a) - turnCount(b);
}

/** The whole text where a summary left it out or cut it short with an ellipsis. */
function wholeText(shown: string | null, whole: string | null): string | null {
  if (!whole || !shown) return shown || whole;
  return shown.endsWith("…") && whole.startsWith(shown.slice(0, -1)) ? whole : shown;
}

function mergeTurns(live: Task["turns"], detail: Task["turns"]): Task["turns"] {
  if (!detail?.length || !live) return live ?? detail;
  const turns = new Map(detail.map((turn) => [turn.id, turn]));
  for (const turn of live)
    turns.set(turn.id, {
      ...turn,
      brief: wholeText(turn.brief, turns.get(turn.id)?.brief ?? null),
    });
  return [...turns.values()].sort((a, b) => a.turnSeq - b.turnSeq);
}

/**
 * Joins a listed task with its fetched detail. The newer copy owns the task's state; a newer
 * summary takes only the prose and earlier turns it left out. Such a task keeps
 * `detailLoaded: false`, so an edit never saves the older prose over what the summary omits.
 */
export function mergeTaskDetail(live: Task, detail: Task): Task {
  const fresher = compareTaskFreshness(live, detail);
  if (fresher < 0) return detail;
  // The chat moves without touching the task, and the list polls more often than the detail.
  if (!(fresher > 0)) {
    const { threadStage: _stage, ...rest } = detail;
    return {
      ...rest,
      threadStatus: live.threadStatus,
      ...(live.threadStage ? { threadStage: live.threadStage } : {}),
    };
  }
  if (!needsTaskDetail(live)) return live;
  const turns = mergeTurns(live.turns, detail.turns);
  return {
    ...live,
    description: wholeText(live.description, detail.description) ?? "",
    acceptance: wholeText(live.acceptance, detail.acceptance),
    contextPacket: wholeText(live.contextPacket, detail.contextPacket),
    starterPrompt:
      live.hasStarterPrompt === false
        ? live.starterPrompt
        : wholeText(live.starterPrompt, detail.starterPrompt),
    reportSummary: wholeText(live.reportSummary, detail.reportSummary),
    ...(turns ? { turns } : {}),
    ...(live.factoryTask
      ? {
          factoryTask: {
            ...live.factoryTask,
            brief: wholeText(live.factoryTask.brief, detail.factoryTask?.brief ?? null),
            acceptance: wholeText(
              live.factoryTask.acceptance,
              detail.factoryTask?.acceptance ?? null,
            ),
            ...(turns ? { turns } : {}),
          },
        }
      : {}),
  };
}

/** Whether the newer copy of `task` still has a link its older detail reported. */
function keepsEdge(edge: FactoryGraphEdge, task: Task, nodes: ReadonlyMap<string, Task>): boolean {
  if (edge.kind === "retires") return true;
  if (edge.kind === "parent")
    return edge.from === task.id
      ? task.parentId === edge.to
      : nodes.get(edge.from)?.parentId === edge.to;
  return edge.to === task.id
    ? task.blockedBy.includes(edge.from)
    : nodes.get(edge.to)?.blockedBy.includes(edge.from) === true;
}

export function mergeTaskPages(
  graph: FactoryGraphResponse,
  pages: readonly Task[],
  detail?: FactoryGetTaskResult | null,
): FactoryGraphResponse {
  if (!pages.length && !detail) return graph;
  const nodes = new Map([...graph.nodes, ...graph.completedNodes].map((n) => [n.id, n]));
  for (const node of pages) if (!nodes.has(node.id)) nodes.set(node.id, node);
  const edges = new Map<string, FactoryGraphEdge>();
  const add = (edge: FactoryGraphEdge) =>
    edges.set(JSON.stringify([edge.kind, edge.from, edge.to]), edge);
  for (const edge of graph.edges) add(edge);
  for (const node of pages) {
    if (node.parentId) add({ from: node.id, to: node.parentId, kind: "parent" });
    for (const from of node.blockedBy) add({ from, to: node.id, kind: "blocks" });
  }
  if (detail) {
    const live = nodes.get(detail.node.id);
    const node = live ? mergeTaskDetail(live, detail.node) : detail.node;
    const outdated = !!live && compareTaskFreshness(live, detail.node) > 0;
    nodes.set(node.id, node);
    for (const edge of detail.edges) if (!outdated || keepsEdge(edge, node, nodes)) add(edge);
  }
  const all = [...nodes.values()];
  return {
    ...graph,
    nodes: all.filter((n) => n.status !== "done"),
    completedNodes: all.filter((n) => n.status === "done"),
    edges: [...edges.values()],
  };
}

export const taskPriorities = ["p0", "p1", "p2", "p3"] as const;
export type GraphFilter = {
  readonly query?: string;
  readonly allOwners: boolean;
  readonly coreOnly: boolean;
  readonly includeParked: boolean;
  /** The graph shows one world at a time: Factory work or Personal goals and tasks. */
  readonly domainScope: TaskDomain;
  /** A Factory `project` cluster, matched without regard to case. Ignored in Personal. */
  readonly cluster?: string | null;
};
export const initialGraphFilter: GraphFilter = {
  allOwners: false,
  coreOnly: false,
  includeParked: true,
  domainScope: "factory",
};
export type TaskPhase =
  | "completed"
  | "working"
  | "proving"
  | "review"
  | "blocked"
  | "parked"
  | "starter"
  | "ready"
  | "intake"
  | "starting"
  | "failed";

/** A person has to act on this task, so it stays prominent even while other tasks block it. */
export function isHumanAttentionTask(node: Task) {
  return (
    node.state === "waiting_human" ||
    node.escalated === true ||
    (!node.state && (node.threadStatus === "needs_human" || node.pauseKind === "mess_report"))
  );
}

/** Pass `blocked` from `openBlockers` when a card's own nested subtasks should not lock it. */
export function taskBand(node: Task, blocked = node.blockedBy.length > 0): TaskBand {
  if (node.doneAt || node.status === "done") return "completed";
  if (node.triageState === "parked") return "parked";
  return blocked && !isHumanAttentionTask(node) && !node.isEmergency ? "blocked" : "frontier";
}

const activePhases: ReadonlySet<TaskPhase> = new Set([
  "working",
  "starting",
  "proving",
  "review",
  "failed",
]);
/**
 * A healthy wait on other tasks: it starts by itself once they finish, so nobody has to look at it.
 * Pass the count from `openBlockers` when a card's own nested subtasks should not count.
 */
export function isDependencyWaitingTask(node: Task, openBlockerCount = node.blockedBy.length) {
  if (openBlockerCount <= 0 || isHumanAttentionTask(node) || node.isEmergency) return false;
  // Without its blockers, the phase says what the task itself is doing.
  const phase = taskPhase(node, false);
  if (phase === "completed" || phase === "parked") return false;
  switch (node.state) {
    case "done":
    case "parked":
    case "trashed":
    case "running":
    case "waiting_release":
    case "sleeping":
      return false;
    case undefined:
      return !activePhases.has(phase);
    default:
      return true;
  }
}

/** A task held only by other tasks. It starts by itself, so the label stays quiet. */
export function dependencyWaitLabel(openBlockerCount: number) {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
  return `Waiting on ${openBlockerCount}`;
}

/**
 * The server maps unstarted Factory work to intake. Give lists, filters and counts
 * one view of those tasks while keeping the original intake state for task actions.
 */
export function listTask(task: Task): Task {
  return taskDomain(task) === "factory" &&
    task.state === "unstarted" &&
    task.triageState === "intake"
    ? { ...task, triageState: "placed" }
    : task;
}

/** Normalizes unstarted Factory intake tasks across a graph index for display and nesting. */
export function listIndex(source: GraphIndex): GraphIndex {
  for (const task of source.tasks.values()) {
    if (listTask(task) !== task) {
      return {
        ...source,
        tasks: new Map(Array.from(source.tasks, ([id, node]) => [id, listTask(node)] as const)),
      };
    }
  }
  return source;
}

export function taskPhase(node: Task, blocked = node.blockedBy.length > 0): TaskPhase {
  if (taskBand(node) === "completed") return "completed";
  const phase = node.execution?.phase;
  const status = node.threadStatus?.toLowerCase();
  if (node.triageState === "parked" || status === "snoozed") return "parked";
  if (node.escalated) return "blocked";
  if (node.threadStage === "working" || node.threadStage === "shipping") return "working";
  if (node.threadStage === "waiting") return "blocked";
  if (node.threadStage === "plan") return "ready";
  if (node.threadStage === "review") return "review";
  if (status === "failed" || status === "error") return "failed";
  if (phase === "proving" || status === "proving") return "proving";
  if (status === "running" || status === "working" || status === "queued" || status === "preparing")
    return "working";
  if (phase === "starting" && !node.threadId) return "starting";
  if (
    node.status === "review_pending" ||
    phase === "ready_for_review" ||
    status === "ready_for_review" ||
    status === "done" ||
    status === "completed"
  )
    return "review";
  if (blocked || node.status === "blocked" || node.status === "waiting" || status === "needs_human")
    return "blocked";
  if (phase === "working" && !status) return "working";
  if (node.triageState === "intake") return "intake";
  return node.hasStarterPrompt || node.starterPrompt || node.contextPacket ? "starter" : "ready";
}
export function phaseLabel(phase: TaskPhase, m: M = mSource) {
  switch (phase) {
    case "completed":
      return m(msg("Completed"));
    case "working":
      return m(msg("Working"));
    case "starting":
      return m(msg("Starting"));
    case "proving":
      return m(msg("Proving"));
    case "review":
      return m(msg("Ready for review"));
    case "blocked":
      return m(msg("Waiting"));
    case "parked":
      return m(msg("Parked"));
    case "starter":
      return m(msg("Starter ready"));
    case "ready":
      return m(msg("Ready"));
    case "intake":
      return m(msg("Intake"));
    case "failed":
      return m(msg("Failed"));
  }
}
/** A task with a chat or a live run. Everything else is still waiting for someone to start it. */
export function taskStarted(node: Task, phase: TaskPhase = taskPhase(node)) {
  return (
    !!node.threadId ||
    phase === "working" ||
    phase === "starting" ||
    phase === "proving" ||
    phase === "review" ||
    phase === "failed"
  );
}

/** The status chip of a card or subtask row. `blockers` counts open upstream tasks. */
export function taskStatusLabel(
  node: Task,
  {
    phase = taskPhase(node),
    blockers = 0,
    short = false,
  }: { phase?: TaskPhase; blockers?: number; short?: boolean } = {},
  m: M = mSource,
) {
  // Nothing is ever just stuck: a person is needed, or other tasks finish first.
  if (phase === "blocked" && isHumanAttentionTask(node)) return m(msg("Needs you"));
  if (phase === "blocked" && blockers > 0) return dependencyWaitLabel(blockers);
  if (short && phase === "completed") return m(msg("Done"));
  if (short && phase === "review") return m(msg("Review"));
  // A row has no room to say why a task is ready. A card keeps "Starter ready".
  if (
    (phase === "ready" || phase === "intake" || (short && phase === "starter")) &&
    !taskStarted(node, phase)
  )
    return m(msg("Not started"));
  return phaseLabel(phase, m);
}

export function taskIcon(node: Task, singleton = false) {
  const custom = node.icon?.toLowerCase();
  switch (custom) {
    case "goal":
    case "target":
      return "target";
    case "lever":
    case "zap":
      return "zap";
    case "shield-check":
    case "check-circle":
    case "circle-dot":
    case "flame":
      return custom;
    case "incident":
      return "flame";
  }
  if (node.kind === "incident") return taskBand(node) === "completed" ? "shield-check" : "flame";
  if (node.kind === "lever") return "zap";
  if (node.kind === "goal") return "target";
  if (node.kind === "errand") return "check-circle";
  return singleton ? "circle-dot" : "circle";
}

export function taskCardLabel(node: Task, singleton: boolean, m: M = mSource) {
  if (node.kind !== "task") return taskKindLabel(node.kind, m);
  return singleton ? m(msg("Standalone")) : taskKindLabel(node.kind, m);
}

export function taskKindLabel(kind: Task["kind"], m: M = mSource) {
  switch (kind) {
    case "lever":
      return m(msg("Core lever"));
    case "goal":
      return m(msg("Goal"));
    case "errand":
      return m(msg("Errand"));
    case "task":
      return m(msg("Task"));
    case "incident":
      return m(msg("Incident"));
  }
}
export function bandLabel(band: TaskBand, m: M = mSource) {
  switch (band) {
    case "completed":
      return m(msg("Completed & proved"));
    case "frontier":
      return m(msg("Ready & Active"));
    case "blocked":
      return m(msg("Waiting on dependencies"));
    case "parked":
      return m(msg("Parked"));
  }
}

export const clusterTones = [
  "emerald",
  "violet",
  "rose",
  "amber",
  "sky",
  "teal",
  "indigo",
  "orange",
] as const;
export type ClusterTone = (typeof clusterTones)[number];
// Only generic engineering names get a fixed tone. Every other cluster is hashed.
const clusterDefaults: Readonly<Record<string, ClusterTone>> = {
  core: "emerald",
  "r&d": "violet",
  research: "violet",
  stability: "rose",
  reliability: "rose",
  infra: "rose",
  "merge queue": "sky",
  ci: "sky",
  billing: "teal",
  revenue: "teal",
  // The delivery pipeline shares the amber of its sidebar bar.
  pipeline: "amber",
  "customer incidents": "rose",
};
/** The same cluster name always gets the same tone, on every client and in every session. */
export function clusterTone(project: string | null | undefined): ClusterTone | null {
  const key = clusterKey(project);
  if (!key) return null;
  const fixed = clusterDefaults[key];
  if (fixed) return fixed;
  // FNV-1a over UTF-16 units.
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  return clusterTones[(hash >>> 0) % clusterTones.length]!;
}
/** Tone colors for clients without a utility-class palette. Both clear 3:1 on their surface. */
export const clusterToneColors: Readonly<Record<ClusterTone, { light: string; dark: string }>> = {
  emerald: { light: "#059669", dark: "#34d399" },
  violet: { light: "#7c3aed", dark: "#a78bfa" },
  rose: { light: "#e11d48", dark: "#fb7185" },
  amber: { light: "#b45309", dark: "#fbbf24" },
  sky: { light: "#0284c7", dark: "#38bdf8" },
  teal: { light: "#0f766e", dark: "#2dd4bf" },
  indigo: { light: "#4f46e5", dark: "#818cf8" },
  orange: { light: "#c2410c", dark: "#fb923c" },
};

export function landmark(node: Pick<Task, "title" | "landmark">) {
  return node.landmark?.trim() || node.title;
}
export function taskPreview(node: Task) {
  const text =
    (taskBand(node) === "completed" ? node.reportSummary : null) ||
    node.description ||
    node.acceptance ||
    (node.title !== landmark(node) ? node.title : null) ||
    node.starterPrompt ||
    node.contextPacket;
  return (text && workflowOneLine(text)) || node.project;
}
export function graphSubject(
  environmentId: EnvironmentId,
  node: Pick<Task, "id"> & Partial<Pick<Task, "revision">>,
) {
  return {
    environmentId,
    nodeId: node.id,
    ...(typeof node.revision === "number" ? { expectedRevision: node.revision } : {}),
  };
}

export function graphResumeInput(environmentId: EnvironmentId, node: Task) {
  if (
    !node.threadId ||
    (node.environmentId && node.environmentId !== environmentId) ||
    taskBand(node) === "completed" ||
    (node.triageState !== "parked" && node.threadStatus !== "settled")
  )
    return null;
  return {
    ...graphSubject(environmentId, node),
    action: "start" as const,
    resumeThreadId: node.threadId,
  };
}

export interface TaskProject {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}
export function matchTaskProject(
  project: string | null,
  projects: readonly TaskProject[],
  chosen?: ProjectId | null,
) {
  if (chosen && projects.some((p) => p.id === chosen)) return chosen;
  if (!project?.trim()) return projects[0]?.id ?? null;
  const name = project.trim().toLowerCase();
  const matching = projects.find(
    (p) =>
      p.title.toLowerCase() === name ||
      p.workspaceRoot === project.trim() ||
      p.workspaceRoot.toLowerCase().endsWith("/" + name),
  );
  return (matching ?? projects[0])?.id ?? null;
}

export function teammate(node: Task, index: GraphIndex) {
  const owner = node.owner;
  if (!owner || owner === index.primaryOwner) return null;
  return owner.charAt(0).toUpperCase() + owner.slice(1);
}

export interface GraphIndex {
  readonly primaryOwner: string | undefined;
  readonly tasks: ReadonlyMap<string, Task>;
  readonly incoming: ReadonlyMap<string, readonly FactoryGraphEdge[]>;
  readonly outgoing: ReadonlyMap<string, readonly FactoryGraphEdge[]>;
  readonly edges: readonly FactoryGraphEdge[];
}
export function graphIndex(data: FactoryGraphResponse): GraphIndex {
  const tasks = new Map([...data.completedNodes, ...data.nodes].map((n) => [n.id, n]));
  return indexEdges(data.primaryOwner, tasks, data.edges);
}
const graphIndexes = new WeakMap<FactoryGraphResponse, GraphIndex>();

/** `graphIndex`, built once per graph, so a render over the same graph keeps the same index. */
export function getCachedGraphIndex(graph: FactoryGraphResponse): GraphIndex {
  const cached = graphIndexes.get(graph);
  if (cached) return cached;
  const built = graphIndex(graph);
  graphIndexes.set(graph, built);
  return built;
}
function indexEdges(
  primaryOwner: string | undefined,
  tasks: ReadonlyMap<string, Task>,
  links: Iterable<FactoryGraphEdge>,
): GraphIndex {
  const incoming = new Map<string, FactoryGraphEdge[]>();
  const outgoing = new Map<string, FactoryGraphEdge[]>();
  const edges = new Map<string, FactoryGraphEdge>();
  const seen = new Set<string>();
  for (const edge of links) {
    const { from, to } = edge;
    if (from === to || !tasks.has(from) || !tasks.has(to)) continue;
    const key = edgeKey(edge);
    const exact = key + edge.kind;
    if (seen.has(exact)) continue;
    seen.add(exact);
    const prior = edges.get(key);
    // A blocking child has both a structural and a dependency link. Draw one
    // connector while preserving both relations for the inspector.
    if (!prior || edge.kind === "blocks") edges.set(key, edge);
    const list = incoming.get(to) ?? [];
    list.push(edge);
    incoming.set(to, list);
    const targets = outgoing.get(from) ?? [];
    targets.push(edge);
    outgoing.set(from, targets);
  }
  return { primaryOwner, tasks, incoming, outgoing, edges: [...edges.values()] };
}
function edgeKey({ from, to }: FactoryGraphEdge) {
  return JSON.stringify([from, to]);
}

export interface DirectionalTaskChain {
  /** What must finish before this card can. */
  readonly upstreamNodes: ReadonlySet<string>;
  /** What this card unlocks. */
  readonly downstreamNodes: ReadonlySet<string>;
  readonly upstreamEdges: ReadonlySet<string>;
  readonly downstreamEdges: ReadonlySet<string>;
}
/** The blockers above a card and the work below it, keyed like `TaskConnector.key`. */
export function directionalTaskChain(graph: GraphIndex, id: string | null): DirectionalTaskChain {
  const chain = {
    upstreamNodes: new Set<string>(),
    downstreamNodes: new Set<string>(),
    upstreamEdges: new Set<string>(),
    downstreamEdges: new Set<string>(),
  };
  if (id === null || !graph.tasks.has(id)) return chain;
  // Traverse in each direction independently. Crossing from an ancestor
  // to its other dependent would light up siblings instead of the critical path.
  for (const up of [true, false]) {
    const nodes = up ? chain.upstreamNodes : chain.downstreamNodes;
    const edges = up ? chain.upstreamEdges : chain.downstreamEdges;
    const seen = new Set<string>([id]);
    for (const current of seen) {
      const links: readonly FactoryGraphEdge[] =
        (up ? graph.incoming : graph.outgoing).get(current) ?? [];
      for (const edge of links) {
        // A retirement replaces a task. It does not gate it.
        if (edge.kind === "retires") continue;
        edges.add(edgeKey(edge));
        const next = up ? edge.from : edge.to;
        if (next !== id) nodes.add(next);
        seen.add(next);
      }
    }
  }
  return chain;
}

export function leverageLabel(node: Task, index: GraphIndex, resolve: M = mSource) {
  const count = node.unlocksIds.filter(
    (id) => index.tasks.get(id)?.priority.toLowerCase() === "p0",
  ).length;
  const past = taskBand(node) === "completed";
  if (!node.unlocksCount && !count) return null;
  if (count > 0) {
    if (past)
      return count === 1 ? resolve(msg("Unlocked 1 P0")) : resolve(msg`Unlocked ${{ count }} P0s`);
    return count === 1 ? resolve(msg("Unlocks 1 P0")) : resolve(msg`Unlocks ${{ count }} P0s`);
  }
  return past
    ? resolve(msg`Unlocked ${{ count: node.unlocksCount }}`)
    : resolve(msg`Unlocks ${{ count: node.unlocksCount }}`);
}

export interface TaskLayer {
  readonly band: TaskBand;
  readonly rows: readonly (readonly Task[])[];
  readonly count: number;
}
function matchesFilters(node: Task, filter: GraphFilter, external = false) {
  const band = taskBand(node);
  return (
    (band !== "parked" || filter.includeParked) &&
    (external || band === "completed" || node.triageState !== "intake" || node.kind === "errand") &&
    (!filter.coreOnly || node.kind === "lever" || node.kind === "goal")
  );
}

export function taskDomainLabel(domain: TaskDomain, m: M = mSource) {
  return domain === "factory" ? m(msg("Factory")) : m(msg("Personal"));
}

function clusterKey(project: string | null | undefined) {
  return project?.trim().toLowerCase() ?? "";
}

export function visibleTask(
  node: Task,
  index: GraphIndex,
  filter: GraphFilter,
  serverMatchIds?: ReadonlySet<string>,
) {
  // The two worlds never mix. A personal goal reports its Factory prerequisites as a badge instead.
  if (taskDomain(node) !== filter.domainScope) return false;
  if (
    filter.domainScope === "factory" &&
    filter.cluster?.trim() &&
    clusterKey(node.project) !== clusterKey(filter.cluster)
  )
    return false;
  // Incoming personal work waits in Intake. A teammate's blocker can already affect a placed task.
  const external = !!teammate(node, index);
  if (!matchesFilters(node, filter, external)) return false;
  if (filter.query && !matchesFactoryTaskQuery(node, filter.query, serverMatchIds)) return false;
  if (filter.allOwners || !external) return true;
  const own = (id: string) => {
    const neighbor = index.tasks.get(id);
    return (
      neighbor &&
      taskDomain(neighbor) === filter.domainScope &&
      !teammate(neighbor, index) &&
      matchesFilters(neighbor, filter)
    );
  };
  return (
    index.incoming.get(node.id)?.some((e) => e.kind !== "retires" && own(e.from)) ||
    index.outgoing.get(node.id)?.some((e) => e.kind !== "retires" && own(e.to)) ||
    false
  );
}

export interface LinkedFactoryProgress {
  readonly total: number;
  readonly done: number;
  readonly nodes: readonly Task[];
}
/** The Factory work a personal goal or task waits on, which the Personal view does not draw. */
export function linkedFactoryProgress(node: Task, index: GraphIndex): LinkedFactoryProgress | null {
  if (taskDomain(node) !== "personal") return null;
  const nodes = new Map<string, Task>();
  for (const edge of index.incoming.get(node.id) ?? []) {
    const source = index.tasks.get(edge.from);
    if (source && taskDomain(source) === "factory") nodes.set(source.id, source);
  }
  if (!nodes.size) return null;
  const linked = [...nodes.values()];
  return {
    total: linked.length,
    done: linked.filter((task) => taskBand(task) === "completed").length,
    nodes: linked,
  };
}
export function linkedFactoryLabel(
  { done, total }: Pick<LinkedFactoryProgress, "done" | "total">,
  resolve: M = mSource,
) {
  return done === total
    ? resolve(msg("Factory ready"))
    : resolve(msg`Factory ${{ done }}/${{ total }}`);
}

/**
 * The Factory cluster of the delivery pipeline's own work: the reviews, replays and fixes
 * between a merged change and production. It is always on the cluster bar, even when empty.
 */
export const pipelineCluster = "Pipeline";
export const customerIncidentsCluster = "Customer Incidents";
const pinnedFactoryClusters = [pipelineCluster, customerIncidentsCluster];

export function inCustomerIncidents(node: Pick<Task, "project" | "domain" | "kind">) {
  return (
    taskDomain(node) === "factory" &&
    clusterKey(node.project) === clusterKey(customerIncidentsCluster)
  );
}
export function inPipeline(node: Pick<Task, "project" | "domain" | "kind">) {
  return taskDomain(node) === "factory" && clusterKey(node.project) === clusterKey(pipelineCluster);
}
/** An open Pipeline task that holds up delivery: a P0, or one its check titled "Blocking …". */
export function pipelineBlocking(node: Task) {
  return (
    inPipeline(node) &&
    taskBand(node) !== "completed" &&
    (node.priority.toLowerCase() === "p0" || /^\s*blocking\b/i.test(node.title))
  );
}

export interface FactoryCluster {
  readonly name: string;
  readonly count: number;
}
/**
 * Pinned Factory clusters always lead, even when empty. The remaining open clusters
 * follow by size under the other filters.
 */
export function factoryClusters(
  index: GraphIndex,
  filter: GraphFilter,
  serverMatchIds?: ReadonlySet<string>,
): readonly FactoryCluster[] {
  const scope: GraphFilter = { ...filter, domainScope: "factory", cluster: null };
  const clusters = new Map<string, { name: string; count: number }>();
  for (const node of index.tasks.values()) {
    const name = node.project?.trim();
    if (!name || taskBand(node) === "completed" || !visibleTask(node, index, scope, serverMatchIds))
      continue;
    const cluster = clusters.get(clusterKey(name));
    if (cluster) cluster.count++;
    else clusters.set(clusterKey(name), { name, count: 1 });
  }
  const pinned = pinnedFactoryClusters.map((name) => {
    const key = clusterKey(name);
    const count = clusters.get(key)?.count ?? 0;
    clusters.delete(key);
    return { name, count };
  });
  return [
    ...pinned,
    ...[...clusters.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
  ];
}

/** Open tasks in each world under the other filters, for the Factory and Personal tabs. */
export function domainCounts(
  index: GraphIndex,
  filter: GraphFilter,
  serverMatchIds?: ReadonlySet<string>,
): Record<TaskDomain, number> {
  const counts = { factory: 0, personal: 0 };
  for (const node of index.tasks.values()) {
    const domainScope = taskDomain(node);
    if (
      taskBand(node) !== "completed" &&
      visibleTask(node, index, { ...filter, domainScope, cluster: null }, serverMatchIds)
    )
      counts[domainScope]++;
  }
  return counts;
}

/** The filter that shows a task: the current one in the task's own world, or else a fresh one. */
export function revealFilter(
  task: Task,
  index: GraphIndex,
  current: GraphFilter,
  serverMatchIds?: ReadonlySet<string>,
): GraphFilter {
  if (visibleTask(task, index, current, serverMatchIds)) return current;
  const domainScope = taskDomain(task);
  const switched: GraphFilter = { ...current, domainScope, cluster: null };
  if (visibleTask(task, index, switched, serverMatchIds)) return switched;
  const fresh: GraphFilter = { ...initialGraphFilter, domainScope };
  return {
    ...fresh,
    allOwners:
      current.allOwners ||
      (!!teammate(task, index) && !visibleTask(task, index, fresh, serverMatchIds)),
  };
}

export interface TaskNesting {
  /** A top-level card and the subtasks drawn inside it, in tree order. */
  readonly subtasks: ReadonlyMap<string, readonly Task[]>;
  /** A nested subtask and the card that shows it. */
  readonly host: ReadonlyMap<string, string>;
  /** The graph between cards: every link of a nested subtask moves to its card. */
  readonly graph: GraphIndex;
}
function computeHosts(parent: ReadonlyMap<string, string>) {
  const host = new Map<string, string>();
  for (const id of parent.keys()) {
    let root = id;
    const seen = new Set([id]);
    while (parent.has(root) && !seen.has(parent.get(root)!)) {
      root = parent.get(root)!;
      seen.add(root);
    }
    // A parent cycle from an older server has no root. Its tasks stay cards.
    if (!parent.has(root)) host.set(id, root);
  }
  return host;
}

const bandLiveness = (task: Task) => {
  const band = taskBand(task);
  return band === "completed" ? 0 : band === "parked" ? 1 : 2;
};

// Completed history, parked work and dependency waits never hide a task that is more alive than they are.
function actualLiveness(task: Task, index: GraphIndex, host: ReadonlyMap<string, string>) {
  const base = bandLiveness(task);
  if (base < 2) return base;
  const blockers = openBlockers(task, index, { host, subtasks: new Map(), graph: index });
  return isDependencyWaitingTask(task, blockers.length) ? 2 : 3;
}

/**
 * Folds each visible subtask into the nearest visible ancestor card of its own world.
 * A subtask stays a card when that ancestor is filtered out, in the other world, or less alive.
 */
export function nestedSubtasks(index: GraphIndex, filter: GraphFilter): TaskNesting {
  const visible = new Set<string>();
  for (const node of index.tasks.values())
    if (visibleTask(node, index, filter)) visible.add(node.id);
  const parent = new Map<string, string>();
  for (const id of visible) {
    const task = index.tasks.get(id)!;
    const seen = new Set([id]);
    for (
      let ancestor = task.parentId ? index.tasks.get(task.parentId) : undefined;
      ancestor && !seen.has(ancestor.id) && taskDomain(ancestor) === taskDomain(task);
      ancestor = ancestor.parentId ? index.tasks.get(ancestor.parentId) : undefined
    ) {
      seen.add(ancestor.id);
      if (!visible.has(ancestor.id)) continue;
      if (bandLiveness(task) <= bandLiveness(ancestor)) parent.set(id, ancestor.id);
      break;
    }
  }
  // Prune until every hosted subtask is no more alive than its direct parent or root card under
  // the exact openBlockers set that graphLayers uses, so no urgent/active work hides in a fold.
  let host = computeHosts(parent);
  for (;;) {
    let changed = false;
    for (const [id, ancestorId] of parent) {
      const rootId = host.get(id);
      if (!rootId) continue;
      const childLevel = actualLiveness(index.tasks.get(id)!, index, host);
      if (
        childLevel > actualLiveness(index.tasks.get(ancestorId)!, index, host) ||
        childLevel > actualLiveness(index.tasks.get(rootId)!, index, host)
      ) {
        parent.delete(id);
        changed = true;
      }
    }
    if (!changed) break;
    host = computeHosts(parent);
  }
  const children = new Map<string, Task[]>();
  for (const id of host.keys()) {
    const direct = parent.get(id)!;
    const list = children.get(direct) ?? [];
    list.push(index.tasks.get(id)!);
    children.set(direct, list);
  }
  const order = (a: Task, b: Task) =>
    actualLiveness(b, index, host) - actualLiveness(a, index, host) ||
    a.effectivePriority.localeCompare(b.effectivePriority) ||
    landmark(a).localeCompare(landmark(b));
  const subtasks = new Map<string, Task[]>();
  const collect = (id: string, into: Task[]) => {
    for (const child of (children.get(id) ?? []).sort(order)) {
      into.push(child);
      collect(child.id, into);
    }
  };
  for (const id of new Set(host.values())) {
    const rows: Task[] = [];
    collect(id, rows);
    subtasks.set(id, rows);
  }
  const links: FactoryGraphEdge[] = [];
  for (const edges of index.incoming.values())
    for (const edge of edges) {
      const from = host.get(edge.from) ?? edge.from;
      const to = host.get(edge.to) ?? edge.to;
      const moved = from !== edge.from || to !== edge.to;
      // Nesting already shows the structure. Only real dependencies leave a card.
      if (moved && edge.kind === "parent") continue;
      links.push(moved ? { from, to, kind: edge.kind } : edge);
    }
  return { subtasks, host, graph: indexEdges(index.primaryOwner, index.tasks, links) };
}

/** The open tasks a card waits on. Subtasks nested in the card itself are its own work. */
export function openBlockers(node: Task, index: GraphIndex, nesting?: TaskNesting) {
  if (taskBand(node) === "completed") return [];
  return node.blockedBy.filter((id) => {
    if (nesting?.host.get(id) === node.id) return false;
    const blocker = index.tasks.get(id);
    return !blocker || taskBand(blocker) !== "completed";
  });
}

/** A not-yet-started subtask's direct parent, when that parent already has a chat to send it to. */
export function parentChat(subtask: Task, index: GraphIndex): Task | null {
  const parent = subtask.parentId ? index.tasks.get(subtask.parentId) : undefined;
  if (!parent?.threadId || taskBand(parent) === "completed" || teammate(subtask, index))
    return null;
  const band = taskBand(subtask);
  if (band === "completed" || band === "parked" || taskStarted(subtask)) return null;
  return parent;
}

const kindRank = (node: Task) => (node.kind === "lever" || node.kind === "incident" ? 0 : 1);
const priorityRank = (node: Task) => {
  const at = taskPriorities.findIndex((p) => p === node.effectivePriority.toLowerCase());
  return at < 0 ? taskPriorities.length : at;
};

export function graphLayers(
  data: FactoryGraphResponse,
  index: GraphIndex,
  filter: GraphFilter,
  nesting: TaskNesting = nestedSubtasks(index, filter),
): TaskLayer[] {
  const rank = new Map(data.leverageRanking.map((id, i) => [id, i]));
  const groups = new Map<TaskBand, Task[]>();
  for (const node of index.tasks.values()) {
    if (nesting.host.has(node.id) || !visibleTask(node, index, filter)) continue;
    // Work that is already moving stays in view even while a dependency is open.
    const band = taskBand(
      node,
      isDependencyWaitingTask(node, openBlockers(node, index, nesting).length),
    );
    const group = groups.get(band) ?? [];
    group.push(node);
    groups.set(band, group);
  }
  const blocking = (edges: readonly FactoryGraphEdge[] | undefined) =>
    edges?.filter((e) => e.kind === "blocks") ?? [];
  const result: TaskLayer[] = [];
  for (const band of taskBands) {
    const tasks = groups.get(band) ?? [];
    if (!tasks.length) continue;
    const byId = new Map(tasks.map((n) => [n.id, n]));
    const degree = new Map<string, number>();
    for (const n of tasks)
      degree.set(
        n.id,
        blocking(nesting.graph.incoming.get(n.id)).filter((e) => byId.has(e.from)).length,
      );
    // Highest impact first: levers, then priority, then how much each one unlocks.
    const order = (a: Task, b: Task) =>
      band === "completed"
        ? (a.doneAt ?? a.updatedAt).localeCompare(b.doneAt ?? b.updatedAt)
        : kindRank(a) - kindRank(b) ||
          priorityRank(a) - priorityRank(b) ||
          b.unlocksCount - a.unlocksCount ||
          (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) ||
          (a.activeSlot ?? Infinity) - (b.activeSlot ?? Infinity) ||
          Number(a.kind === "goal") - Number(b.kind === "goal") ||
          a.title.localeCompare(b.title);
    // Each row sits one dependency deeper than the last, so a blocking arrow always points down.
    const rows: Task[][] = [];
    let current = tasks.filter((n) => degree.get(n.id) === 0).sort(order);
    const visited = new Set<string>();
    while (current.length) {
      rows.push(current);
      const next: Task[] = [];
      for (const node of current) {
        visited.add(node.id);
        for (const edge of blocking(nesting.graph.outgoing.get(node.id))) {
          const child = byId.get(edge.to);
          if (!child) continue;
          const remaining = degree.get(child.id)! - 1;
          degree.set(child.id, remaining);
          if (remaining === 0) next.push(child);
        }
      }
      current = next.sort(order);
    }
    // Keep every task accessible even while an older server reports a cycle.
    const remaining = tasks.filter((n) => !visited.has(n.id));
    if (remaining.length) rows.push(remaining.sort(order));
    result.push({ band, rows, count: tasks.length });
  }
  return result;
}

export interface TaskRect {
  readonly node: Task;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly row: number;
  /** Subtasks drawn inside the card. `height` already includes their rows. */
  readonly subtasks: readonly Task[];
}
export interface TaskConnector {
  readonly edge: FactoryGraphEdge;
  readonly key: string;
  readonly path: string;
  readonly start: { x: number; y: number };
  readonly end: { x: number; y: number };
}
function connector(
  edge: FactoryGraphEdge,
  from: TaskRect,
  to: TaskRect,
  width: number,
  rails: number[],
): TaskConnector {
  const direction = to.y > from.y ? 1 : -1;
  const forward = direction > 0;
  const x1 = from.x + from.width / 2;
  const x2 = to.x + to.width / 2;
  const y1 = from.y + (forward ? from.height : 0);
  const y2 = to.y + (forward ? 0 : to.height);
  const start = { x: x1, y: y1 };
  const end = { x: x2, y: y2 };
  const key = edgeKey(edge);
  const gap = (y2 - y1) * 0.55;
  const direct = `M ${x1} ${y1} C ${x1} ${y1 + gap}, ${x2} ${y2 - gap}, ${x2} ${y2}`;
  if (Math.abs(to.row - from.row) === 1) return { edge, key, start, end, path: direct };
  // Route longer jumps in the margins. No line travels under an intervening
  // translucent node, even after a resize to a single column.
  // Spread long links through the two gutters. Reuse a rail only when
  // the vertical intervals are disjoint or all available rails are busy.
  const top = Math.min(y1, y2);
  const bottom = Math.max(y1, y2);
  const side = x1 + x2 < width ? 0 : 1;
  let best = side;
  for (let i = 0; i < rails.length; i++) {
    const candidate = i ^ side;
    if (rails[candidate]! <= top) {
      best = candidate;
      break;
    }
    if (rails[candidate]! < rails[best]!) best = candidate;
  }
  rails[best] = bottom;
  const inset = 6 + Math.floor(best / 2) * 5;
  const track = best % 2 === 0 ? inset : width - inset;
  const control = direction * 17;
  const p = y1 + control;
  const q = y2 - control;
  const path =
    from.row === to.row
      ? `M ${x1} ${y1} C ${x1} ${y1 - 24}, ${x2} ${y1 - 24}, ${x2} ${y1}`
      : `M ${x1} ${y1} C ${x1} ${p + control}, ${track} ${y1}, ${track} ${p + control} L ${track} ${q - control} C ${track} ${y2}, ${x2} ${q - control}, ${x2} ${y2}`;
  return { edge, key, start, end: from.row === to.row ? { x: x2, y: y1 } : end, path };
}

export const defaultGraphZoom = 85;

/** One nested subtask row. Compact rows stay tall enough to tap. */
export const subtaskRowHeight = (compact = false) => (compact ? 40 : 26);
/** The divider and padding between a card's own content and its first subtask row. */
export const subtaskInset = 10;

export function graphLayout(
  layers: readonly TaskLayer[],
  graph: GraphIndex,
  viewportWidth: number,
  {
    zoom,
    compact = false,
    nesting,
  }: { zoom?: number; compact?: boolean; nesting?: TaskNesting } = {},
) {
  const scale = (zoom ?? 100) / 100;
  const width =
    zoom === undefined ? viewportWidth : Math.min(1500, Math.floor(viewportWidth / scale));
  const margin = width < 560 ? 21 : width < 880 ? 28 : 32;
  const gap = width < 880 ? 16 : 26;
  const inner = Math.max(1, width - margin * 2);
  const columns = Math.max(1, Math.min(5, Math.floor((inner + gap) / (208 + gap))));
  const cardWidth = Math.min(
    columns === 1 ? 400 : 310,
    Math.floor((inner - (columns - 1) * gap) / columns),
  );
  const cards = new Map<string, TaskRect>();
  const bands: { band: TaskBand; y: number; count: number }[] = [];
  let y = 10;
  let row = 0;
  let now: number | null = null;
  for (const layer of layers) {
    const { band, count } = layer;
    const completed = band === "completed";
    if (!completed && now === null) now = y;
    bands.push({ band, y, count });
    y += compact ? 44 : 54;
    const base = (completed ? 116 : 156) - (compact ? 12 : 0);
    for (const tasks of layer.rows) {
      const lines = Math.ceil(tasks.length / columns);
      const perLine = Math.ceil(tasks.length / lines);
      for (let first = 0; first < tasks.length; first += perLine) {
        const line = tasks.slice(first, first + perLine);
        const offset = Math.round((width - line.length * cardWidth - (line.length - 1) * gap) / 2);
        let tallest = base;
        for (const [i, node] of line.entries()) {
          const x = offset + i * (cardWidth + gap);
          const subtasks = nesting?.subtasks.get(node.id) ?? [];
          // A card grows by its subtask rows, so the next line starts below the tallest one.
          const height =
            base +
            (subtasks.length ? subtaskInset + subtasks.length * subtaskRowHeight(compact) : 0);
          tallest = Math.max(tallest, height);
          cards.set(node.id, { node, x, y, width: cardWidth, height, row, subtasks });
        }
        row++;
        y += tallest + (compact ? 32 : 40);
      }
    }
    y -= 20;
  }
  const connectors: TaskConnector[] = [];
  const rails = Array<number>(width < 560 ? 6 : 10).fill(0);
  // Greedy rail allocation follows the actual screen order of the links.
  const spanning: FactoryGraphEdge[] = [];
  const top = (edge: FactoryGraphEdge) =>
    Math.min(cards.get(edge.from)!.row, cards.get(edge.to)!.row);
  // Links of nested subtasks are drawn from their card, never to a task without one.
  for (const edge of (nesting?.graph ?? graph).edges) {
    const from = cards.get(edge.from);
    const to = cards.get(edge.to);
    if (!from || !to) continue;
    if (Math.abs(from.row - to.row) > 1) spanning.push(edge);
    else connectors.push(connector(edge, from, to, width, rails));
  }
  for (const edge of spanning.sort((a, b) => top(a) - top(b)))
    connectors.push(connector(edge, cards.get(edge.from)!, cards.get(edge.to)!, width, rails));
  return {
    cards,
    bands,
    connectors,
    width,
    height: y + 16,
    scale,
    now: now ?? Math.max(0, y - 160),
  };
}
export type TaskLayout = ReturnType<typeof graphLayout>;

// Android rasterizes a whole SVG into one bitmap. Keep a viewport and one
// extra tile on either side, even when history is thousands of rows long.
export const connectorTileHeight = 384;
export function visibleConnectorTiles(layout: TaskLayout, viewportHeight: number, topTile: number) {
  if (viewportHeight <= 0 || !layout.connectors.length) return [];
  const step = connectorTileHeight;
  const last = Math.floor(Math.max(0, layout.height - viewportHeight) / step);
  const current = Math.max(0, Math.min(topTile, last));
  const end = Math.min(layout.height, (current + Math.ceil(viewportHeight / step) + 2) * step);
  const tiles = [];
  for (let top = Math.max(0, current - 1) * step; top < end; top += step) {
    const height = Math.min(step, layout.height - top);
    // Same-row arcs rise up to 24 points above the ports. Include both
    // endpoints at a seam so the clipped halves meet in the adjacent SVG.
    const connectors = layout.connectors.filter(
      ({ start, end }) =>
        Math.max(start.y, end.y) + 3 >= top && Math.min(start.y, end.y) - 24 <= top + height,
    );
    if (connectors.length) tiles.push({ top, height, connectors });
  }
  return tiles;
}
