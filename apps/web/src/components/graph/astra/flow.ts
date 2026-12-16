import {
  rosterHasOpenSlot,
  taskRosterKey,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import {
  domainCounts,
  factoryClusters,
  graphLayers,
  landmark,
  linkedFactoryProgress,
  nestedSubtasks,
  openBlockers,
  taskBand,
  taskPhase,
  taskPreview,
  teammate,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskBand,
  type TaskPhase,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type FactoryGraphResponse } from "@t3tools/contracts";

export interface Entry {
  task: Task;
  phase: TaskPhase;
  blockers: string[];
  owner: string | null;
  level: number;
}

export interface Card extends Entry {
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

export interface Section {
  band: TaskBand;
  count: number;
  rows: { priority?: string; cards: Card[]; branches?: Branch[] }[];
}

function lineupCandidate(task: Task, primaryOwner: string | undefined) {
  return (
    taskDomain(task) === "factory" &&
    task.owner === primaryOwner &&
    task.kind !== "incident" &&
    task.kind !== "errand" &&
    task.triageState !== "intake" &&
    taskBand(task) !== "completed"
  );
}

export function lineupState(task: Task, roster: FocusRoster) {
  const key = taskRosterKey(task.id);
  if (roster.keys.has(key)) return "in";
  if (!roster.offKeys.has(key) && taskBand(task) !== "parked") return null;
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

export function buildFlow(data: FactoryGraphResponse, index: GraphIndex, filter: GraphFilter) {
  const nesting = nestedSubtasks(index, filter);
  const layers = graphLayers(data, index, filter, nesting);
  const entry = (task: Task, level = 0): Entry => {
    const blockers = openBlockers(task, index, nesting);
    return {
      task,
      level,
      blockers,
      phase: taskPhase(task, blockers.length > 0),
      owner: teammate(task, index),
    };
  };
  const cards = new Map<string, Card>();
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
        const preview =
          band === "completed" ? null : task.description?.trim() ? taskPreview(task) : task.title;
        const card: Card = {
          ...entry(task),
          children,
          preview:
            preview && preview !== task.project && preview !== landmark(task) ? preview : null,
          eligible: lineupCandidate(task, data.primaryOwner),
          factory: linkedFactoryProgress(task, index),
          upstream: [],
          downstream: [],
        };
        return card;
      });
      if (band !== "completed") {
        line.sort(
          (a, b) =>
            a.task.effectivePriority
              .toLowerCase()
              .localeCompare(b.task.effectivePriority.toLowerCase()) ||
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
  const candidates = data.nodes
    .filter((task) => lineupCandidate(task, data.primaryOwner))
    .sort((a, b) => a.effectivePriority.localeCompare(b.effectivePriority));
  return {
    sections,
    cards,
    nesting,
    candidates,
    counts: domainCounts(index, filter),
    clusters: filter.domainScope === "factory" ? factoryClusters(index, filter) : [],
    intake: data.nodes.filter((task) => task.triageState === "intake"),
  };
}

export type Flow = ReturnType<typeof buildFlow>;
