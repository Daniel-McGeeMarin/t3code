import {
  rosterHasOpenSlot,
  taskRosterKey,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import {
  domainCounts,
  factoryClusters,
  graphLayers,
  initialGraphFilter,
  landmark,
  linkedFactoryProgress,
  nestedSubtasks,
  openBlockers,
  taskBand,
  taskPhase,
  taskPreview,
  teammate,
  visibleTask,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskBand,
  type TaskPhase,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type FactoryGraphResponse } from "@t3tools/contracts";
import {
  autoState,
  factoryStats,
  matchesBoard,
  ownership,
  type BoardFilter,
  type Lane,
  type Ownership,
} from "./factory";

type Deadline = "overdue" | "due_soon" | "upcoming";
/** `owner` and `lane` apply to the Factory world only. */
export type AstraFilter = GraphFilter &
  BoardFilter & { deadline?: Exclude<Deadline, "upcoming"> | null };

/** The board filter in force. Personal work has neither an owner axis nor lanes. */
function boardFilter(filter: AstraFilter): BoardFilter {
  return filter.domainScope === "factory"
    ? { owner: filter.owner ?? null, lane: filter.lane ?? null }
    : {};
}

/** Whether anything narrows the graph within its world. Escape and Clear both undo exactly this. */
export const isNarrowed = (filter: AstraFilter) =>
  !!(
    filter.query ||
    filter.cluster ||
    filter.deadline ||
    filter.owner ||
    filter.lane ||
    filter.coreOnly ||
    filter.allOwners ||
    !filter.includeParked
  );

/** The same world with nothing narrowing it. */
export const unnarrowed = (filter: AstraFilter): AstraFilter => ({
  ...initialGraphFilter,
  domainScope: filter.domainScope,
});

const day = 86_400_000;

export function deadlineKind(task: Task, now: number): Deadline | undefined {
  if (!task.deadlineAt || taskBand(task) === "completed") return;
  const delta = Date.parse(task.deadlineAt) - now;
  if (!Number.isFinite(delta)) return;
  return delta <= 0 ? "overdue" : delta <= day ? "due_soon" : "upcoming";
}

// A minute tick changes countdown text. Only crossing a 24h or due boundary changes layout.
export function deadlineEpoch(index: GraphIndex, now: number) {
  let epoch = Number.MIN_SAFE_INTEGER;
  for (const task of index.tasks.values()) {
    if (!task.deadlineAt || taskBand(task) === "completed") continue;
    const at = Date.parse(task.deadlineAt);
    if (at <= now) epoch = Math.max(epoch, at);
    else if (at - day <= now) epoch = Math.max(epoch, at - day);
  }
  return epoch;
}

export interface Entry {
  task: Task;
  deadline: Deadline | undefined;
  phase: TaskPhase;
  blockers: string[];
  owner: string | null;
  ownership: Ownership;
  level: number;
}

export interface Card extends Entry {
  deadlineRank: number;
  children: Entry[];
  preview: string | null;
  eligible: boolean;
  factory: ReturnType<typeof linkedFactoryProgress>;
  upstream: string[];
  downstream: string[];
}

export interface Branch {
  sources: Task[];
  unknown: number;
  cards: Card[];
}

/** The two halves of Now in the Factory world: work waiting on a person, and work the Factory runs. */
export type BoardGroup = "needs_you" | "factory";

export interface Row {
  priority?: string;
  group?: BoardGroup;
  /** The escalations tier, which leads Needs you whatever its tasks' priorities. */
  escalated?: boolean;
  cards: Card[];
  branches?: Branch[];
}

export interface BoardSummary {
  needsYou: number;
  escalated: number;
  factory: number;
  running: number;
  queued: number;
  shipped: number;
}

export interface Section {
  band: TaskBand;
  count: number;
  rows: Row[];
  /** Present when Now is split into Needs you and Factory running. */
  board?: BoardSummary;
}

// Once the Factory launches autonomous work itself, a lineup seat is a person's attention.
function lineupCandidate(task: Task, primaryOwner: string | undefined, humanSeats: boolean) {
  return (
    taskDomain(task) === "factory" &&
    task.owner === primaryOwner &&
    task.kind !== "incident" &&
    task.kind !== "errand" &&
    task.triageState !== "intake" &&
    taskBand(task) !== "completed" &&
    !(humanSeats && ownership(task) === "auto")
  );
}

export function lineupState(task: Task, roster: FocusRoster) {
  const key = taskRosterKey(task.id);
  if (roster.keys.has(key)) return "in";
  return rosterHasOpenSlot(roster) ? "add" : "full";
}

function urgency(entry: Entry) {
  if (
    entry.phase === "failed" ||
    entry.phase === "review" ||
    entry.task.threadStage === "plan" ||
    entry.task.threadStatus === "needs_human"
  )
    return 0;
  if (entry.phase === "working" || entry.phase === "starting" || entry.phase === "proving")
    return 1;
  return 2;
}

// Share a fork only when every child has exactly the same prerequisites.
// A join repeats the prerequisite names locally, so a long edge never crosses another tree.
function branches(cards: Card[], index: GraphIndex, nesting: TaskNesting) {
  const groups = new Map<string, Branch>();
  const row: Branch[] = [];
  for (const card of cards) {
    const ids = card.blockers.toSorted();
    const key = JSON.stringify(ids);
    let branch = groups.get(key);
    if (!branch || branch.cards.length === 4) {
      const sources: Task[] = [];
      for (const id of ids) {
        const source = index.tasks.get(id);
        if (source && taskDomain(source) === taskDomain(card.task)) sources.push(source);
      }
      const unknown = ids.filter((id) => !index.tasks.has(id)).length;
      branch = { sources, unknown, cards: [] };
      if (sources.length || unknown) groups.set(key, branch);
      row.push(branch);
    }
    card.upstream = [...new Set(branch.sources.map(({ id }) => nesting.host.get(id) ?? id))];
    branch.cards.push(card);
  }
  return row;
}

// The first task in each cluster sets its place in the priority tier. Keep the
// original impact order within each cluster, including ties from graphLayers.
function priorityRows(cards: Card[], groupProjects: boolean) {
  const tiers = new Map<string, Map<string, Card[]>>();
  for (const card of cards) {
    const priority = card.task.effectivePriority.toLowerCase();
    const project = groupProjects ? (card.task.project?.trim().toLowerCase() ?? "") : "";
    const groups = tiers.get(priority) ?? new Map<string, Card[]>();
    const group = groups.get(project) ?? [];
    group.push(card);
    groups.set(project, group);
    tiers.set(priority, groups);
  }
  return Array.from(tiers, ([priority, groups]) => ({
    priority,
    cards: [...groups.values()].flat(),
  }));
}

const deadlineRank = (kind: Deadline | undefined) =>
  kind === "overdue" ? 0 : kind === "due_soon" ? 1 : 2;

// Escalations lead, then work that is a person's by design. The Factory's own work follows.
function boardRows(cards: Card[]): { rows: Row[]; board: BoardSummary } {
  const escalated: Card[] = [];
  const human: Card[] = [];
  const auto: Card[] = [];
  const board = { needsYou: 0, escalated: 0, factory: 0, running: 0, queued: 0, shipped: 0 };
  for (const card of cards) {
    if (card.ownership === "auto") {
      auto.push(card);
      board[autoState(card.phase)]++;
    } else (card.ownership === "escalated" ? escalated : human).push(card);
  }
  board.escalated = escalated.length;
  board.needsYou = escalated.length + human.length;
  board.factory = auto.length;
  const group = (group: BoardGroup, rows: Row[]) => rows.map((row) => ({ ...row, group }));
  return {
    board,
    rows: [
      ...(escalated.length
        ? [{ group: "needs_you" as const, escalated: true, cards: escalated }]
        : []),
      ...group("needs_you", priorityRows(human, true)),
      ...group("factory", priorityRows(auto, true)),
    ],
  };
}

export function buildFlow(
  data: FactoryGraphResponse,
  index: GraphIndex,
  filter: AstraFilter,
  epoch: number,
) {
  const factory = filter.domainScope === "factory";
  const board = boardFilter(filter);
  const deadlineCounts = { overdue: 0, due_soon: 0 };
  const deadlines = new Map<string, Deadline>();
  // Open Factory tasks under every filter except the facet being counted.
  const owners: Record<Ownership, number> = { human: 0, auto: 0, escalated: 0 };
  const lanes = new Map<Lane, number>();
  for (const task of index.tasks.values()) {
    const kind = deadlineKind(task, epoch);
    if (kind) deadlines.set(task.id, kind);
    const urgent = kind === "overdue" || kind === "due_soon" ? kind : null;
    const open = factory && taskBand(task) !== "completed";
    if ((!urgent && !open) || !visibleTask(task, index, filter)) continue;
    if (urgent && matchesBoard(task, board)) deadlineCounts[urgent]++;
    if (!open || (filter.deadline && urgent !== filter.deadline)) continue;
    const owner = ownership(task);
    if (!board.lane || task.lane === board.lane) owners[owner]++;
    if (task.lane && (!board.owner || owner === board.owner))
      lanes.set(task.lane, (lanes.get(task.lane) ?? 0) + 1);
  }
  const narrowed = !!(filter.deadline || board.owner || board.lane);
  // A matching subtask needs its own card even when its parent does not match.
  const nesting: TaskNesting = narrowed
    ? { host: new Map(), subtasks: new Map(), graph: index }
    : nestedSubtasks(index, filter);
  const layers = graphLayers(data, index, filter, nesting).map((layer) => {
    if (!narrowed) return layer;
    const rows = layer.rows
      .map((row) =>
        row.filter(
          (task) =>
            (!filter.deadline || deadlines.get(task.id) === filter.deadline) &&
            matchesBoard(task, board),
        ),
      )
      .filter((row) => row.length > 0);
    return { band: layer.band, rows, count: rows.reduce((count, row) => count + row.length, 0) };
  });
  const entry = (task: Task, level = 0): Entry => {
    const blockers = openBlockers(task, index, nesting);
    return {
      task,
      deadline: deadlines.get(task.id),
      level,
      blockers,
      phase: taskPhase(task, blockers.length > 0),
      owner: teammate(task, index),
      ownership: ownership(task),
    };
  };
  // Check-In sends no Factory health, and there a lineup seat is still how any task launches.
  const humanSeats = !!data.factoryHealth;
  const cards = new Map<string, Card>();
  const line = (band: TaskBand, row: readonly Task[]) => {
    const built = row.map((task) => {
      const levels = new Map<string, number>();
      const children = (nesting.subtasks.get(task.id) ?? []).map((child) => {
        const level = (levels.get(child.parentId ?? "") ?? 0) + 1;
        levels.set(child.id, level);
        return entry(child, level);
      });
      const preview =
        band === "completed" ? null : task.description?.trim() ? taskPreview(task) : task.title;
      const card: Card = {
        ...entry(task),
        deadlineRank: children.reduce(
          (rank, child) => Math.min(rank, deadlineRank(child.deadline)),
          deadlineRank(deadlines.get(task.id)),
        ),
        children,
        preview: preview && preview !== task.project && preview !== landmark(task) ? preview : null,
        eligible: lineupCandidate(task, data.primaryOwner, humanSeats),
        factory: linkedFactoryProgress(task, index),
        upstream: [],
        downstream: [],
      };
      return card;
    });
    if (band !== "completed") {
      built.sort(
        (a, b) =>
          a.task.effectivePriority
            .toLowerCase()
            .localeCompare(b.task.effectivePriority.toLowerCase()) ||
          a.deadlineRank - b.deadlineRank ||
          b.task.unlocksCount - a.task.unlocksCount ||
          urgency(a) - urgency(b),
      );
    }
    for (const card of built) cards.set(card.task.id, card);
    return built;
  };
  const sections: Section[] = layers.map(({ band, count, rows }) => {
    if (band === "frontier") {
      const now = line(band, rows.flat());
      return factory
        ? { band, count, ...boardRows(now) }
        : { band, count, rows: priorityRows(now, false) };
    }
    return {
      band,
      count,
      rows: rows.map((row) => {
        const built = line(band, row);
        return band === "blocked"
          ? { cards: built, branches: branches(built, index, nesting) }
          : { cards: built };
      }),
    };
  });
  for (const card of cards.values()) {
    for (const id of card.upstream) cards.get(id)?.downstream.push(card.task.id);
  }
  const candidates = data.nodes
    .filter((task) => lineupCandidate(task, data.primaryOwner, humanSeats))
    .sort((a, b) => a.effectivePriority.localeCompare(b.effectivePriority));
  return {
    sections: sections.filter((section) => section.count > 0),
    deadlines,
    deadlineCounts,
    cards,
    nesting,
    candidates,
    counts: domainCounts(index, filter),
    owners,
    lanes,
    factory: factoryStats(data, index),
    clusters: filter.domainScope === "factory" ? factoryClusters(index, filter) : [],
    intake: data.nodes.filter((task) => task.triageState === "intake"),
  };
}

export type Flow = ReturnType<typeof buildFlow>;
