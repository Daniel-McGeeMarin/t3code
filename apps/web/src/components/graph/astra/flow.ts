import {
  domainCounts,
  factoryClusters,
  graphLayers,
  linkedFactoryProgress,
  nestedSubtasks,
  openBlockers,
  taskBand,
  taskPhase,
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
  owner: string | null;
  level: number;
}

export interface Card extends Entry {
  children: Entry[];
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
  rows: Branch[][];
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
function branches(cards: Card[], index: GraphIndex, nesting: TaskNesting, blocked: boolean) {
  const groups = new Map<string, Branch>();
  const row: Branch[] = [];
  for (const card of cards) {
    const ids = blocked ? openBlockers(card.task, index, nesting).toSorted() : [];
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

export function buildFlow(data: FactoryGraphResponse, index: GraphIndex, filter: GraphFilter) {
  const nesting = nestedSubtasks(index, filter);
  const layers = graphLayers(data, index, filter, nesting);
  const entry = (task: Task, level = 0): Entry => ({
    task,
    level,
    phase: taskPhase(task, openBlockers(task, index, nesting).length > 0),
    owner: teammate(task, index),
  });
  const cards = new Map<string, Card>();
  const sections: Section[] = layers.map(({ band, count, rows }) => ({
    band,
    count,
    rows: rows.map((row) => {
      const line = row.map((task) => {
        const levels = new Map<string, number>();
        const children = (nesting.subtasks.get(task.id) ?? []).map((child) => {
          const level = (levels.get(child.parentId ?? "") ?? 0) + 1;
          levels.set(child.id, level);
          return entry(child, level);
        });
        const card: Card = {
          ...entry(task),
          children,
          factory: linkedFactoryProgress(task, index),
          upstream: [],
          downstream: [],
        };
        return card;
      });
      if (band !== "completed") {
        line.sort(
          (a, b) =>
            a.task.effectivePriority.localeCompare(b.task.effectivePriority) ||
            urgency(a) - urgency(b),
        );
      }
      for (const card of line) cards.set(card.task.id, card);
      return branches(line, index, nesting, band === "blocked");
    }),
  }));
  for (const card of cards.values()) {
    for (const id of card.upstream) cards.get(id)?.downstream.push(card.task.id);
  }
  const candidates = data.nodes
    .filter(
      (task) =>
        taskDomain(task) === "factory" &&
        task.owner === data.primaryOwner &&
        task.kind !== "incident" &&
        task.kind !== "errand" &&
        task.triageState !== "intake" &&
        taskBand(task) !== "completed",
    )
    .sort((a, b) => a.effectivePriority.localeCompare(b.effectivePriority));
  return {
    sections,
    nesting,
    candidates,
    counts: domainCounts(index, filter),
    clusters: filter.domainScope === "factory" ? factoryClusters(index, filter) : [],
    intake: data.nodes.filter((task) => task.triageState === "intake"),
  };
}

export type Flow = ReturnType<typeof buildFlow>;
