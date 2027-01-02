/**
 * The Task Graph as a timeline: Now by priority tier, then what waits on other tasks, with deadline
 * urgency on every card. The same model the desktop graph draws, so both clients sort alike.
 */
import { factorySlice, type FactorySlice } from "@t3tools/client-runtime/state/factory-overview";
import {
  rosterHasOpenSlot,
  taskRosterKey,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import {
  domainCounts,
  factoryClusters,
  graphLayers,
  isDependencyWaitingTask,
  landmark,
  linkedFactoryProgress,
  listIndex,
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
import {
  taskDomain,
  type FactoryGraphResponse,
  type FactoryTaskSearchMatch,
} from "@t3tools/contracts/factory";
import {
  splitFactoryTaskSearchResults,
  type FactorySearchHint,
} from "@t3tools/shared/factorySearch";
import { foldSearchQuery, type SearchRange } from "@t3tools/shared/paletteSearch";
import { taskOwner, type TaskOwner } from "./taskOwnership";

export type Deadline = "overdue" | "due_soon" | "upcoming";
export type FlowFilter = GraphFilter & {
  deadline?: Exclude<Deadline, "upcoming"> | null;
  /** One slice of the live Factory, the same tasks its number on the overview counts. */
  slice?: FactorySlice | null;
};

/** The slice in force. Personal work is always a person's, so it has none. */
export function sliceOf(filter: FlowFilter): FactorySlice | null {
  return filter.domainScope === "factory" ? (filter.slice ?? null) : null;
}

const listIndexes = new WeakMap<GraphIndex, GraphIndex>();

/** `listIndex`, built once per graph, so a render over the same graph keeps the same tasks. */
export function getCachedListIndex(source: GraphIndex): GraphIndex {
  const cached = listIndexes.get(source);
  if (cached) return cached;
  const built = listIndex(source);
  listIndexes.set(source, built);
  return built;
}

/** What a task still waits for: its own list, plus every `blocks` link that leads into it. */
export function taskBlockers(task: Task, index: GraphIndex, nesting?: TaskNesting): string[] {
  const linked = (index.incoming.get(task.id) ?? []).flatMap((edge) =>
    edge.kind === "blocks" ? [edge.from] : [],
  );
  return [
    ...new Set(
      openBlockers(
        linked.length ? { ...task, blockedBy: [...task.blockedBy, ...linked] } : task,
        index,
        nesting,
      ),
    ),
  ];
}

/** Shared subtask nesting policy for the mobile timeline and task inspector. */
export function flowNesting(index: GraphIndex, filter: FlowFilter): TaskNesting {
  const searching = !!filter.query?.trim();
  const hunting = !!filter.deadline || !!sliceOf(filter);
  return hunting || searching
    ? { host: new Map(), subtasks: new Map(), graph: index }
    : nestedSubtasks(index, filter);
}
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
  /** The teammate who holds the task, or null for the viewer's own. */
  owner: string | null;
  /** Who moves the task next: the viewer, the Factory, or whoever answers its escalation. */
  ownership: TaskOwner;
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

/** Chat and ledger hits the server found, by task id. */
export type SearchMatches = Readonly<Record<string, FactoryTaskSearchMatch>>;

/** One ranked search result: its card, and what the query matched on it. */
export interface SearchHit {
  readonly card: Card;
  readonly band: TaskBand;
  /** The parts of the card's title the query matched. */
  readonly ranges: ReadonlyArray<SearchRange>;
  /** Where the query matched when the title does not show it. */
  readonly hint: FactorySearchHint | undefined;
  readonly serverMatch: FactoryTaskSearchMatch | undefined;
}

/**
 * Server hits answer the query they were asked. They still apply while the typed query only
 * extends or shortens that one, and never to an unrelated query typed since.
 */
export function searchMatchesFor(
  matches: SearchMatches | undefined,
  settledQuery: string | undefined,
  query: string | undefined,
) {
  const settled = foldSearchQuery(settledQuery ?? "");
  const typed = foldSearchQuery(query ?? "");
  return settled && typed && (settled.startsWith(typed) || typed.startsWith(settled))
    ? matches
    : undefined;
}

export interface Section {
  band: TaskBand;
  count: number;
  rows: { priority?: string; cards: Card[]; branches?: Branch[] }[];
}

/**
 * Every open Factory task of the user's own can hold a lineup slot. Incidents and errands run
 * beside it. Once the Factory launches autonomous work itself (`humanSeats`), a slot is a person's
 * attention, so an autonomous task takes one only when it stops for them.
 */
export function lineupCandidate(task: Task, primaryOwner: string | undefined, humanSeats: boolean) {
  return (
    taskDomain(task) === "factory" &&
    task.owner === primaryOwner &&
    task.kind !== "incident" &&
    task.kind !== "errand" &&
    task.triageState !== "intake" &&
    taskBand(task) !== "completed" &&
    !(humanSeats && taskOwner(task) === "auto")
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
    const ids = [...card.blockers].sort();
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

/**
 * A query swaps the timeline bands for ranked results: `sections` is then empty and
 * `searchResults` lists every match, best first.
 */
export function buildFlow(
  data: FactoryGraphResponse,
  source: GraphIndex,
  filter: FlowFilter,
  epoch: number,
  searchMatches?: SearchMatches,
  nowMs: number = Date.now(),
) {
  const index = getCachedListIndex(source);
  const humanSeats = !!data.factoryHealth;
  const searching = !!filter.query?.trim();
  // A task found by its chat or ledger alone has no matching field, so the server vouches for it.
  const serverMatchIds =
    searching && searchMatches ? new Set(Object.keys(searchMatches)) : undefined;
  const shown = (task: Task) => visibleTask(task, index, filter, serverMatchIds);
  const deadlineCounts = { overdue: 0, due_soon: 0 };
  const sliceCounts = { needs_you: 0, owned: 0, running: 0, shipping: 0, queued: 0 };
  let sliceTotal = 0;
  const deadlines = new Map<string, Deadline>();
  const slice = sliceOf(filter);
  // Each chip counts what a tap on it would show, so the two filters count inside each other.
  for (const task of index.tasks.values()) {
    if (taskBand(task) === "completed") continue;
    const kind = deadlineKind(task, epoch);
    if (kind) deadlines.set(task.id, kind);
    if (!shown(task)) continue;
    const own = factorySlice(task, index);
    if (kind && kind !== "upcoming" && (!slice || own === slice)) deadlineCounts[kind]++;
    if (filter.deadline && kind !== filter.deadline) continue;
    sliceTotal++;
    if (own) sliceCounts[own]++;
  }
  // A matching subtask needs its own card even when its parent does not match.
  const hunting = !!filter.deadline || !!slice;
  const nesting = flowNesting(index, filter);
  const matches = (task: Task) =>
    (!filter.deadline || deadlines.get(task.id) === filter.deadline) &&
    (!slice || factorySlice(task, index) === slice);
  const layers = (searching ? [] : graphLayers(data, index, filter, nesting)).map((layer) => {
    if (!hunting) return layer;
    const rows = layer.rows.map((row) => row.filter(matches)).filter((row) => row.length > 0);
    return { band: layer.band, rows, count: rows.reduce((count, row) => count + row.length, 0) };
  });
  const entry = (task: Task, level = 0): Entry => {
    const blockers = taskBlockers(task, index, nesting);
    const owner = teammate(task, index);
    return {
      task,
      deadline: deadlines.get(task.id),
      level,
      blockers,
      phase: taskPhase(task, blockers.length > 0),
      owner,
      ownership: taskOwner(task, !!owner),
    };
  };
  const cards = new Map<string, Card>();
  const cardOf = (task: Task, done: boolean, children: Entry[] = []): Card => {
    const preview = done ? null : task.description?.trim() ? taskPreview(task) : task.title;
    return {
      ...entry(task),
      deadlineRank: children.reduce(
        (rank, child) => Math.min(rank, deadlineRank(child.deadline)),
        deadlineRank(deadlines.get(task.id)),
      ),
      children,
      preview: preview && preview !== task.project && preview !== landmark(task) ? preview : null,
      eligible: lineupCandidate(source.tasks.get(task.id) ?? task, data.primaryOwner, humanSeats),
      factory: linkedFactoryProgress(task, index),
      upstream: [],
      downstream: [],
    };
  };
  const sections: Section[] = layers.map(({ band, count, rows }) => ({
    band,
    count,
    rows: (band === "frontier" ? [rows.flat()] : rows).flatMap((row) => {
      const line = row.map((task) => {
        const levels = new Map<string, number>();
        const children = (nesting.subtasks.get(task.id) ?? []).map((child) => {
          const level = (levels.get(child.parentId ?? "") ?? 0) + 1;
          levels.set(child.id, level);
          return entry(child, level);
        });
        return cardOf(task, band === "completed", children);
      });
      if (band !== "completed") {
        line.sort(
          (a, b) =>
            a.task.effectivePriority
              .toLowerCase()
              .localeCompare(b.task.effectivePriority.toLowerCase()) ||
            a.deadlineRank - b.deadlineRank ||
            b.task.unlocksCount - a.task.unlocksCount ||
            urgency(a) - urgency(b),
        );
      }
      for (const card of line) cards.set(card.task.id, card);
      if (band === "frontier") return priorityRows(line, filter.domainScope === "factory");
      return band === "blocked"
        ? [{ cards: line, branches: branches(line, index, nesting) }]
        : [{ cards: line }];
    }),
  }));
  for (const card of cards.values()) {
    for (const id of card.upstream) cards.get(id)?.downstream.push(card.task.id);
  }
  let searchResults: { direct: SearchHit[]; content: SearchHit[] } | undefined;
  if (searching) {
    const found = [...index.tasks.values()].filter((task) => shown(task) && matches(task));
    const split = splitFactoryTaskSearchResults(found, filter.query!, searchMatches, nowMs);
    const hit = (match: Omit<SearchHit, "card" | "band"> & { item: Task }): SearchHit => {
      const card = cardOf(match.item, taskBand(match.item) === "completed");
      cards.set(match.item.id, card);
      return {
        card,
        band: taskBand(match.item, isDependencyWaitingTask(match.item, card.blockers.length)),
        ranges: match.ranges,
        serverMatch: match.serverMatch,
        // Only the cards on screen need their excerpt worked out.
        get hint() {
          return match.hint;
        },
      };
    };
    // The server answers with a field's text when this client holds only a summary of the task.
    const inField = (match: { serverMatch: FactoryTaskSearchMatch }) =>
      match.serverMatch.source === "field";
    searchResults = {
      direct: [...split.directMatches, ...split.contentMatches.filter(inField)].map(hit),
      content: split.contentMatches.filter((match) => !inField(match)).map(hit),
    };
  }
  const counts = domainCounts(index, filter, serverMatchIds);
  const clusters =
    filter.domainScope === "factory" ? factoryClusters(index, filter, serverMatchIds) : [];
  return {
    sections: sections.filter((section) => section.count > 0),
    deadlines,
    deadlineCounts,
    sliceCounts,
    sliceTotal,
    cards,
    nesting,
    counts,
    clusters,
    searchResults,
    intake: data.nodes.filter((task) => task.triageState === "intake"),
  };
}

export type Flow = ReturnType<typeof buildFlow>;
