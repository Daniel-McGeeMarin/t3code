import {
  rosterHasOpenSlot,
  taskRosterKey,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import {
  domainCounts,
  factoryClusters,
  initialGraphFilter,
  linkedFactoryProgress,
  nestedSubtasks,
  openBlockers,
  taskBand,
  taskPhase,
  teammate,
  visibleTask,
  type GraphFilter,
  type GraphIndex,
  type Task,
  type TaskPhase,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain, type FactoryGraphResponse } from "@t3tools/contracts";
import {
  autonomyOf,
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
  eligible: boolean;
  factory: ReturnType<typeof linkedFactoryProgress>;
  group: Group;
}

export const groupOrder = [
  "needs_you",
  "crafts",
  "active",
  "auto",
  "personal",
  "parked",
  "done",
] as const;
export type Group = (typeof groupOrder)[number];

function groupFor(task: Task, phase: TaskPhase, seated: boolean): Group {
  if (task.state === "done" || phase === "completed") return "done";
  if (task.state === "parked" || phase === "parked") return "parked";
  if (taskDomain(task) === "personal") return "personal";
  if (
    task.state === "waiting_human" ||
    task.escalated ||
    (!task.state && task.threadStatus === "needs_human")
  )
    return "needs_you";
  if (seated || task.origin?.kind === "chat" || autonomyOf(task) === "human") return "crafts";
  if (
    task.state === "running" ||
    task.state === "waiting_release" ||
    task.state === "sleeping" ||
    (!task.state &&
      (phase === "working" || phase === "starting" || phase === "proving" || phase === "review"))
  )
    return "active";
  return "auto";
}

export interface ListRow {
  entry: Entry;
  depth: number;
  parent?: string;
  subtask: boolean;
}

// Expand each task's children once. A join gets one row per blocker without multiplying
// every subsequent branch. A second pass gives a root to cycles and filtered chains.
function groupRows(entries: Map<string, Entry>, nesting: TaskNesting) {
  const children = new Map<string, Entry[]>();
  const nested = new Set<string>();
  const subtasks = new Set<string>();
  const ordered = [...entries.values()].sort((a, b) => {
    if (a.group !== b.group) return groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group);
    if (a.group === "done")
      return (b.task.doneAt ?? b.task.updatedAt).localeCompare(a.task.doneAt ?? a.task.updatedAt);
    return (
      a.task.effectivePriority.localeCompare(b.task.effectivePriority) ||
      deadlineRank(a.deadline) - deadlineRank(b.deadline) ||
      urgency(a) - urgency(b) ||
      b.task.unlocksCount - a.task.unlocksCount
    );
  });
  for (const entry of ordered) {
    const id = entry.task.id;
    const host = nesting.host.get(id);
    const parents = entry.blockers.filter((key) => entries.has(key) && key !== id);
    if (!parents.length && host && entries.has(host)) {
      const parent = entry.task.parentId;
      parents.push(parent && entries.has(parent) ? parent : host);
      subtasks.add(id);
    }
    for (const key of parents) {
      const list = children.get(key) ?? [];
      list.push(entry);
      children.set(key, list);
      if (entries.get(key)?.group === entry.group || subtasks.has(id)) nested.add(id);
    }
  }
  const expanded = new Set<string>();
  const groups = new Map<Group, ListRow[]>();
  function append(root: Entry) {
    const rows = groups.get(root.group) ?? [];
    groups.set(root.group, rows);
    const stack: ListRow[] = [{ entry: root, depth: 0, subtask: false }];
    while (stack.length) {
      const row = stack.pop()!;
      const { task, group } = row.entry;
      rows.push(row);
      // A cross-group dependency is a reference. Keep its own work in its home group.
      if ((group !== root.group && !row.subtask) || expanded.has(task.id)) continue;
      expanded.add(task.id);
      const next = children.get(task.id) ?? [];
      for (let i = next.length - 1; i >= 0; i--) {
        const entry = next[i]!;
        stack.push({
          entry,
          parent: task.id,
          depth: row.depth + 1,
          subtask: subtasks.has(entry.task.id),
        });
      }
    }
  }
  for (const entry of ordered) if (!nested.has(entry.task.id)) append(entry);
  for (const entry of ordered) if (!expanded.has(entry.task.id)) append(entry);
  return groupOrder.flatMap((group) => {
    const rows = groups.get(group);
    return rows
      ? [
          {
            group,
            rows,
            count: new Set(
              rows.filter((row) => row.entry.group === group).map((row) => row.entry.task.id),
            ).size,
          },
        ]
      : [];
  });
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

const deadlineRank = (kind: Deadline | undefined) =>
  kind === "overdue" ? 0 : kind === "due_soon" ? 1 : 2;

export function taskBlockers(task: Task, index: GraphIndex, nesting: TaskNesting) {
  const dependencies = (index.incoming.get(task.id) ?? [])
    .filter((edge) => edge.kind === "blocks")
    .map((edge) => edge.from);
  return [
    ...new Set(
      openBlockers(
        dependencies.length ? { ...task, blockedBy: [...task.blockedBy, ...dependencies] } : task,
        index,
        nesting,
      ),
    ),
  ];
}

// The server maps unstarted Factory work to intake. Give the list, filters and counts
// one view of those tasks while keeping the original intake state for task actions.
export function listTask(task: Task): Task {
  return taskDomain(task) === "factory" &&
    task.state === "unstarted" &&
    task.triageState === "intake"
    ? { ...task, triageState: "placed" }
    : task;
}

export function buildFlow(
  data: FactoryGraphResponse,
  source: GraphIndex,
  filter: AstraFilter,
  epoch: number,
  seats: ReadonlySet<string> = new Set(),
) {
  const index = data.nodes.some(
    (task) => task.state === "unstarted" && task.triageState === "intake",
  )
    ? {
        ...source,
        tasks: new Map(Array.from(source.tasks, ([id, task]) => [id, listTask(task)] as const)),
      }
    : source;
  const factory = filter.domainScope === "factory";
  const board = boardFilter(filter);
  const deadlineCounts = { overdue: 0, due_soon: 0 };
  const deadlines = new Map<string, Deadline>();
  const entries = new Map<string, Entry>();
  const narrowed = !!(filter.deadline || board.owner || board.lane);
  const nesting: TaskNesting = narrowed
    ? { host: new Map(), subtasks: new Map(), graph: index }
    : nestedSubtasks(index, filter);
  // Open Factory tasks under every filter except the facet being counted.
  const owners: Record<Ownership, number> = { human: 0, auto: 0, escalated: 0 };
  const lanes = new Map<Lane, number>();
  for (const task of index.tasks.values()) {
    const kind = deadlineKind(task, epoch);
    if (kind) deadlines.set(task.id, kind);
    const urgent = kind === "overdue" || kind === "due_soon" ? kind : null;
    const open = factory && taskBand(task) !== "completed";
    if (!visibleTask(task, index, filter) || task.state === "trashed") continue;
    if (matchesBoard(task, board) && (!filter.deadline || urgent === filter.deadline)) {
      const blockers = taskBlockers(task, index, nesting);
      const phase = taskPhase(task, blockers.length > 0);
      entries.set(task.id, {
        task,
        deadline: kind,
        phase,
        blockers,
        owner: teammate(task, index),
        ownership: ownership(task),
        eligible: lineupCandidate(
          source.tasks.get(task.id)!,
          data.primaryOwner,
          !!data.factoryHealth,
        ),
        factory: linkedFactoryProgress(task, index),
        group: groupFor(task, phase, seats.has(taskRosterKey(task.id))),
      });
    }
    if (urgent && matchesBoard(task, board)) deadlineCounts[urgent]++;
    if (!open || (filter.deadline && urgent !== filter.deadline)) continue;
    const owner = ownership(task);
    if (!board.lane || task.lane === board.lane) owners[owner]++;
    if (task.lane && (!board.owner || owner === board.owner))
      lanes.set(task.lane, (lanes.get(task.lane) ?? 0) + 1);
  }
  const candidates = data.nodes
    .filter((task) => lineupCandidate(task, data.primaryOwner, !!data.factoryHealth))
    .sort((a, b) => a.effectivePriority.localeCompare(b.effectivePriority));
  return {
    sections: groupRows(entries, nesting),
    deadlines,
    deadlineCounts,
    entries,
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
