import { taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  domainCounts,
  factoryClusters,
  landmark,
  leverageLabel,
  linkedFactoryProgress,
  nestedSubtasks,
  openBlockers,
  taskBand,
  taskPhase,
  taskPreview,
  taskPriorities,
  taskStarted,
  teammate,
  visibleTask,
  type FactoryCluster,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type FactoryGraphResponse, type TaskDomain } from "@t3tools/contracts";

/** The six things a task can be telling its owner, plus two that only differ in urgency. */
export type Signal =
  | "needs"
  | "failed"
  | "working"
  | "blocked"
  | "idle"
  | "ready"
  | "done"
  | "parked";

export interface TaskSignal {
  readonly signal: Signal;
  /** The word shown on every surface: "Needs you", "Working", "Blocked by 2". */
  readonly label: string;
  /** What kind of attention or work it is: "Review", "Plan", "Proving". */
  readonly detail: string | null;
  readonly blockers: number;
}

export function taskSignal(node: Task, blockers: number): TaskSignal {
  const phase = taskPhase(node, blockers > 0);
  const status = node.threadStatus?.toLowerCase();
  const make = (signal: Signal, label: string, detail: string | null = null): TaskSignal => ({
    signal,
    label,
    detail,
    blockers,
  });
  switch (phase) {
    case "completed":
      return make("done", "Done");
    case "parked":
      return make("parked", "Parked", status === "snoozed" ? "Snoozed" : null);
    case "failed":
      return make("failed", "Failed", "Needs you");
    case "review":
      return make("needs", "Needs you", "Review");
    case "working":
      return make("working", "Working", node.threadStage === "shipping" ? "Shipping" : null);
    case "starting":
      return make("working", "Working", "Starting");
    case "proving":
      return make("working", "Working", "Proving");
    case "blocked":
      if (blockers > 0) return make("blocked", `Blocked by ${blockers}`);
      if (status === "needs_human") return make("needs", "Needs you", "Input");
      return make(
        "blocked",
        node.threadStage === "waiting" || node.status === "waiting" ? "Waiting" : "Blocked",
      );
    default:
      // A chat parked at its plan is waiting for a go-ahead, not for an agent.
      if (node.threadStage === "plan") return make("needs", "Needs you", "Plan");
      if (taskStarted(node, phase)) return make("idle", "Idle", "Chat open");
      return make(
        "ready",
        "Ready",
        phase === "starter" ? "Starter ready" : phase === "intake" ? "Intake" : null,
      );
  }
}

const needsYou = (signal: Signal) => signal === "needs" || signal === "failed";

const signalRank: Record<Signal, number> = {
  failed: 0,
  needs: 1,
  working: 2,
  idle: 3,
  ready: 4,
  blocked: 5,
  parked: 6,
  done: 7,
};
export const priorityOf = (node: Task) => node.effectivePriority.toLowerCase();
const priorityRank = (node: Task) => {
  const at = taskPriorities.findIndex((p) => p === priorityOf(node));
  return at < 0 ? taskPriorities.length : at;
};

// A tree is drawn on a fixed grid, so its connectors need no DOM measurement and no resize pass.
export const cardWidth = 264;
/** A task that can run now is drawn in Now. A tree shows it as a slim anchor its work hangs from. */
export const anchorHeight = 30;
/**
 * A card without nested rows: its padding and border, the meta line, the title, the
 * description, then the line of facts and the line of buttons when it has them.
 */
const cardBase = (lines: 1 | 2, described: 0 | 1 | 2, facts: boolean, actions: boolean) =>
  49 +
  20 * lines +
  (described ? 3 + 18 * described : 0) +
  (facts || actions ? 8 : 0) +
  (facts ? 18 : 0) +
  (facts && actions ? 6 : 0) +
  (actions ? 24 : 0);
/**
 * A short title takes one line. The card clamps to the same count, so its height is known
 * without measuring text: a wide title that guessed short ends in an ellipsis.
 */
const titleLines = (task: Task): 1 | 2 => (landmark(task).trim().length > 26 ? 2 : 1);
const describedLines = (text: string): 0 | 1 | 2 => (!text ? 0 : text.length > 32 ? 2 : 1);
const rowHeight = 24;
/** A card lists at most this many nested rows, then one row that counts the rest. */
export const rowLimit = 3;
/** The header line above the Factory work a personal goal waits on. */
export const linkedHeader = 20;
const gapX = 16;
/** Room between two layers for the connectors and their arrowheads. */
const gapY = 38;
/** The width a link takes when it passes a layer on its way to a deeper one. */
const laneWidth = 14;

const rowsBlock = (count: number, header = 0) =>
  count ? 9 + header + (Math.min(count, rowLimit) + (count > rowLimit ? 1 : 0)) * rowHeight : 0;

const previews = new WeakMap<Task, string>();
/** One plain line that says what a task is about. Empty when it has nothing beyond its title. */
export function previewOf(task: Task) {
  const known = previews.get(task);
  if (known !== undefined) return known;
  const text = taskPreview(task)?.trim() ?? "";
  // The preview falls back to the cluster name, which the card already shows.
  const preview = text.toLowerCase() === task.project?.trim().toLowerCase() ? "" : text;
  previews.set(task, preview);
  return preview;
}

/** What a card says beside its buttons: what finishing it sets free, and one more fact. */
export interface CardFacts {
  readonly leverage: string | null;
  /** Whose it is, what it waits on, or what its owner is asked for. */
  readonly note: string | null;
}
export function cardFacts(
  task: Task,
  value: TaskSignal,
  index: GraphIndex,
  /** Subtasks nested in the card. Waiting on them is the card's own work. */
  own: readonly Task[],
): CardFacts {
  const owner = teammate(task, index);
  let note = owner ? `${owner}'s task` : null;
  if (!note && value.blockers > 0) {
    const open = openBlockers(task, index).filter((id) => !own.some((sub) => sub.id === id));
    const first = open.map((id) => index.tasks.get(id)).find((blocker) => !!blocker);
    if (first) note = `Waits on ${landmark(first)}${open.length > 1 ? ` +${open.length - 1}` : ""}`;
  } else if (!note && value.signal !== "ready" && value.signal !== "idle") note = value.detail;
  return { leverage: leverageLabel(task, index), note };
}

export interface TreeCard {
  readonly task: Task;
  /** How many open tasks deep it sits. */
  readonly layer: number;
  /** A task drawn in Now. Here it is only the anchor of what it unlocks. */
  readonly anchor: boolean;
  readonly x: number;
  readonly y: number;
  readonly height: number;
  readonly lines: 1 | 2;
  readonly described: 0 | 1 | 2;
  /** Whether the card has a line of facts, and a line of buttons under it. */
  readonly facts: boolean;
  readonly actions: boolean;
}
export interface TreeLink {
  readonly from: string;
  readonly to: string;
  readonly path: string;
  /** The arrowhead, drawn where the link meets the task it unlocks. */
  readonly tip: string;
}
export interface Tree {
  readonly id: string;
  readonly cards: readonly TreeCard[];
  readonly links: readonly TreeLink[];
  readonly width: number;
  readonly height: number;
  /** The most urgent priority among the tasks that wait in it. */
  readonly priority: string;
  /** How many tasks wait in it, anchors left out. */
  readonly waiting: number;
}
/** Tasks of one cluster inside a priority band, drawn side by side under one header. */
export interface ClusterRun {
  readonly key: string;
  readonly name: string;
  /** A Factory cluster name, which carries a tone. Null for a Personal group. */
  readonly cluster: string | null;
  readonly tasks: readonly Task[];
}
/** Everything in Now at one priority, grouped by cluster. */
export interface PriorityBand {
  readonly priority: string;
  readonly count: number;
  readonly runs: readonly ClusterRun[];
}
export interface Board {
  /** What can start or is already running, P0 first. */
  readonly now: readonly PriorityBand[];
  readonly nowCount: number;
  /** What waits on open work, as trees that hang from the tasks in Now. */
  readonly trees: readonly Tree[];
  /** Tasks that wait on work this view does not show. */
  readonly stranded: readonly Task[];
  readonly waitingCount: number;
  /** Newest first. */
  readonly completed: readonly Task[];
  readonly parked: readonly Task[];
  /** Every task on screen, nested subtasks included. */
  readonly signals: ReadonlyMap<string, TaskSignal>;
  /** Tasks that need their owner, most urgent first. */
  readonly attention: readonly Task[];
  /** Top-level tasks on screen. Zero means the filters hide everything. */
  readonly count: number;
}

type Link = readonly [from: string, to: string];
type Order = (a: Task, b: Task) => number;

interface Cell {
  readonly id: string;
  /** Null for the lane a long link takes through a layer. */
  readonly task: Task | null;
  readonly width: number;
  center: number;
}

const tipAt = (x: number, y: number) => `M ${x - 4} ${y - 6} L ${x} ${y - 1} L ${x + 4} ${y - 6}`;
const curve = (x1: number, y1: number, x2: number, y2: number) => {
  const bend = Math.round((y2 - y1) / 2);
  return `C ${x1} ${y1 + bend}, ${x2} ${y2 - bend}, ${x2} ${y2}`;
};
const mean = (values: readonly number[]) =>
  values.reduce((sum, value) => sum + value, 0) / values.length;

/** Drops a link that a longer path already implies. The inspector still lists it. */
function essentialLinks(links: readonly Link[]) {
  const next = new Map<string, string[]>();
  for (const [from, to] of links) (next.get(from) ?? next.set(from, []).get(from)!).push(to);
  const implied = (from: string, to: string) => {
    const seen = new Set<string>([from]);
    const queue = [from];
    for (const current of queue)
      for (const target of next.get(current) ?? []) {
        if (current === from && target === to) continue;
        if (target === to) return true;
        if (!seen.has(target)) {
          seen.add(target);
          queue.push(target);
        }
      }
    return false;
  };
  return links.filter(([from, to]) => !implied(from, to));
}

/** Longest path from a root decides the layer, so every link points down. */
function layerOf(members: readonly Task[], edges: readonly Link[]) {
  const before = new Map<string, number>(members.map((task) => [task.id, 0]));
  const after = new Map<string, string[]>();
  for (const [from, to] of edges) {
    before.set(to, before.get(to)! + 1);
    (after.get(from) ?? after.set(from, []).get(from)!).push(to);
  }
  const layer = new Map<string, number>();
  let frontier = members.filter((task) => before.get(task.id) === 0).map((task) => task.id);
  for (const root of frontier) layer.set(root, 0);
  while (frontier.length) {
    const following: string[] = [];
    for (const current of frontier)
      for (const target of after.get(current) ?? []) {
        layer.set(target, Math.max(layer.get(target) ?? 0, layer.get(current)! + 1));
        const remaining = before.get(target)! - 1;
        before.set(target, remaining);
        if (remaining === 0) following.push(target);
      }
    frontier = following;
  }
  // A cycle from an older server has no root. Its tasks still get a layer.
  const last = Math.max(0, ...layer.values());
  for (const task of members) if (!layer.has(task.id)) layer.set(task.id, last + 1);
  return layer;
}

/**
 * Lays one connected group of open tasks out top-down: the tasks in Now it hangs from as slim
 * anchors, what they unlock beneath. Siblings are ordered so links do not cross, and each task
 * sits under the middle of what it waits on.
 */
function drawTree(
  id: string,
  group: readonly Task[],
  links: readonly Link[],
  anchors: ReadonlySet<string>,
  order: Order,
  {
    nesting,
    index,
    signals,
  }: { nesting: TaskNesting; index: GraphIndex; signals: ReadonlyMap<string, TaskSignal> },
): Tree {
  const all = new Set(group.map((task) => task.id));
  const edges = essentialLinks(links.filter(([from, to]) => all.has(from) && all.has(to)));
  // An anchor is drawn only for what waits under it. One that leads nowhere stays in Now alone.
  const leads = new Set(group.filter((task) => !anchors.has(task.id)).map((task) => task.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const [from, to] of edges)
      if (leads.has(to) && !leads.has(from)) {
        leads.add(from);
        grew = true;
      }
  }
  const members = group.filter((task) => leads.has(task.id));
  const kept = edges.filter(([from, to]) => leads.has(from) && leads.has(to));
  const layer = layerOf(members, kept);

  const layers: Cell[][] = [];
  for (const task of members.toSorted(order))
    (layers[layer.get(task.id)!] ??= []).push({
      id: task.id,
      task,
      width: cardWidth,
      center: 0,
    });
  const ups = new Map<string, string[]>();
  const downs = new Map<string, string[]>();
  const join = (from: string, to: string) => {
    (downs.get(from) ?? downs.set(from, []).get(from)!).push(to);
    (ups.get(to) ?? ups.set(to, []).get(to)!).push(from);
  };
  // A link that skips a layer gets a narrow lane in it, so it never runs under a card.
  const lanes = new Map<Link, string[]>();
  for (const edge of kept) {
    const [from, to] = edge;
    const through: string[] = [];
    let previous = from;
    for (let at = layer.get(from)! + 1; at < layer.get(to)!; at++) {
      const lane = `${from}\n${to}\n${at}`;
      (layers[at] ??= []).push({ id: lane, task: null, width: laneWidth, center: 0 });
      through.push(lane);
      join(previous, lane);
      previous = lane;
    }
    lanes.set(edge, through);
    join(previous, to);
  }

  const cells = new Map<string, Cell>();
  for (const row of layers) for (const cell of row) cells.set(cell.id, cell);
  const place = (row: Cell[], towards: ReadonlyMap<string, string[]>, keep: boolean) => {
    const wanted = new Map(
      row.map((cell, at) => {
        const near = (towards.get(cell.id) ?? []).map((other) => cells.get(other)!.center);
        return [cell.id, near.length ? mean(near) : keep ? cell.center : at * 1e-3];
      }),
    );
    row.sort((a, b) => wanted.get(a.id)! - wanted.get(b.id)!);
    let edge = -Infinity;
    for (const cell of row) {
      cell.center = Math.max(wanted.get(cell.id)!, edge + gapX + cell.width / 2);
      edge = cell.center + cell.width / 2;
    }
    // Packing only pushes right. Sharing the push out keeps a parent over the middle of its children.
    const drift = mean(row.map((cell) => cell.center - wanted.get(cell.id)!));
    for (const cell of row) cell.center -= drift;
  };
  let left = 0;
  for (const cell of layers[0] ?? []) {
    cell.center = left + cell.width / 2;
    left += cell.width + gapX;
  }
  for (let at = 1; at < layers.length; at++) place(layers[at]!, ups, false);
  for (let at = layers.length - 2; at >= 0; at--) place(layers[at]!, downs, true);
  for (let at = 1; at < layers.length; at++) place(layers[at]!, ups, true);
  const min = Math.min(...[...cells.values()].map((cell) => cell.center - cell.width / 2));
  for (const cell of cells.values()) cell.center = Math.round(cell.center - min);

  // The two lines at the foot of a card are known from the task alone, never from the lineup.
  const footOf = (task: Task) => {
    const value = signals.get(task.id)!;
    const { leverage, note } = cardFacts(task, value, index, nesting.subtasks.get(task.id) ?? []);
    return {
      facts: !!leverage || !!note,
      // A chat to open, or a parked task to bring back. Nothing else in a tree can start.
      actions: (!!task.threadId && !teammate(task, index)) || value.signal === "parked",
    };
  };
  const heightOf = (task: Task) => {
    if (anchors.has(task.id)) return anchorHeight;
    const { facts, actions } = footOf(task);
    return (
      cardBase(titleLines(task), describedLines(previewOf(task)), facts, actions) +
      rowsBlock(nesting.subtasks.get(task.id)?.length ?? 0) +
      rowsBlock(linkedFactoryProgress(task, index)?.total ?? 0, linkedHeader)
    );
  };
  const cards = new Map<string, TreeCard>();
  const rows: { y: number; height: number }[] = [];
  let y = 0;
  for (const [at, row] of layers.entries()) {
    const height = Math.max(0, ...row.map((cell) => (cell.task ? heightOf(cell.task) : 0)));
    rows[at] = { y, height };
    for (const cell of row)
      if (cell.task)
        cards.set(cell.id, {
          task: cell.task,
          layer: at,
          anchor: anchors.has(cell.id),
          x: cell.center - cardWidth / 2,
          // An anchor sits on the floor of its row, so its link never passes a taller neighbor.
          y: anchors.has(cell.id) ? y + height - anchorHeight : y,
          height: heightOf(cell.task),
          lines: titleLines(cell.task),
          described: describedLines(previewOf(cell.task)),
          ...footOf(cell.task),
        });
    y += height + gapY;
  }

  const drawn = kept.map((edge): TreeLink => {
    const [from, to] = edge;
    const a = cards.get(from)!;
    const b = cards.get(to)!;
    let at = { x: a.x + cardWidth / 2, y: a.y + a.height };
    let path = `M ${at.x} ${at.y}`;
    for (const [step, lane] of lanes.get(edge)!.entries()) {
      const x = cells.get(lane)!.center;
      const row = rows[a.layer + 1 + step]!;
      path += ` ${curve(at.x, at.y, x, row.y)} L ${x} ${row.y + row.height}`;
      at = { x, y: row.y + row.height };
    }
    const end = { x: b.x + cardWidth / 2, y: b.y };
    return {
      from,
      to,
      path: `${path} ${curve(at.x, at.y, end.x, end.y - 1)}`,
      tip: tipAt(end.x, end.y),
    };
  });
  const waiting = members.filter((task) => !anchors.has(task.id));
  return {
    id,
    cards: [...cards.values()],
    links: drawn,
    width: Math.max(...[...cells.values()].map((cell) => cell.center + cell.width / 2)),
    height: y - gapY,
    priority: taskPriorities[Math.min(...waiting.map(priorityRank))] ?? "p3",
    waiting: waiting.length,
  };
}

const personalGroups = ["Goals", "Tasks", "Errands"];
const personalGroup = (task: Task) =>
  task.kind === "goal" ? "Goals" : task.kind === "errand" ? "Errands" : "Tasks";

/**
 * Sorts every visible task into the one place it is drawn: Now when nothing open is in its
 * way, a tree under the tasks it waits on, the completed strip above or the parked shelf below.
 */
function buildBoard(
  data: FactoryGraphResponse,
  index: GraphIndex,
  nesting: TaskNesting,
  filter: GraphFilter,
  clusters: readonly FactoryCluster[],
): Board {
  const signals = new Map<string, TaskSignal>();
  const cards: Task[] = [];
  for (const node of index.tasks.values()) {
    if (!visibleTask(node, index, filter)) continue;
    signals.set(node.id, taskSignal(node, openBlockers(node, index, nesting).length));
    if (!nesting.host.has(node.id)) cards.push(node);
  }
  const leverage = new Map(data.leverageRanking.map((id, at) => [id, at]));
  // Priority leads everywhere, so a P0 is never below the fold of its own list.
  const order: Order = (a, b) =>
    priorityRank(a) - priorityRank(b) ||
    signalRank[signals.get(a.id)!.signal] - signalRank[signals.get(b.id)!.signal] ||
    b.unlocksCount - a.unlocksCount ||
    (leverage.get(a.id) ?? Infinity) - (leverage.get(b.id) ?? Infinity) ||
    landmark(a).localeCompare(landmark(b));
  const open = cards.filter((task) => taskBand(task) !== "completed");
  const openIds = new Set(open.map((task) => task.id));
  const shelved = (task: Task) => signals.get(task.id)!.signal === "parked";
  const runnable = (task: Task) => !shelved(task) && signals.get(task.id)!.blockers === 0;

  // Trees are the connected groups of unfinished work. A finished task never joins two trees.
  const root = new Map<string, string>();
  const find = (id: string): string => {
    let at = id;
    while (root.get(at) !== at) at = root.get(at)!;
    root.set(id, at);
    return at;
  };
  for (const task of open) root.set(task.id, task.id);
  const links: Link[] = [];
  const seen = new Set<string>();
  for (const edge of nesting.graph.edges) {
    // A retirement replaces a task. It does not gate it.
    if (edge.kind === "retires" || !openIds.has(edge.from) || !openIds.has(edge.to)) continue;
    const key = edge.from + "\n" + edge.to;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push([edge.from, edge.to]);
    root.set(find(edge.from), find(edge.to));
  }
  const components = new Map<string, Task[]>();
  for (const task of open) {
    const key = find(task.id);
    (components.get(key) ?? components.set(key, []).get(key)!).push(task);
  }
  const now: Task[] = [];
  const stranded: Task[] = [];
  const parked: Task[] = [];
  const chained: { id: string; members: Task[]; anchors: Set<string> }[] = [];
  for (const [id, members] of components) {
    if (members.length < 2 || members.every(shelved)) {
      for (const task of members)
        (shelved(task) ? parked : runnable(task) ? now : stranded).push(task);
      continue;
    }
    const anchors = new Set(members.filter(runnable).map((task) => task.id));
    for (const task of members) if (anchors.has(task.id)) now.push(task);
    if (anchors.size < members.length) chained.push({ id, members, anchors });
  }
  const weight = (tree: (typeof chained)[number]) => {
    const waiting = tree.members.filter((task) => !tree.anchors.has(task.id));
    return {
      priority: Math.min(...waiting.map(priorityRank)),
      urgent: Math.min(...waiting.map((task) => signalRank[signals.get(task.id)!.signal])),
      size: waiting.length,
    };
  };
  const trees = chained
    .toSorted((a, b) => {
      const left = weight(a);
      const right = weight(b);
      return (
        left.priority - right.priority ||
        left.urgent - right.urgent ||
        right.size - left.size ||
        a.id.localeCompare(b.id)
      );
    })
    .map((tree) =>
      drawTree(tree.id, tree.members, links, tree.anchors, order, { nesting, index, signals }),
    );

  // Inside a priority, clusters keep the order of the filter strip, so a cluster is always
  // found in the same place.
  const factory = filter.domainScope === "factory";
  const runOrder = (factory ? clusters.map((cluster) => cluster.name) : personalGroups).map(
    (name) => name.toLowerCase(),
  );
  const runRank = (key: string) => {
    const at = runOrder.indexOf(key);
    return at < 0 ? runOrder.length : at;
  };
  const bands = new Map<
    number,
    Map<string, { name: string; cluster: string | null; tasks: Task[] }>
  >();
  for (const task of now) {
    const rank = Math.min(priorityRank(task), taskPriorities.length - 1);
    const cluster = factory ? task.project?.trim() || null : null;
    const name = factory ? (cluster ?? "No cluster") : personalGroup(task);
    const runs = bands.get(rank) ?? bands.set(rank, new Map()).get(rank)!;
    const key = name.toLowerCase();
    (runs.get(key) ?? runs.set(key, { name, cluster, tasks: [] }).get(key)!).tasks.push(task);
  }

  return {
    now: [...bands.entries()]
      .toSorted(([a], [b]) => a - b)
      .map(([rank, runs]): PriorityBand => {
        const sorted = [...runs.entries()]
          .map(([key, run]): ClusterRun => ({ key, ...run, tasks: run.tasks.toSorted(order) }))
          .toSorted((a, b) => runRank(a.key) - runRank(b.key) || a.name.localeCompare(b.name));
        return {
          priority: taskPriorities[rank]!,
          count: sorted.reduce((sum, run) => sum + run.tasks.length, 0),
          runs: sorted,
        };
      }),
    nowCount: now.length,
    trees,
    stranded: stranded.toSorted(order),
    waitingCount: stranded.length + trees.reduce((sum, tree) => sum + tree.waiting, 0),
    completed: cards
      .filter((task) => taskBand(task) === "completed")
      .toSorted((a, b) => (b.doneAt ?? b.updatedAt).localeCompare(a.doneAt ?? a.updatedAt)),
    parked: parked.toSorted(order),
    signals,
    attention: [...signals.entries()]
      .filter(([, value]) => needsYou(value.signal))
      .map(([id]) => index.tasks.get(id)!)
      .toSorted(order),
    count: cards.length,
  };
}

/** A cluster on the filter strip: how much is open in it, and how much of that is P0. */
export interface ClusterPill extends FactoryCluster {
  readonly urgent: number;
}
function clusterPills(index: GraphIndex, filter: GraphFilter): readonly ClusterPill[] {
  const scope: GraphFilter = { ...filter, domainScope: "factory", cluster: null };
  const urgent = new Map<string, number>();
  for (const node of index.tasks.values()) {
    const key = node.project?.trim().toLowerCase();
    if (!key || priorityOf(node) !== "p0" || taskBand(node) === "completed") continue;
    if (visibleTask(node, index, scope)) urgent.set(key, (urgent.get(key) ?? 0) + 1);
  }
  return factoryClusters(index, filter).map((cluster) => ({
    ...cluster,
    urgent: urgent.get(cluster.name.toLowerCase()) ?? 0,
  }));
}

/** Everything the skin derives from one graph under one filter. */
export interface GraphModel {
  readonly index: GraphIndex;
  readonly nesting: TaskNesting;
  readonly board: Board;
  readonly counts: Record<TaskDomain, number>;
  readonly clusters: readonly ClusterPill[];
}
const models = new WeakMap<FactoryGraphResponse, WeakMap<GraphFilter, GraphModel>>();
const indexes = new WeakMap<FactoryGraphResponse, GraphIndex>();

/**
 * The layout is built once per graph and filter, and nothing in it depends on the window,
 * the pointer or the selection. The page hands over a newly built index on every selection
 * though the graph is the same, so the first index of a graph is the one every later render
 * uses: a stable index is what lets the cards skip those renders.
 */
export function graphModel(
  data: FactoryGraphResponse,
  latest: GraphIndex,
  filter: GraphFilter,
): GraphModel {
  const index = indexes.get(data) ?? latest;
  indexes.set(data, index);
  const byFilter = models.get(data) ?? new WeakMap<GraphFilter, GraphModel>();
  models.set(data, byFilter);
  const cached = byFilter.get(filter);
  if (cached) return cached;
  const nesting = nestedSubtasks(index, filter);
  const clusters = filter.domainScope === "factory" ? clusterPills(index, filter) : [];
  const model: GraphModel = {
    index,
    nesting,
    board: buildBoard(data, index, nesting, filter, clusters),
    counts: domainCounts(index, filter),
    clusters,
  };
  byFilter.set(filter, model);
  return model;
}

export interface LineupSeats {
  /** The slot each lineup member holds, counted from one. */
  readonly slots: ReadonlyMap<string, number>;
  /** Tasks that can take a lineup slot with one click. Empty for a read-only viewer. */
  readonly joinable: ReadonlySet<string>;
}
const seated = new WeakMap<GraphIndex, { readonly key: string; readonly seats: LineupSeats }>();

/**
 * Who holds a lineup slot and who may take one, from the roster's keys alone.
 * The roster object is rebuilt whenever any chat changes, and its keys rarely do.
 */
export function lineupSeats(
  index: GraphIndex,
  keys: readonly string[],
  offKeys: readonly string[],
  readOnly: boolean,
): LineupSeats {
  const key = JSON.stringify([keys, offKeys, readOnly]);
  const cached = seated.get(index);
  if (cached?.key === key) return cached.seats;
  const off = new Set(offKeys);
  const slots = new Map<string, number>();
  const joinable = new Set<string>();
  for (const task of index.tasks.values()) {
    const member = taskRosterKey(task.id);
    const slot = keys.indexOf(member) + 1;
    if (slot) slots.set(task.id, slot);
    const band = taskBand(task);
    if (
      !readOnly &&
      !slot &&
      taskDomain(task) === "factory" &&
      band !== "completed" &&
      task.kind !== "errand" &&
      task.kind !== "incident" &&
      task.owner === index.primaryOwner &&
      (off.has(member) || band === "parked")
    )
      joinable.add(task.id);
  }
  const seats = { slots, joinable };
  seated.set(index, { key, seats });
  return seats;
}
