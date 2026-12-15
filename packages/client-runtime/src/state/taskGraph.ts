import {
  taskDomain,
  type EnvironmentId,
  type FactoryGraphEdge,
  type FactoryGraphNode,
  type FactoryGraphResponse,
  type ProjectId,
  type TaskDomain,
} from "@t3tools/contracts";
import { mFallback, msg, type M } from "gt-i18n";
import { workflowOneLine } from "../workflows.ts";

const taskBands = ["completed", "p0", "p1", "upcoming", "parked"] as const;
export type TaskBand = (typeof taskBands)[number];
export type Task = FactoryGraphNode;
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

export function slotUsageLabel(
  { used, cap, incidentBorrowed }: FactoryGraphResponse["activeSlots"],
  resolve: M = mFallback,
) {
  if (used === null || cap === null) return null;
  if (incidentBorrowed && incidentBorrowed > 0 && incidentBorrowed <= used) {
    const personal = used - incidentBorrowed;
    return resolve(
      msg`${{ personal }} of ${{ cap }} personal slots used · ${{ incidentBorrowed }} reserved for incidents`,
    );
  }
  return resolve(msg`${{ used }} of ${{ cap }} slots in use`);
}

export function taskBand(node: Task): TaskBand {
  if (node.doneAt || node.status === "done") return "completed";
  if (node.triageState === "parked") return "parked";
  const priority = node.effectivePriority.toLowerCase();
  return priority === "p0" || priority === "p1" ? priority : "upcoming";
}

export function taskPhase(node: Task): TaskPhase {
  if (taskBand(node) === "completed") return "completed";
  const phase = node.execution?.phase;
  const status = node.threadStatus?.toLowerCase();
  if (node.triageState === "parked" || status === "snoozed") return "parked";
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
  if (
    node.blockedBy.length ||
    node.status === "blocked" ||
    node.status === "waiting" ||
    status === "needs_human"
  )
    return "blocked";
  if (phase === "working" && !status) return "working";
  if (node.triageState === "intake") return "intake";
  return node.starterPrompt || node.contextPacket ? "starter" : "ready";
}
export function phaseLabel(phase: TaskPhase, m: M = mFallback) {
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
      return m(msg("Blocked"));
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

export function taskCardLabel(node: Task, singleton: boolean, m: M = mFallback) {
  if (node.kind !== "task") return taskKindLabel(node.kind, m);
  return singleton ? m(msg("Standalone")) : taskKindLabel(node.kind, m);
}

export function taskKindLabel(kind: Task["kind"], m: M = mFallback) {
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
export function bandLabel(band: TaskBand, m: M = mFallback) {
  switch (band) {
    case "completed":
      return m(msg("Completed & proved"));
    case "p0":
      return m(msg("Now"));
    case "p1":
      return m(msg("Next"));
    case "upcoming":
      return m(msg("Upcoming"));
    case "parked":
      return m(msg("Parked"));
  }
}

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
export function graphSubject(environmentId: EnvironmentId, node: Task) {
  return {
    environmentId,
    nodeId: node.id,
    ...(typeof node.revision === "number" ? { expectedRevision: node.revision } : {}),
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
  const incoming = new Map<string, FactoryGraphEdge[]>();
  const outgoing = new Map<string, FactoryGraphEdge[]>();
  const edges = new Map<string, FactoryGraphEdge>();
  for (const edge of data.edges) {
    const { from, to } = edge;
    if (from === to || !tasks.has(from) || !tasks.has(to)) continue;
    const key = edgeKey(edge);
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
  return { primaryOwner: data.primaryOwner, tasks, incoming, outgoing, edges: [...edges.values()] };
}
function edgeKey({ from, to }: FactoryGraphEdge) {
  return JSON.stringify([from, to]);
}

export function taskChain(graph: GraphIndex, id: string | null) {
  const nodes = new Set<string>();
  const edges = new Set<string>();
  if (id === null || !graph.tasks.has(id)) return { nodes, edges };
  // Traverse in each direction independently. Crossing from an ancestor
  // to its other dependent would light up siblings instead of the critical path.
  for (const direction of ["incoming", "outgoing"] as const) {
    const seen = new Set([id]);
    for (const current of seen) {
      nodes.add(current);
      for (const edge of graph[direction].get(current) ?? []) {
        edges.add(edgeKey(edge));
        seen.add(direction === "incoming" ? edge.from : edge.to);
      }
    }
  }
  return { nodes, edges };
}

export function leverageLabel(node: Task, index: GraphIndex, resolve: M = mFallback) {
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

export function taskDomainLabel(domain: TaskDomain, m: M = mFallback) {
  return domain === "factory" ? m(msg("Factory")) : m(msg("Personal"));
}

function clusterKey(project: string | null | undefined) {
  return project?.trim().toLowerCase() ?? "";
}

export function visibleTask(node: Task, index: GraphIndex, filter: GraphFilter) {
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
  const query = filter.query?.trim().toLowerCase();
  if (
    query &&
    ![node.landmark, node.title, node.description, node.project, node.owner, node.id].some(
      (value) => value?.toLowerCase().includes(query),
    )
  )
    return false;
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
  resolve: M = mFallback,
) {
  return done === total
    ? resolve(msg("Factory ready"))
    : resolve(msg`Factory ${{ done }}/${{ total }}`);
}

export interface FactoryCluster {
  readonly name: string;
  readonly count: number;
}
/** Factory `project` clusters among the tasks the other filters show, largest first. */
export function factoryClusters(index: GraphIndex, filter: GraphFilter): readonly FactoryCluster[] {
  const scope: GraphFilter = { ...filter, domainScope: "factory", cluster: null };
  const clusters = new Map<string, { name: string; count: number }>();
  for (const node of index.tasks.values()) {
    const name = node.project?.trim();
    if (!name || !visibleTask(node, index, scope)) continue;
    const cluster = clusters.get(clusterKey(name));
    if (cluster) cluster.count++;
    else clusters.set(clusterKey(name), { name, count: 1 });
  }
  return [...clusters.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Open tasks in each world under the other filters, for the Factory and Personal tabs. */
export function domainCounts(index: GraphIndex, filter: GraphFilter): Record<TaskDomain, number> {
  const counts = { factory: 0, personal: 0 };
  for (const node of index.tasks.values()) {
    const domainScope = taskDomain(node);
    if (
      taskBand(node) !== "completed" &&
      visibleTask(node, index, { ...filter, domainScope, cluster: null })
    )
      counts[domainScope]++;
  }
  return counts;
}

/** The filter that shows a task: the current one in the task's own world, or else a fresh one. */
export function revealFilter(task: Task, index: GraphIndex, current: GraphFilter): GraphFilter {
  if (visibleTask(task, index, current)) return current;
  const domainScope = taskDomain(task);
  const switched: GraphFilter = { ...current, domainScope, cluster: null };
  if (visibleTask(task, index, switched)) return switched;
  const fresh: GraphFilter = { ...initialGraphFilter, domainScope };
  return {
    ...fresh,
    allOwners: current.allOwners || (!!teammate(task, index) && !visibleTask(task, index, fresh)),
  };
}

export function graphLayers(
  data: FactoryGraphResponse,
  index: GraphIndex,
  filter: GraphFilter,
): TaskLayer[] {
  const rank = new Map(data.leverageRanking.map((id, i) => [id, i]));
  const groups = new Map<TaskBand, Task[]>();
  for (const node of index.tasks.values()) {
    const band = taskBand(node);
    if (!visibleTask(node, index, filter)) continue;
    const group = groups.get(band) ?? [];
    group.push(node);
    groups.set(band, group);
  }
  const result: TaskLayer[] = [];
  for (const band of taskBands) {
    const tasks = groups.get(band) ?? [];
    if (!tasks.length) continue;
    const byId = new Map(tasks.map((n) => [n.id, n]));
    const degree = new Map<string, number>();
    for (const n of tasks)
      degree.set(n.id, (index.incoming.get(n.id) ?? []).filter((e) => byId.has(e.from)).length);
    const order = (a: Task, b: Task) =>
      band === "completed"
        ? (a.doneAt ?? a.updatedAt).localeCompare(b.doneAt ?? b.updatedAt)
        : (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) ||
          Number(b.kind === "lever") - Number(a.kind === "lever") ||
          (a.activeSlot ?? Infinity) - (b.activeSlot ?? Infinity) ||
          b.unlocksCount - a.unlocksCount ||
          Number(b.kind === "goal") - Number(a.kind === "goal") ||
          a.title.localeCompare(b.title);
    const rows: Task[][] = [];
    let current = tasks.filter((n) => degree.get(n.id) === 0).sort(order);
    const visited = new Set<string>();
    while (current.length) {
      rows.push(current);
      const next: Task[] = [];
      for (const node of current) {
        visited.add(node.id);
        for (const edge of index.outgoing.get(node.id) ?? []) {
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

export function graphLayout(
  layers: readonly TaskLayer[],
  graph: GraphIndex,
  viewportWidth: number,
  { zoom, compact = false }: { zoom?: number; compact?: boolean } = {},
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
    const height = (completed ? 116 : 156) - (compact ? 12 : 0);
    for (const tasks of layer.rows) {
      const lines = Math.ceil(tasks.length / columns);
      const perLine = Math.ceil(tasks.length / lines);
      for (let first = 0; first < tasks.length; first += perLine) {
        const line = tasks.slice(first, first + perLine);
        const offset = Math.round((width - line.length * cardWidth - (line.length - 1) * gap) / 2);
        for (const [i, node] of line.entries()) {
          const x = offset + i * (cardWidth + gap);
          cards.set(node.id, { node, x, y, width: cardWidth, height, row });
        }
        row++;
        y += height + (compact ? 32 : 40);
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
  for (const edge of graph.edges) {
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
