import {
  openBlockers,
  taskBand,
  taskPhase,
  teammate,
  type GraphIndex,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";

export const groups = ["needs", "working", "ready", "blocked", "parked", "completed"] as const;
export type Group = (typeof groups)[number];

export function taskState(task: Task, index: GraphIndex, nesting: TaskNesting): Group {
  const blockers = openBlockers(task, index, nesting);
  const phase = taskPhase(task, blockers.length > 0);
  if (phase === "completed" || phase === "parked") return phase;
  if (
    !teammate(task, index) &&
    (phase === "review" ||
      phase === "failed" ||
      task.threadStage === "plan" ||
      task.threadStatus?.toLowerCase() === "needs_human")
  )
    return "needs";
  if (phase === "working" || phase === "starting" || phase === "proving") return "working";
  if (phase === "blocked" || blockers.length) return "blocked";
  return "ready";
}

export function byImpact(ranking: readonly string[]) {
  const rank = new Map(ranking.map((id, i) => [id, i]));
  return (a: Task, b: Task) =>
    (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity) ||
    b.unlocksCount - a.unlocksCount ||
    Number(b.kind === "lever" || b.kind === "goal") -
      Number(a.kind === "lever" || a.kind === "goal") ||
    a.effectivePriority.localeCompare(b.effectivePriority) ||
    a.title.localeCompare(b.title);
}

// Partition the open edges into runs between junctions. A diamond takes four edges,
// never a cartesian product of every possible route through its branches.
export function dependencyPaths(
  index: GraphIndex,
  tasks: readonly Task[],
  ranking: readonly string[],
) {
  const active = new Set(tasks.filter((t) => taskBand(t) !== "completed").map((t) => t.id));
  const incoming = new Map<string, number>();
  const outgoing = new Map<string, Task[]>();
  for (const edge of index.edges) {
    if (edge.kind !== "blocks" || !active.has(edge.from) || !active.has(edge.to)) continue;
    incoming.set(edge.to, (incoming.get(edge.to) ?? 0) + 1);
    const list = outgoing.get(edge.from) ?? [];
    list.push(index.tasks.get(edge.to)!);
    outgoing.set(edge.from, list);
  }
  const paths: Task[][] = [];
  const continued = (id: string) => incoming.get(id) === 1 && outgoing.get(id)?.length === 1;
  const used = new Set<string>();
  const trace = (start: Task) => {
    if (used.has(start.id)) return;
    used.add(start.id);
    for (const next of outgoing.get(start.id) ?? []) {
      const path = [start, next];
      let last = next;
      while (continued(last.id) && !used.has(last.id)) {
        used.add(last.id);
        last = outgoing.get(last.id)![0]!;
        path.push(last);
      }
      paths.push(path);
    }
  };
  const roots = tasks.filter((t) => outgoing.has(t.id)).sort(byImpact(ranking));
  for (const root of roots) if (!continued(root.id)) trace(root);
  for (const root of roots) trace(root);
  return paths;
}
