import type {
  FactoryDigest,
  FactoryDigestMess,
  FactoryDigestOp,
  FactoryDigestShipped,
  FactoryTaskSnapshot,
} from "@t3tools/contracts/factory";
import { taskDomain } from "@t3tools/contracts/factory";
import {
  initialGraphFilter,
  isDependencyWaitingTask,
  isHumanAttentionTask,
  listIndex,
  openBlockers,
  taskPhase,
  teammate,
  visibleTask,
  type GraphIndex,
  type Task,
  type TaskPhase,
} from "./taskGraph.ts";

/** An unclassified task waits for a person to decide, so it counts as theirs. */
export function taskAutonomy(
  task: Pick<Task, "autonomy"> & Partial<Pick<Task, "mode">>,
): "auto" | "human" {
  const autonomy = task.autonomy ?? (task.mode === "ship" ? "auto" : "human");
  return autonomy === "auto" ? "auto" : "human";
}

/** Who a task is with: waiting on a decision, held by a person, or the Factory's to run. */
export type FactoryTaskGroup =
  | "needs_you"
  | "crafts"
  | "active"
  | "auto"
  | "personal"
  | "parked"
  | "done";

export function factoryTaskGroup(
  task: Task,
  phase: TaskPhase,
  dependencyWaiting: boolean,
): FactoryTaskGroup {
  if (task.state === "done" || phase === "completed") return "done";
  if (task.state === "parked" || phase === "parked") return "parked";
  if (taskDomain(task) === "personal") return "personal";
  if (isHumanAttentionTask(task)) return "needs_you";
  // A lineup seat is attention, not ownership: an autonomous task keeps running from one.
  if (taskAutonomy(task) === "human") return "crafts";
  if (dependencyWaiting) return "auto";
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

export interface OverviewTask {
  readonly task: Task;
  readonly phase: TaskPhase;
  /** Unfinished tasks this one waits for. */
  readonly blockers: readonly string[];
  /** The teammate who holds the task. Null for the viewer's own and the Factory's. */
  readonly owner: string | null;
}

/** The parts of a live Factory a person can ask to see on their own. */
export const factorySlices = ["needs_you", "owned", "running", "shipping", "queued"] as const;
export type FactorySlice = (typeof factorySlices)[number];

/**
 * The slice that lists a task. Null for finished, parked and personal work, and for what a
 * teammate holds. A number and the list it opens both come from here, so they always agree.
 * `index` is the list index the task was read from.
 */
export function factorySlice(task: Task, index: GraphIndex): FactorySlice | null {
  const blockers = openBlockers(task, index).length;
  const phase = taskPhase(task, blockers > 0);
  switch (factoryTaskGroup(task, phase, isDependencyWaitingTask(task, blockers))) {
    case "needs_you":
      return "needs_you";
    case "crafts":
      return teammate(task, index) ? null : "owned";
    case "active":
      return task.state === "waiting_release" ? "shipping" : "running";
    case "auto":
      return "queued";
    default:
      return null;
  }
}

const messRank = (task: Task) => (task.pauseKind === "mess_report" ? 0 : 1);
const sleepRank = (task: Task) => (task.state === "sleeping" ? 1 : 0);

/** Every open Factory task by who has it, each list in the order a person should read it. */
export function factoryOverview(source: GraphIndex) {
  const index = listIndex(source);
  const slices = new Map<FactorySlice, OverviewTask[]>();
  let waiting = 0;
  let parked = 0;
  for (const task of index.tasks.values()) {
    if (task.state === "trashed" || !visibleTask(task, index, initialGraphFilter)) continue;
    const slice = factorySlice(task, index);
    const blockers = openBlockers(task, index);
    const phase = taskPhase(task, blockers.length > 0);
    if (!slice) {
      if (phase === "parked") parked++;
      continue;
    }
    if (slice === "queued" && isDependencyWaitingTask(task, blockers.length)) waiting++;
    const list = slices.get(slice) ?? [];
    list.push({ task, phase, blockers, owner: teammate(task, index) });
    slices.set(slice, list);
  }
  const listed = (slice: FactorySlice, rank: (task: Task) => number = () => 0) =>
    (slices.get(slice) ?? []).sort(
      (a, b) =>
        rank(a.task) - rank(b.task) ||
        a.task.effectivePriority.localeCompare(b.task.effectivePriority) ||
        a.blockers.length - b.blockers.length,
    );
  return {
    needs_you: listed("needs_you", messRank),
    owned: listed("owned"),
    running: listed("running", sleepRank),
    shipping: listed("shipping"),
    queued: listed("queued"),
    /** How many of the queued tasks wait on other tasks instead of a free slot. */
    waiting,
    parked,
  };
}
export type FactoryOverviewModel = ReturnType<typeof factoryOverview>;

/**
 * The daily report cut to a summary: the latest failure nobody is asked about yet, then what
 * finished, newest first. A failure takes the room of two receipts.
 */
export function overviewReport(
  digest: FactoryDigest,
  /** Tasks the same screen already asks about. */
  waiting: ReadonlySet<string>,
  room: number,
) {
  const finished: readonly (FactoryDigestShipped | FactoryDigestOp)[] = [
    ...digest.shipped,
    ...digest.completedOps,
  ].sort((a, b) => b.doneAt.localeCompare(a.doneAt));
  const messes: readonly FactoryDigestMess[] = digest.messesAndAlerts
    .filter(({ taskId }) => !taskId || !waiting.has(taskId))
    .slice(0, 1);
  const receipts = finished.slice(0, Math.max(0, room - messes.length * 2));
  return { messes, receipts, finished: finished.length, more: finished.length - receipts.length };
}

type AskingTask = Partial<
  Pick<
    FactoryTaskSnapshot,
    "humanQuestion" | "humanOptions" | "humanRecommended" | "turnsTotal" | "turns"
  >
> & { readonly id: string };

/** One stop, one answer. Another turn that asks the same question again is a new stop. */
export const taskStopKey = (task: AskingTask) =>
  [task.id, task.humanQuestion?.trim(), task.turnsTotal ?? 0, task.turns?.at(-1)?.id].join("\0");

/** The answers a stopped task offers, the recommended one first, each under its letter. */
export function taskAnswers(task: AskingTask) {
  const recommended = task.humanRecommended?.trim() || null;
  return [...(task.humanOptions ?? [])]
    .sort((a, b) => Number(b === recommended) - Number(a === recommended))
    .map((option, index) => ({
      option,
      letter: String.fromCharCode(65 + (index % 26)),
      recommended: option === recommended,
    }));
}
