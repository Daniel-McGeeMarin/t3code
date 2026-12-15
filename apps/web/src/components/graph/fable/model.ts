import {
  landmark,
  linkedFactoryProgress,
  openBlockers,
  taskBand,
  taskPhase,
  taskPriorities,
  taskStarted,
  visibleTask,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type FactoryGraphResponse } from "@t3tools/contracts";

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

export const needsYou = (signal: Signal) => signal === "needs" || signal === "failed";

/** The tally a glance should answer, in the order it is read. */
export const tallyKeys = ["needs", "working", "blocked", "ready", "parked", "done"] as const;
export type TallyKey = (typeof tallyKeys)[number];
export const tallyLabel: Record<TallyKey, string> = {
  needs: "Need you",
  working: "Working",
  blocked: "Blocked",
  ready: "Ready",
  parked: "Parked",
  done: "Done",
};
export function tallyKey(signal: Signal): TallyKey {
  if (signal === "failed") return "needs";
  if (signal === "idle") return "ready";
  return signal;
}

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
const priorityRank = (node: Task) => {
  const at = taskPriorities.findIndex((p) => p === node.effectivePriority.toLowerCase());
  return at < 0 ? taskPriorities.length : at;
};

/** Cuts at a word boundary, so a long title never ends in the middle of a word. */
export function clip(text: string, max: number) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  const head = at > max * 0.6 ? cut.slice(0, at) : clean.slice(0, max);
  return head.replace(/[\s,;:.\-–—(/]+$/, "") + "…";
}
export const tileTitle = (node: Task, max = 56) => clip(landmark(node), max);

// A track is drawn on a fixed grid, so its connectors need no DOM measurement.
export const trackGapX = 46;
export const trackGapY = 10;
/** Room on the left of a track for the stub that leads in from finished work. */
export const stubWidth = 38;
export const rowHeight = 26;
/** A tile lists at most this many nested rows, then one row that counts the rest. */
export const rowLimit = 5;
const rowsBlock = (count: number, header = 0) =>
  count ? 9 + header + (Math.min(count, rowLimit) + (count > rowLimit ? 1 : 0)) * rowHeight : 0;
/** The header line above the Factory work a personal goal waits on. */
export const linkedHeader = 20;

/** A tile is as tall as its title needs: one line or two. */
export const tileBase = (lines: 1 | 2) => (lines === 1 ? 82 : 101);

const narrowGlyph = /[iljtfrI.,:;'|!()[\] ]/;
const wideGlyph = /[mwMW@%]/;
/** Estimates rendered width without touching the DOM. Errs slightly wide. */
export function textWidth(text: string, size: number) {
  let em = 0;
  for (const glyph of text)
    em += narrowGlyph.test(glyph)
      ? 0.31
      : wideGlyph.test(glyph)
        ? 0.86
        : /[A-Z]/.test(glyph)
          ? 0.67
          : /[0-9]/.test(glyph)
            ? 0.62
            : glyph.charCodeAt(0) > 0x2e80
              ? 1
              : 0.565;
  return em * size * 1.02;
}
/** Shortens to whole words that fit the width, so nothing is cut in the middle of a word. */
export function fitText(text: string, px: number, size: number) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (textWidth(clean, size) <= px) return clean;
  const words = clean.split(" ");
  while (words.length > 1) {
    words.pop();
    const candidate = words.join(" ").replace(/[\s,;:.\-–—(/]+$/, "") + "…";
    if (textWidth(candidate, size) <= px) return candidate;
  }
  return clip(clean, Math.max(4, Math.floor(px / (size * 0.6))));
}
/** The title a tile shows and the lines it takes. CSS clamps to the same count either way. */
export function titleFit(node: Task, width: number): { text: string; lines: 1 | 2 } {
  const marked = node.kind === "lever" || node.kind === "goal" || node.kind === "incident";
  const room = width - 22 - (marked ? 18 : 0);
  const full = landmark(node).replace(/\s+/g, " ").trim();
  if (textWidth(full, 14) <= room) return { text: full, lines: 1 };
  return { text: clip(full, Math.floor((room * 2) / 8.2) - 3), lines: 2 };
}

export interface Station {
  readonly task: Task;
  readonly col: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  readonly lines: 1 | 2;
  readonly subtasks: readonly Task[];
}
export interface Route {
  readonly key: string;
  readonly from: string;
  readonly to: string;
  readonly path: string;
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
}
/** Finished work a station was built on, drawn as a short cleared lead-in. */
export interface Stub {
  readonly to: string;
  readonly tasks: readonly Task[];
  readonly keys: readonly string[];
  readonly x: number;
  readonly y: number;
}
export interface Track {
  readonly id: string;
  readonly stations: readonly Station[];
  readonly routes: readonly Route[];
  readonly stubs: readonly Stub[];
  readonly width: number;
  readonly height: number;
  readonly columns: number;
  /** Open tasks in the chain, and how many of them still wait on another. */
  readonly open: number;
  readonly waiting: number;
}
export interface LedgerGroup {
  readonly key: string;
  readonly name: string;
  /** A Factory cluster name, which carries a tone. Null for a Personal group. */
  readonly cluster: string | null;
  readonly tasks: readonly Task[];
}
export interface Board {
  readonly tracks: readonly Track[];
  readonly groups: readonly LedgerGroup[];
  readonly completed: readonly Task[];
  readonly parked: readonly Task[];
  /** Every task on screen, nested subtasks included. */
  readonly signals: ReadonlyMap<string, TaskSignal>;
  /** Tasks that need their owner, most urgent first. */
  readonly attention: readonly Task[];
  readonly tally: Record<TallyKey, number>;
  /** Top-level tasks on screen. Zero means the filters hide everything. */
  readonly count: number;
  readonly tileWidth: number;
}

interface Chain {
  readonly id: string;
  readonly members: readonly Task[];
  /** Columns of tasks, left to right. Every link points to a later column. */
  readonly columns: readonly (readonly Task[])[];
  readonly edges: readonly (readonly [string, string])[];
  readonly col: ReadonlyMap<string, number>;
  /** Finished prerequisites of each member. */
  readonly proved: ReadonlyMap<string, readonly Task[]>;
}

/** Orders a connected group of open tasks into columns. Nothing here depends on pixel sizes. */
function arrange(
  id: string,
  members: readonly Task[],
  links: readonly (readonly [string, string])[],
  proved: ReadonlyMap<string, readonly Task[]>,
  order: (a: Task, b: Task) => number,
): Chain {
  const ids = new Set(members.map((task) => task.id));
  const inside = links.filter(([from, to]) => ids.has(from) && ids.has(to));
  const next = new Map<string, string[]>();
  for (const [from, to] of inside) (next.get(from) ?? next.set(from, []).get(from)!).push(to);
  // Drop a link that a longer path already implies. The inspector still lists it.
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
  const edges = inside.filter(([from, to]) => !implied(from, to));
  const before = new Map<string, string[]>();
  const after = new Map<string, string[]>();
  for (const [from, to] of edges) {
    (before.get(to) ?? before.set(to, []).get(to)!).push(from);
    (after.get(from) ?? after.set(from, []).get(from)!).push(to);
  }
  // Longest path from a source decides the column, so every link points right.
  const col = new Map<string, number>();
  const degree = new Map(members.map((task) => [task.id, before.get(task.id)?.length ?? 0]));
  let frontier = members.filter((task) => degree.get(task.id) === 0).map((task) => task.id);
  for (const source of frontier) col.set(source, 0);
  while (frontier.length) {
    const following: string[] = [];
    for (const current of frontier)
      for (const target of after.get(current) ?? []) {
        col.set(target, Math.max(col.get(target) ?? 0, col.get(current)! + 1));
        const remaining = degree.get(target)! - 1;
        degree.set(target, remaining);
        if (remaining === 0) following.push(target);
      }
    frontier = following;
  }
  // A cycle from an older server has no source. Its tasks still get a column.
  const last = Math.max(0, ...col.values());
  for (const task of members) if (!col.has(task.id)) col.set(task.id, last + 1);
  const columns: Task[][] = [];
  for (const task of members) (columns[col.get(task.id)!] ??= []).push(task);
  const slot = new Map<string, number>();
  for (const [at, column] of columns.entries()) {
    const mean = (task: Task) => {
      const sources = (before.get(task.id) ?? []).map((from) => slot.get(from) ?? 0.5);
      return sources.length ? sources.reduce((sum, value) => sum + value, 0) / sources.length : 0.5;
    };
    column.sort((a, b) => (at === 0 ? 0 : mean(a) - mean(b)) || order(a, b));
    for (const [row, task] of column.entries()) slot.set(task.id, (row + 0.5) / column.length);
  }
  return { id, members, columns, edges, col, proved };
}

function drawTrack(chain: Chain, { tileWidth, nesting, index }: LayoutInput): Track {
  const { columns, edges, col, proved } = chain;
  const fit = new Map(chain.members.map((task) => [task.id, titleFit(task, tileWidth)]));
  const heightOf = (task: Task) =>
    tileBase(fit.get(task.id)!.lines) +
    rowsBlock(nesting.subtasks.get(task.id)?.length ?? 0) +
    rowsBlock(linkedFactoryProgress(task, index)?.total ?? 0, linkedHeader);
  const columnHeight = (column: readonly Task[]) =>
    column.reduce((sum, task) => sum + heightOf(task), 0) + (column.length - 1) * trackGapY;
  const inner = Math.max(...columns.map(columnHeight));
  const skips = edges.filter(([from, to]) => col.get(to)! - col.get(from)! > 1);
  const lift = skips.length ? 12 + skips.length * 7 : 0;
  const lead = proved.size ? stubWidth : 0;
  const stations = new Map<string, Station>();
  for (const [at, column] of columns.entries()) {
    let y = lift + Math.round((inner - columnHeight(column)) / 2);
    for (const task of column) {
      const height = heightOf(task);
      stations.set(task.id, {
        task,
        col: at,
        x: lead + at * (tileWidth + trackGapX),
        y,
        width: tileWidth,
        height,
        title: fit.get(task.id)!.text,
        lines: fit.get(task.id)!.lines,
        subtasks: nesting.subtasks.get(task.id) ?? [],
      });
      y += height + trackGapY;
    }
  }
  const anchor = (station: Station) => station.y + tileBase(station.lines) / 2;
  let skipped = 0;
  const routes = edges.map(([from, to]): Route => {
    const a = stations.get(from)!;
    const b = stations.get(to)!;
    const start = { x: a.x + a.width, y: anchor(a) };
    const end = { x: b.x, y: anchor(b) };
    const bend = trackGapX / 2;
    let path = `M ${start.x} ${start.y} C ${start.x + bend} ${start.y}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`;
    if (b.col - a.col > 1) {
      // A link that jumps a column travels above the tiles, never under one.
      const top = lift - 10 - skipped++ * 7;
      path = `M ${start.x} ${start.y} C ${start.x + bend} ${start.y}, ${start.x + bend} ${top}, ${start.x + trackGapX} ${top} L ${end.x - trackGapX} ${top} C ${end.x - bend} ${top}, ${end.x - bend} ${end.y}, ${end.x} ${end.y}`;
    }
    return { key: JSON.stringify([from, to]), from, to, path, start, end };
  });
  const stubs = [...proved].map(([to, tasks]): Stub => {
    const station = stations.get(to)!;
    return {
      to,
      tasks,
      keys: tasks.map((task) => JSON.stringify([task.id, to])),
      x: station.x,
      y: anchor(station),
    };
  });
  return {
    id: chain.id,
    stations: [...stations.values()],
    routes,
    stubs,
    width: lead + columns.length * tileWidth + (columns.length - 1) * trackGapX,
    height: lift + inner,
    columns: columns.length,
    open: chain.members.length,
    waiting: chain.members.filter((task) => openBlockers(task, index, nesting).length > 0).length,
  };
}

interface LayoutInput {
  readonly tileWidth: number;
  readonly nesting: TaskNesting;
  readonly index: GraphIndex;
}

/** The narrowest tile that still holds a status, a title and a chat button. */
const minTile = 184;
const maxTile = 248;
/** The ledger sits beside the chains when it can keep at least this much room. */
const ledgerRoom = (boardWidth: number) => (boardWidth >= 1320 ? 380 : 236);
const zoneGap = 26;
/** Padding and border of a track. */
const trackChrome = 22;

/**
 * One tile width for every chain: the widest that lets the longest chain fit, beside the
 * ledger when the board is wide enough for both and across the whole board when it is not.
 */
function fitTiles(chains: readonly Chain[], boardWidth: number, ledger: boolean) {
  if (!chains.length) return maxTile;
  const fit = (room: number) =>
    Math.min(
      ...chains.map((chain) =>
        Math.floor(
          (room -
            trackChrome -
            (chain.proved.size ? stubWidth : 0) -
            (chain.columns.length - 1) * trackGapX) /
            chain.columns.length,
        ),
      ),
    );
  const beside = ledger ? fit(boardWidth - zoneGap - ledgerRoom(boardWidth)) : 0;
  const width = beside >= 204 ? beside : fit(boardWidth);
  return Math.max(minTile, Math.min(maxTile, width));
}

/**
 * Sorts every visible task into the one place it is drawn: a dependency chain laid out
 * left to right, a ledger row beside its cluster, the finished shelf or the parked shelf.
 */
export function buildBoard(
  data: FactoryGraphResponse,
  index: GraphIndex,
  nesting: TaskNesting,
  filter: GraphFilter,
  boardWidth: number,
): Board {
  const signals = new Map<string, TaskSignal>();
  const cards: Task[] = [];
  for (const node of index.tasks.values()) {
    if (!visibleTask(node, index, filter)) continue;
    signals.set(node.id, taskSignal(node, openBlockers(node, index, nesting).length));
    if (!nesting.host.has(node.id)) cards.push(node);
  }
  const leverage = new Map(data.leverageRanking.map((id, at) => [id, at]));
  const order = (a: Task, b: Task) =>
    signalRank[signals.get(a.id)!.signal] - signalRank[signals.get(b.id)!.signal] ||
    priorityRank(a) - priorityRank(b) ||
    b.unlocksCount - a.unlocksCount ||
    (leverage.get(a.id) ?? Infinity) - (leverage.get(b.id) ?? Infinity) ||
    landmark(a).localeCompare(landmark(b));
  const byId = new Map(cards.map((task) => [task.id, task]));
  const open = cards.filter((task) => taskBand(task) !== "completed");
  const openIds = new Set(open.map((task) => task.id));

  // Chains are the connected groups of unfinished work. A finished task never joins two chains.
  const root = new Map<string, string>();
  const find = (id: string): string => {
    let at = id;
    while (root.get(at) !== at) at = root.get(at)!;
    root.set(id, at);
    return at;
  };
  for (const task of open) root.set(task.id, task.id);
  const links: (readonly [string, string])[] = [];
  const seen = new Set<string>();
  for (const edge of nesting.graph.edges) {
    // A retirement replaces a task. It does not gate it.
    if (edge.kind === "retires" || !byId.has(edge.from) || !byId.has(edge.to)) continue;
    const key = edge.from + "\n" + edge.to;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!openIds.has(edge.to)) continue;
    links.push([edge.from, edge.to]);
    if (openIds.has(edge.from)) root.set(find(edge.from), find(edge.to));
  }
  const components = new Map<string, Task[]>();
  for (const task of open) {
    const key = find(task.id);
    (components.get(key) ?? components.set(key, []).get(key)!).push(task);
  }
  const chains: Chain[] = [];
  const loose: Task[] = [];
  const parked: Task[] = [];
  for (const [key, members] of components) {
    const alive = members.filter((task) => taskBand(task) !== "parked");
    if (members.length < 2 || !alive.length) {
      for (const task of members) (taskBand(task) === "parked" ? parked : loose).push(task);
      continue;
    }
    // The finished work a chain was built on leads into it as a cleared stub.
    const inChain = new Set(members.map((task) => task.id));
    const proved = new Map<string, Task[]>();
    for (const [from, to] of links)
      if (inChain.has(to) && !openIds.has(from))
        (proved.get(to) ?? proved.set(to, []).get(to)!).push(byId.get(from)!);
    chains.push(arrange(key, members, links, proved, order));
  }
  const tileWidth = fitTiles(chains, boardWidth, loose.length > 0);
  const tracks = chains.map((chain) => drawTrack(chain, { tileWidth, nesting, index }));
  const trackWeight = (track: Track) => {
    return {
      unlocks: Math.max(0, ...track.stations.map((station) => station.task.unlocksCount)),
      priority: Math.min(...track.stations.map((station) => priorityRank(station.task))),
    };
  };
  tracks.sort((a, b) => {
    const left = trackWeight(a);
    const right = trackWeight(b);
    return (
      right.unlocks - left.unlocks ||
      left.priority - right.priority ||
      b.open - a.open ||
      a.id.localeCompare(b.id)
    );
  });

  const groups = new Map<string, { name: string; cluster: string | null; tasks: Task[] }>();
  const personalGroup = (task: Task) =>
    task.kind === "goal" ? "Goals" : task.kind === "errand" ? "Errands" : "Tasks";
  for (const task of loose) {
    const factory = taskDomain(task) === "factory";
    const cluster = factory ? task.project?.trim() || null : null;
    const name = factory ? (cluster ?? "No cluster") : personalGroup(task);
    const key = name.toLowerCase();
    (groups.get(key) ?? groups.set(key, { name, cluster, tasks: [] }).get(key)!).tasks.push(task);
  }
  const personalOrder = ["goals", "tasks", "errands"];
  const ledger = [...groups.entries()]
    .map(([key, group]): LedgerGroup => ({ key, ...group, tasks: group.tasks.sort(order) }))
    .sort((a, b) =>
      filter.domainScope === "personal"
        ? personalOrder.indexOf(a.key) - personalOrder.indexOf(b.key)
        : Number(!a.cluster) - Number(!b.cluster) ||
          b.tasks.length - a.tasks.length ||
          a.name.localeCompare(b.name),
    );

  const tally: Record<TallyKey, number> = {
    needs: 0,
    working: 0,
    blocked: 0,
    ready: 0,
    parked: 0,
    done: 0,
  };
  for (const task of cards) tally[tallyKey(signals.get(task.id)!.signal)]++;
  const attention = [...signals.entries()]
    .filter(([, value]) => needsYou(value.signal))
    .map(([id]) => index.tasks.get(id)!)
    .sort(order);
  return {
    tracks,
    groups: ledger,
    completed: cards
      .filter((task) => taskBand(task) === "completed")
      .sort((a, b) => (b.doneAt ?? b.updatedAt).localeCompare(a.doneAt ?? a.updatedAt)),
    parked: parked.sort(order),
    signals,
    attention,
    tally,
    count: cards.length,
    tileWidth,
  };
}
