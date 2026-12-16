import {
  clusterTone,
  openBlockers,
  subtaskInset,
  subtaskRowHeight,
  taskBand,
  taskKindLabel,
  taskPriorities,
  visibleTask,
  type ClusterTone,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskBand,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type FactoryGraphEdge, type FactoryGraphResponse } from "@t3tools/contracts";

/** One card on the board. `height` already includes its nested subtask rows. */
export interface PlusRect {
  readonly node: Task;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly subtasks: readonly Task[];
  /** Open upstream tasks, without the subtasks nested in the card itself. */
  readonly blockers: number;
}
export interface PlusConnector {
  /** Keyed like `directionalTaskChain`, so a trace can look its edges up. */
  readonly key: string;
  readonly edge: FactoryGraphEdge;
  readonly path: string;
  readonly start: { readonly x: number; readonly y: number };
  /** Where the arrowhead lands. Null for a link that cannot be drawn top to bottom. */
  readonly end: { readonly x: number; readonly y: number } | null;
  readonly tone: "past" | "blocks" | "soft";
}
interface PlusBand {
  readonly band: "completed" | "frontier" | "parked";
  readonly y: number;
  readonly count: number;
}
/** The quiet panel behind one dependency chain. */
interface PlusLane {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
/** The caption above a run of independent cards from one cluster. */
interface PlusGroupLabel {
  readonly key: string;
  readonly name: string;
  readonly tone: ClusterTone | null;
  /** Shown where the group starts. A group that wraps repeats its name without the count. */
  readonly count: number | null;
  readonly x: number;
  readonly y: number;
  readonly width: number;
}
export interface PlusLayout {
  readonly cards: ReadonlyMap<string, PlusRect>;
  readonly connectors: readonly PlusConnector[];
  readonly bands: readonly PlusBand[];
  readonly lanes: readonly PlusLane[];
  readonly labels: readonly PlusGroupLabel[];
  readonly width: number;
  readonly height: number;
  readonly scale: number;
  /** The top of the Ready & Active band, where the board opens. */
  readonly now: number;
  readonly blocked: number;
}

interface Entry {
  readonly node: Task;
  readonly band: TaskBand;
  readonly done: boolean;
  readonly height: number;
  readonly subtasks: readonly Task[];
  readonly blockers: number;
}
/** A place in a chain row: a card, or the trunk a longer link runs down between cards. */
interface Slot {
  readonly entry: Entry | null;
  readonly width: number;
  readonly row: number;
  readonly above: Slot[];
  readonly below: Slot[];
  at: number;
  x: number;
}
interface ChainRow {
  readonly slots: Slot[];
  readonly done: boolean;
  top: number;
  height: number;
}
interface ChainPlan {
  readonly id: string;
  readonly lead: Entry;
  readonly size: number;
  readonly rows: readonly ChainRow[];
  readonly routes: readonly { readonly edge: FactoryGraphEdge; readonly slots: readonly Slot[] }[];
  readonly stray: readonly FactoryGraphEdge[];
  readonly width: number;
  /** Height of the completed rows above the Now line, and of the open rows below it. */
  readonly up: number;
  readonly down: number;
}
interface Metrics {
  readonly cardWidth: number;
  readonly gap: number;
}

const rowGap = 48;
const labelHeight = 24;
const bandHeight = 54;
const laneInset = 9;

const kindRank = (node: Task) => (node.kind === "lever" || node.kind === "incident" ? 0 : 1);
const priorityRank = (node: Task) => {
  const at = taskPriorities.findIndex((p) => p === node.effectivePriority.toLowerCase());
  return at < 0 ? taskPriorities.length : at;
};
const edgeKey = ({ from, to }: FactoryGraphEdge) => JSON.stringify([from, to]);
const finished = (entry: Entry) => entry.node.doneAt ?? entry.node.updatedAt;

function chunk<T>(items: readonly T[], most: number): T[][] {
  if (!items.length) return [];
  const lines = Math.ceil(items.length / most);
  const each = Math.ceil(items.length / lines);
  const result: T[][] = [];
  for (let first = 0; first < items.length; first += each)
    result.push(items.slice(first, first + each));
  return result;
}

/**
 * Lays one dependency chain out as rows: every link runs from a row to a lower one.
 * Completed work stacks above the Now line and open work below it, one dependency deeper per row.
 */
function planChain(
  id: string,
  entries: readonly Entry[],
  edges: readonly FactoryGraphEdge[],
  most: number,
  { cardWidth, gap }: Metrics,
): ChainPlan {
  const byId = new Map(entries.map((entry) => [entry.node.id, entry]));
  const outgoing = new Map<string, FactoryGraphEdge[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.from) ?? [];
    list.push(edge);
    outgoing.set(edge.from, list);
  }
  // An older server can report a cycle. The link that closes it is drawn, but orders nothing.
  const state = new Map<string, "open" | "closed">();
  const loops = new Set<FactoryGraphEdge>();
  const visit = (node: string) => {
    state.set(node, "open");
    for (const edge of outgoing.get(node) ?? []) {
      const seen = state.get(edge.to);
      if (seen === "open") loops.add(edge);
      else if (!seen) visit(edge.to);
    }
    state.set(node, "closed");
  };
  for (const entry of entries) if (!state.has(entry.node.id)) visit(entry.node.id);
  const flow: FactoryGraphEdge[] = [];
  const stray: FactoryGraphEdge[] = [];
  for (const edge of edges) {
    // Completed work always sits above open work, whatever a stale link says.
    const upward = byId.get(edge.to)!.done && !byId.get(edge.from)!.done;
    (loops.has(edge) || upward ? stray : flow).push(edge);
  }
  const before = new Map<string, string[]>();
  const after = new Map<string, string[]>();
  for (const { from, to } of flow) {
    before.set(to, [...(before.get(to) ?? []), from]);
    after.set(from, [...(after.get(from) ?? []), to]);
  }
  const depths = new Map<string, number>();
  const depth = (node: string): number => {
    const known = depths.get(node);
    if (known !== undefined) return known;
    let deepest = 0;
    for (const prior of before.get(node) ?? [])
      if (!byId.get(prior)!.done) deepest = Math.max(deepest, depth(prior) + 1);
    depths.set(node, deepest);
    return deepest;
  };
  const lifts = new Map<string, number>();
  const lift = (node: string): number => {
    const known = lifts.get(node);
    if (known !== undefined) return known;
    let highest = 1;
    for (const next of after.get(node) ?? [])
      if (byId.get(next)!.done) highest = Math.max(highest, lift(next) + 1);
    lifts.set(node, highest);
    return highest;
  };
  const completed = new Map<number, Entry[]>();
  const open = new Map<number, Entry[]>();
  for (const entry of entries) {
    const levels = entry.done ? completed : open;
    const level = entry.done ? lift(entry.node.id) : depth(entry.node.id);
    levels.set(level, [...(levels.get(level) ?? []), entry]);
  }
  const rows: ChainRow[] = [];
  const slotOf = new Map<string, Slot>();
  const addRows = (level: readonly Entry[], done: boolean) => {
    for (const line of chunk(level, most)) {
      const slots = line.map((entry, at): Slot => {
        const slot = { entry, width: cardWidth, row: rows.length, above: [], below: [], at, x: 0 };
        slotOf.set(entry.node.id, slot);
        return slot;
      });
      rows.push({ slots, done, top: 0, height: 0 });
    }
  };
  // The most recent proof sits nearest the Now line.
  for (const level of [...completed.keys()].sort((a, b) => b - a))
    addRows(
      completed.get(level)!.toSorted((a, b) => finished(a).localeCompare(finished(b))),
      true,
    );
  for (const level of [...open.keys()].sort((a, b) => a - b)) addRows(open.get(level)!, false);

  // A link that skips rows runs down a trunk between the cards, never under one.
  // Links that share a source or a target share one trunk, so a wide fan stays one line.
  const span = (edge: FactoryGraphEdge) => slotOf.get(edge.to)!.row - slotOf.get(edge.from)!.row;
  const longOut = new Map<string, number>();
  const longIn = new Map<string, number>();
  for (const edge of flow) {
    if (span(edge) < 2) continue;
    longOut.set(edge.from, (longOut.get(edge.from) ?? 0) + 1);
    longIn.set(edge.to, (longIn.get(edge.to) ?? 0) + 1);
  }
  const trunks = new Map<string, Slot>();
  const link = (upper: Slot, lower: Slot) => {
    if (upper.below.includes(lower)) return;
    upper.below.push(lower);
    lower.above.push(upper);
  };
  const routes = flow.map((edge) => {
    const from = slotOf.get(edge.from)!;
    const to = slotOf.get(edge.to)!;
    const slots = [from];
    const bundle =
      (longOut.get(edge.from) ?? 0) > (longIn.get(edge.to) ?? 0)
        ? ["from", edge.from]
        : ["to", edge.to];
    for (let row = from.row + 1; row < to.row; row++) {
      const key = JSON.stringify([...bundle, row]);
      let trunk = trunks.get(key);
      if (!trunk) {
        const line = rows[row]!.slots;
        trunk = {
          entry: null,
          width: 0,
          row,
          above: [],
          below: [],
          at: line.length,
          x: 0,
        };
        trunks.set(key, trunk);
        line.push(trunk);
      }
      slots.push(trunk);
    }
    slots.push(to);
    for (let i = 1; i < slots.length; i++) link(slots[i - 1]!, slots[i]!);
    return { edge, slots };
  });

  // Order each row by where its neighbours sit, and keep the pass with the fewest crossings.
  // Between two equal passes, the one that keeps trunks between cards makes the narrower lane.
  const middle = (slots: readonly Slot[]) => slots.reduce((sum, s) => sum + s.at, 0) / slots.length;
  const sortRow = (row: ChainRow, side: "above" | "below") => {
    const keyed = row.slots.map((slot) => ({
      slot,
      key: slot[side].length ? middle(slot[side]) : slot.at,
    }));
    keyed.sort((a, b) => a.key - b.key || a.slot.at - b.slot.at);
    for (const [at, { slot }] of keyed.entries()) {
      row.slots[at] = slot;
      slot.at = at;
    }
  };
  const cost = () => {
    let total = 0;
    for (const row of rows) {
      if (!row.slots[0]!.entry) total++;
      if (!row.slots.at(-1)!.entry) total++;
      const links = row.slots.flatMap((upper) => upper.below.map((lower) => [upper.at, lower.at]));
      for (let i = 0; i < links.length; i++)
        for (let j = i + 1; j < links.length; j++)
          if ((links[i]![0]! - links[j]![0]!) * (links[i]![1]! - links[j]![1]!) < 0) total += 100;
    }
    return total;
  };
  let best = { cost: cost(), order: rows.map((row) => [...row.slots]) };
  for (let pass = 0; pass < 8 && best.cost > 0; pass++) {
    if (pass % 2 === 0) for (let r = 1; r < rows.length; r++) sortRow(rows[r]!, "above");
    else for (let r = rows.length - 2; r >= 0; r--) sortRow(rows[r]!, "below");
    const next = cost();
    if (next < best.cost) best = { cost: next, order: rows.map((row) => [...row.slots]) };
  }
  for (const [r, order] of best.order.entries())
    for (const [at, slot] of order.entries()) {
      rows[r]!.slots[at] = slot;
      slot.at = at;
    }

  // Centre every card over what it unlocks and under what it waits on. A row keeps its order
  // and its spacing, and otherwise moves as close to that centre as its neighbours allow.
  // A trunk runs down the middle of the gap between two cards, so it costs a row no width.
  const apart = (a: Slot, b: Slot) =>
    a.entry && b.entry ? cardWidth + gap : a.entry || b.entry ? (cardWidth + gap) / 2 : 10;
  const offsetsOf = (row: ChainRow) => {
    const offsets = [0];
    for (let i = 1; i < row.slots.length; i++)
      offsets.push(offsets[i - 1]! + apart(row.slots[i - 1]!, row.slots[i]!));
    return offsets;
  };
  const extent = (row: ChainRow) => ({
    left: row.slots[0]!.x - row.slots[0]!.width / 2,
    right: row.slots.at(-1)!.x + row.slots.at(-1)!.width / 2,
  });
  // The lane is as wide as its widest row. Every other row moves freely inside that width.
  let room = 0;
  for (const row of rows) {
    const first = row.slots[0]!;
    const last = row.slots.at(-1)!;
    room = Math.max(room, offsetsOf(row).at(-1)! + (first.width + last.width) / 2);
  }
  const settle = (row: ChainRow, wanted: (slot: Slot) => readonly Slot[]) => {
    const offsets = offsetsOf(row);
    const pools: { sum: number; weight: number; size: number }[] = [];
    for (const [i, slot] of row.slots.entries()) {
      const near = wanted(slot);
      const weight = near.length ? (slot.entry ? 1 : 3) : 0.05;
      const target = near.length ? near.reduce((sum, s) => sum + s.x, 0) / near.length : slot.x;
      pools.push({ sum: (target - offsets[i]!) * weight, weight, size: 1 });
      while (pools.length > 1) {
        const last = pools.at(-1)!;
        const prior = pools.at(-2)!;
        if (prior.sum / prior.weight <= last.sum / last.weight) break;
        prior.sum += last.sum;
        prior.weight += last.weight;
        prior.size += last.size;
        pools.pop();
      }
    }
    let i = 0;
    for (const pool of pools)
      for (let n = 0; n < pool.size; n++, i++)
        row.slots[i]!.x = pool.sum / pool.weight + offsets[i]!;
    const { left, right } = extent(row);
    const shift = left < 0 || right - left > room ? -left : right > room ? room - right : 0;
    if (shift) for (const slot of row.slots) slot.x += shift;
  };
  for (const row of rows) settle(row, () => []);
  for (let pass = 0; pass < 6; pass++) {
    for (let r = 1; r < rows.length; r++) settle(rows[r]!, (slot) => slot.above);
    for (let r = rows.length - 2; r >= 0; r--) settle(rows[r]!, (slot) => slot.below);
  }
  // Enough rounds for a card with one link above and one below to end up dead straight.
  for (let pass = 0; pass < 10; pass++)
    for (const row of rows) settle(row, (slot) => [...slot.above, ...slot.below]);

  // With one card to a row, the cards form one straight column and the trunks take its sides.
  if (rows.every((row) => row.slots.filter((slot) => slot.entry).length === 1))
    for (const row of rows) {
      const card = row.slots.find((slot) => slot.entry)!.x;
      for (const slot of row.slots) slot.x -= card;
    }
  let left = Infinity;
  let right = -Infinity;
  for (const row of rows) {
    left = Math.min(left, extent(row).left);
    right = Math.max(right, extent(row).right);
  }
  for (const row of rows) for (const slot of row.slots) slot.x = Math.round(slot.x - left);

  let up = 0;
  let down = 0;
  for (const row of rows) {
    row.height = Math.max(...row.slots.map((slot) => slot.entry?.height ?? 0));
    if (row.done) {
      row.top = up;
      up += row.height + rowGap;
    } else {
      row.top = down;
      down += row.height + rowGap;
    }
  }
  return {
    id,
    lead: entries[0]!,
    size: entries.length,
    rows,
    routes,
    stray,
    width: Math.ceil(right - left),
    up: Math.max(0, up - rowGap),
    down: Math.max(0, down - rowGap),
  };
}

/** Takes one shelf of lanes off the queue: the first chain, then every later one that still fits beside it. */
function takeShelf(queue: ChainPlan[], gap: number, room: number) {
  const shelf: ChainPlan[] = [];
  let used = 0;
  for (let at = 0; at < queue.length;) {
    const chain = queue[at]!;
    const next = used + (shelf.length ? gap : 0) + chain.width;
    if (shelf.length && next > room + 0.5) {
      at++;
      continue;
    }
    shelf.push(chain);
    used = next;
    queue.splice(at, 1);
  }
  return shelf;
}

interface Columns {
  readonly count: number;
  readonly left: number;
  /** The distance from one card's left edge to the next. */
  readonly step: number;
}
interface Group {
  readonly key: string;
  readonly name: string;
  readonly tone: ClusterTone | null;
  readonly entries: Entry[];
}

/**
 * The Original+ board: Original's top-to-bottom bands, with every dependency chain drawn as
 * its own lane and the tasks that depend on nothing gathered beside the lanes by cluster.
 */
export function originalPlusLayout(
  data: FactoryGraphResponse,
  index: GraphIndex,
  filter: GraphFilter,
  nesting: TaskNesting,
  viewportWidth: number,
  zoom: number,
): PlusLayout {
  const scale = zoom / 100;
  const width = Math.min(1500, Math.floor(viewportWidth / scale));
  const margin = width < 560 ? 21 : width < 880 ? 28 : 32;
  const gap = width < 880 ? 16 : 26;
  const inner = Math.max(1, width - margin * 2);
  const columns = Math.max(1, Math.min(5, Math.floor((inner + gap) / (208 + gap))));
  // Room between the lanes and the independent cards beside them, and for a trunk at a lane's edge.
  const slack = columns < 3 ? 0 : 28;
  const cardWidth = Math.min(
    columns === 1 ? 400 : 310,
    Math.floor((inner - (columns - 1) * gap - slack) / columns),
  );
  const metrics: Metrics = { cardWidth, gap };
  const pitch = cardWidth + gap;
  const spanOf = (count: number) => count * pitch - gap;
  const origin = Math.round((width - spanOf(columns) - slack) / 2);

  const rank = new Map(data.leverageRanking.map((id, i) => [id, i]));
  // Highest impact first: levers, then priority, then how much each one unlocks.
  const order = ({ node: a }: Entry, { node: b }: Entry) =>
    kindRank(a) - kindRank(b) ||
    priorityRank(a) - priorityRank(b) ||
    b.unlocksCount - a.unlocksCount ||
    (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) ||
    (a.activeSlot ?? Infinity) - (b.activeSlot ?? Infinity) ||
    Number(a.kind === "goal") - Number(b.kind === "goal") ||
    a.title.localeCompare(b.title);

  const entries = new Map<string, Entry>();
  for (const node of index.tasks.values()) {
    if (nesting.host.has(node.id) || !visibleTask(node, index, filter)) continue;
    const blockers = openBlockers(node, index, nesting).length;
    const band = taskBand(node, blockers > 0);
    const subtasks = nesting.subtasks.get(node.id) ?? [];
    const height =
      (band === "completed" ? 116 : 156) +
      (subtasks.length ? subtaskInset + subtasks.length * subtaskRowHeight() : 0);
    entries.set(node.id, { node, band, done: band === "completed", height, subtasks, blockers });
  }

  // A chain is every card reachable from another over a drawn link.
  const links = nesting.graph.edges.filter((e) => entries.has(e.from) && entries.has(e.to));
  const root = new Map<string, string>();
  const find = (id: string): string => {
    let top = id;
    while (root.has(top)) top = root.get(top)!;
    if (top !== id) root.set(id, top);
    return top;
  };
  for (const { from, to } of links) {
    const a = find(from);
    const b = find(to);
    if (a !== b) root.set(a, b);
  }
  const linked = new Set(links.flatMap((e) => [e.from, e.to]));
  const members = new Map<string, Entry[]>();
  const chainEdges = new Map<string, FactoryGraphEdge[]>();
  for (const id of linked) {
    const chain = find(id);
    members.set(chain, [...(members.get(chain) ?? []), entries.get(id)!]);
  }
  for (const edge of links) {
    const chain = find(edge.from);
    chainEdges.set(chain, [...(chainEdges.get(chain) ?? []), edge]);
  }
  const loose = [...entries.values()].filter((entry) => !linked.has(entry.node.id));
  const looseOpen = loose.filter((e) => e.band === "frontier" || e.band === "blocked");
  const looseDone = loose
    .filter((e) => e.done)
    .sort((a, b) => finished(a).localeCompare(finished(b)));
  const looseParked = loose.filter((e) => e.band === "parked");

  // Independent cards are gathered by Factory cluster, or by kind in Personal.
  const grouped = (items: readonly Entry[]) => {
    const groups = new Map<string, Group>();
    for (const entry of items) {
      const cluster =
        taskDomain(entry.node) === "factory" ? entry.node.project?.trim() || "No cluster" : null;
      const name = cluster ?? taskKindLabel(entry.node.kind);
      const key = name.toLowerCase();
      const group = groups.get(key) ?? { key, name, tone: clusterTone(cluster), entries: [] };
      group.entries.push(entry);
      groups.set(key, group);
    }
    // What can run now leads, then priority, so a P0 is always at the top of its cluster.
    const urgent = (a: Entry, b: Entry) =>
      Number(a.band === "blocked") - Number(b.band === "blocked") ||
      priorityRank(a.node) - priorityRank(b.node) ||
      order(a, b);
    for (const group of groups.values()) group.entries.sort(urgent);
    return [...groups.values()].sort(
      (a, b) =>
        urgent(a.entries[0]!, b.entries[0]!) ||
        b.entries.length - a.entries.length ||
        a.name.localeCompare(b.name),
    );
  };
  const openGroups = grouped(looseOpen);
  const parkedGroups = grouped(looseParked);

  const chainsFor = (most: number, widest: number) => {
    const plans: ChainPlan[] = [];
    for (const [id, list] of members) {
      const live = list.filter((e) => !e.done).sort(order);
      const sorted = [...live, ...list.filter((e) => e.done)];
      let plan = planChain(id, sorted, chainEdges.get(id)!, most, metrics);
      // Trunks widen a row past its cards. Fewer cards per row always fits in the end.
      for (let fewer = most - 1; fewer >= 1 && plan.width > widest; fewer--)
        plan = planChain(id, sorted, chainEdges.get(id)!, fewer, metrics);
      plans.push(plan);
    }
    const byLead = (a: ChainPlan, b: ChainPlan) =>
      order(a.lead, b.lead) || b.size - a.size || a.id.localeCompare(b.id);
    return {
      live: plans.filter((p) => p.down > 0 || !p.up).sort(byLead),
      past: plans
        .filter((p) => p.down === 0 && p.up > 0)
        .sort((a, b) => finished(a.lead).localeCompare(finished(b.lead))),
    };
  };

  const compose = (chainColumns: number) => {
    const looseColumns = columns - chainColumns;
    const chainSpan = chainColumns ? spanOf(chainColumns) + slack : 0;
    const { live, past } = chainColumns
      ? chainsFor(chainColumns, chainSpan)
      : { live: [], past: [] };
    const cards = new Map<string, PlusRect>();
    const connectors: PlusConnector[] = [];
    const lanes: PlusLane[] = [];
    const labels: PlusGroupLabel[] = [];
    const bands: PlusBand[] = [];

    const place = (entry: Entry, x: number, y: number) => {
      const { node, height, subtasks, blockers } = entry;
      cards.set(node.id, { node, x, y, width: cardWidth, height, subtasks, blockers });
    };
    const emit = (plan: ChainPlan, left: number, openTop: number, doneBottom: number) => {
      const topOf = (row: ChainRow) =>
        row.done ? doneBottom - plan.up + row.top : openTop + row.top;
      for (const row of plan.rows)
        for (const slot of row.slots)
          if (slot.entry) place(slot.entry, left + slot.x - cardWidth / 2, topOf(row));
      const last = plan.rows.at(-1)!;
      const top = topOf(plan.rows[0]!) - laneInset;
      lanes.push({
        id: plan.id,
        x: left - laneInset,
        y: top,
        width: plan.width + laneInset * 2,
        height: topOf(last) + last.height + laneInset - top,
      });
      for (const { edge, slots } of plan.routes) {
        const source = slots[0]!;
        const from = plan.rows[source.row]!;
        let x = left + source.x;
        let y = topOf(from) + source.entry!.height;
        const start = { x, y };
        let path = `M ${x} ${y}`;
        // A short card first drops to the foot of its row, so a curve never cuts a taller neighbour.
        const foot = topOf(from) + from.height;
        if (foot > y) {
          path += ` V ${foot}`;
          y = foot;
        }
        for (const slot of slots.slice(1)) {
          const row = plan.rows[slot.row]!;
          const nextX = left + slot.x;
          const nextY = topOf(row);
          const bend = (nextY - y) / 2;
          path +=
            nextX === x
              ? ` V ${nextY}`
              : ` C ${x} ${y + bend}, ${nextX} ${nextY - bend}, ${nextX} ${nextY}`;
          x = nextX;
          y = nextY;
          if (!slot.entry) {
            y += row.height;
            path += ` V ${y}`;
          }
        }
        connectors.push({
          key: edgeKey(edge),
          edge,
          path,
          start,
          end: { x, y },
          tone: source.entry!.done ? "past" : edge.kind === "blocks" ? "blocks" : "soft",
        });
      }
      for (const edge of plan.stray) {
        const a = cards.get(edge.from)!;
        const b = cards.get(edge.to)!;
        const start = { x: a.x + a.width, y: a.y + a.height / 2 };
        const end = { x: b.x + b.width, y: b.y + b.height / 2 };
        const reach = Math.max(start.x, end.x) + 16;
        connectors.push({
          key: edgeKey(edge),
          edge,
          path: `M ${start.x} ${start.y} C ${reach} ${start.y}, ${reach} ${end.y}, ${end.x} ${end.y}`,
          start,
          end: null,
          tone: "soft",
        });
      }
    };
    const emitShelf = (shelf: readonly ChainPlan[], openTop: number, doneBottom: number) => {
      let left = origin;
      for (const plan of shelf) {
        emit(plan, left, openTop, doneBottom);
        left += plan.width + gap;
      }
    };
    const tallest = (shelf: readonly ChainPlan[], part: "up" | "down") =>
      Math.max(0, ...shelf.map((plan) => plan[part]));
    /** Measures a grid of independent cards. `columnsAt` lets it widen once it clears the lanes. */
    const grid = (groups: readonly Group[], top: number, columnsAt: (y: number) => Columns) => {
      const cells = groups.flatMap((group) =>
        group.entries.map((entry, at) => ({ entry, group, first: at === 0 })),
      );
      const placed: { entry: Entry; x: number; y: number }[] = [];
      const captions: PlusGroupLabel[] = [];
      let y = top;
      for (let at = 0; at < cells.length;) {
        const { count, left, step } = columnsAt(y);
        const row = cells.slice(at, at + count);
        // A row that only continues a cluster needs no caption, so it sits closer to the last.
        const strip = row.some((cell) => cell.first) ? labelHeight : 0;
        for (const [i, cell] of row.entries()) {
          const x = left + i * step;
          placed.push({ entry: cell.entry, x, y: y + strip });
          if (!strip || row[i - 1]?.group === cell.group) continue;
          const run = row.slice(i).findIndex((next) => next.group !== cell.group);
          captions.push({
            key: cell.entry.node.id,
            name: cell.group.name,
            tone: cell.group.tone,
            count: cell.first ? cell.group.entries.length : null,
            x,
            y,
            width: (run < 0 ? row.length - i : run) * step - gap,
          });
        }
        at += row.length;
        y += strip + Math.max(...row.map((cell) => cell.entry.height)) + 20;
      }
      return {
        bottom: cells.length ? y - 20 : top,
        commit: () => {
          for (const { entry, x, y } of placed) place(entry, x, y);
          labels.push(...captions);
        },
      };
    };

    const beside = chainColumns > 0 && looseColumns > 0;
    // A full row spreads to both edges of the board. A row beside the lanes keeps the plain pitch.
    const whole: Columns = {
      count: columns,
      left: origin,
      step: pitch + slack / Math.max(1, columns - 1),
    };
    const aside: Columns = {
      count: Math.max(1, looseColumns),
      left: origin + chainColumns * pitch + slack,
      step: pitch,
    };
    const all = [...entries.values()];
    let y = 10;

    // Completed and proved: history rises above the Now line, the newest proof nearest to it.
    const lead = takeShelf([...live], gap, chainSpan);
    const pastShelves: ChainPlan[][] = [];
    for (const queue = [...past]; queue.length;) pastShelves.push(takeShelf(queue, gap, chainSpan));
    const stack = [...pastShelves.map((shelf) => tallest(shelf, "up")), tallest(lead, "up")].filter(
      (height) => height > 0,
    );
    const chainUp =
      stack.reduce((sum, height) => sum + height + rowGap, 0) - (stack.length ? rowGap : 0);
    const doneColumns = beside && chainUp > 0 ? aside : whole;
    const doneRows = chunk(looseDone, doneColumns.count);
    const doneHeight = doneRows.length * (116 + gap) - (doneRows.length ? gap : 0);
    // Without room beside the lanes, loose history sits above the history of the chains.
    const stacked = doneColumns === whole && chainUp > 0 && doneHeight > 0;
    const upHeight = stacked ? doneHeight + rowGap + chainUp : Math.max(chainUp, doneHeight);
    const doneCount = all.filter((entry) => entry.done).length;
    if (doneCount) {
      bands.push({ band: "completed", y, count: doneCount });
      y += bandHeight;
    }
    const doneBottom = y + upHeight;
    let rowTop = stacked ? y : doneBottom - doneHeight;
    for (const row of doneRows) {
      for (const [i, entry] of row.entries())
        place(entry, doneColumns.left + i * doneColumns.step, rowTop);
      rowTop += 116 + gap;
    }
    let pastBottom = doneBottom - (tallest(lead, "up") ? tallest(lead, "up") + rowGap : 0);
    for (const shelf of pastShelves.toReversed()) {
      emitShelf(shelf, pastBottom, pastBottom);
      pastBottom -= tallest(shelf, "up") + rowGap;
    }
    if (upHeight) y = doneBottom + 20;

    // Ready and active: chains run down from here, with independent work beside them.
    const now = y;
    if (all.some((entry) => !entry.done && entry.band !== "parked") || live.length) {
      bands.push({
        band: "frontier",
        y,
        count: all.filter((entry) => entry.band === "frontier").length,
      });
      y += bandHeight;
    }
    const openTop = y;
    // Lanes start one caption lower beside the grid, so both first rows share a top edge.
    const laneTop = beside && looseOpen.length ? openTop + labelHeight : openTop;
    /** Packs the live chains into shelves. Past `clearAt` a shelf has the whole board. */
    const packLanes = (clearAt: number) => {
      const shelves: { plans: ChainPlan[]; openTop: number; doneBottom: number }[] = [];
      const queue = [...live];
      let top = laneTop;
      let end = openTop;
      while (queue.length) {
        const first = !shelves.length;
        const room = !first && top >= clearAt ? spanOf(columns) + slack : chainSpan;
        const plans = takeShelf(queue, gap, room);
        // The first shelf keeps its history above the Now line. Later shelves carry their own.
        const up = first ? 0 : tallest(plans, "up");
        const shelfTop = top + (up ? up + rowGap : 0);
        shelves.push({ plans, openTop: shelfTop, doneBottom: first ? doneBottom : top + up });
        end = shelfTop + tallest(plans, "down");
        top = end + 56;
      }
      return { shelves, end };
    };
    // Measure the two regions apart first. Whichever ends early gives its width to the other.
    let packed = packLanes(Infinity);
    let open = beside
      ? grid(openGroups, openTop, () => aside)
      : grid(openGroups, live.length ? packed.end + 28 : openTop, () => whole);
    if (beside && packed.end <= open.bottom) {
      const { end } = packed;
      open = grid(openGroups, openTop, (rowTop) =>
        live.length && rowTop < end + 16 ? aside : whole,
      );
    } else if (beside) packed = packLanes(open.bottom + 16);
    for (const shelf of packed.shelves) emitShelf(shelf.plans, shelf.openTop, shelf.doneBottom);
    open.commit();
    y = Math.max(packed.end, open.bottom);

    if (looseParked.length) {
      y += 30;
      bands.push({ band: "parked", y, count: looseParked.length });
      const parked = grid(parkedGroups, y + bandHeight - 12, () => whole);
      parked.commit();
      y = parked.bottom;
    }
    const layout: PlusLayout = {
      cards,
      connectors,
      bands,
      lanes,
      labels,
      width,
      height: y + 24,
      scale,
      now,
      blocked: all.filter((entry) => entry.band === "blocked").length,
    };
    return { layout, shelves: packed.shelves.length };
  };

  if (!members.size) return compose(0).layout;
  if (!(looseOpen.length || looseDone.length) || columns < 3) return compose(columns).layout;
  // A chain reads best at its natural width, up to three cards across. Past that, give the
  // lanes the columns that keep the most chains side by side, then the shortest board.
  let widest = 1;
  for (const [id, list] of members) {
    const plan = planChain(id, list, chainEdges.get(id)!, list.length, metrics);
    for (const row of plan.rows)
      widest = Math.max(widest, row.slots.filter((slot) => slot.entry).length);
  }
  let best = compose(Math.min(widest, 3, columns - 1));
  for (let lanes = Math.min(widest, 3, columns - 1) + 1; lanes < columns; lanes++) {
    const candidate = compose(lanes);
    if (
      candidate.shelves < best.shelves ||
      (candidate.shelves === best.shelves && candidate.layout.height < best.layout.height - 1)
    )
      best = candidate;
  }
  return best.layout;
}
