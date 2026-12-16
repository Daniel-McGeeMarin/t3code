import type { EnvironmentId, FactoryGraphResponse, PipelineHealth } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import type { FocusServer } from "./state/focus.ts";
import {
  inPipeline,
  landmark,
  pipelineBlocking,
  taskBand,
  taskPhase,
  taskPriorities,
  type Task,
} from "./state/taskGraph.ts";

/**
 * The ids of the problems this device hid, by server. A hide replaces one
 * server's ids whole and leaves every other server's as they were.
 */
export const PipelineHealthDismissals = Schema.Record(Schema.String, Schema.Array(Schema.String));
export type PipelineHealthDismissals = typeof PipelineHealthDismissals.Type;

export interface PipelineNotice {
  readonly environmentId: EnvironmentId;
  readonly health: PipelineHealth;
  /** One id per problem shown. Hiding the notice stores exactly these. */
  readonly ids: ReadonlyArray<string>;
}

/**
 * A problem is the same one for as long as it lasts at one severity: the
 * checker rewrites its report every run, so the report's own time cannot say.
 */
function noticeIds(environmentId: EnvironmentId, health: PipelineHealth) {
  const ids = health.items.map((item) =>
    JSON.stringify([environmentId, item.key, item.severity, item.since]),
  );
  if (health.stale) ids.push(JSON.stringify([environmentId, null, health.updatedAt]));
  return ids.length ? ids : [JSON.stringify([environmentId])];
}

/**
 * The checker itself is down: it went silent, or the server could not read its
 * report. Problems it does report arrive as Pipeline tasks, not as a notice.
 */
export function pipelineChecksDown(health: PipelineHealth) {
  return health.stale || health.items.some((item) => item.key === "pipeline_health_malformed");
}

/**
 * The first server whose pipeline checks are down and not hidden on this
 * device. A hide covers what was on screen, so a new problem, a worse one, a
 * problem that came back or a checker that went silent shows the notice again.
 */
export function selectPipelineNotice(
  servers: ReadonlyArray<FocusServer>,
  dismissed: PipelineHealthDismissals,
): PipelineNotice | null {
  for (const { board, environmentId, status } of servers) {
    const health = board?.pipelineHealth;
    if (!health || status === "unauthorized" || board.environmentId !== environmentId) continue;
    if (!pipelineChecksDown(health)) continue;
    const hidden = new Set(Object.hasOwn(dismissed, environmentId) ? dismissed[environmentId] : []);
    const ids = noticeIds(environmentId, health);
    if (ids.some((id) => !hidden.has(id))) return { environmentId, health, ids };
  }
  return null;
}

/** Hides what the notice shows, for its server only. */
export function dismissPipelineNotice(
  dismissed: PipelineHealthDismissals,
  notice: PipelineNotice,
): PipelineHealthDismissals {
  return { ...dismissed, [notice.environmentId]: notice.ids };
}

/** Why a Pipeline task is waiting on the person, strongest claim first. */
export const pipelineWaits = [
  "needs_you",
  "review",
  "plan",
  "blocked",
  "stalled",
  "unassigned",
  "manual",
] as const;
export type PipelineWait = (typeof pipelineWaits)[number];

export interface PipelineWaitingTask {
  readonly task: Task;
  readonly wait: PipelineWait;
  readonly blocking: boolean;
  /** The task's name without a leading "Blocking", which the row shows as a badge. */
  readonly title: string;
}
export interface PipelineQueue {
  readonly waiting: readonly PipelineWaitingTask[];
  /** Open Pipeline tasks an agent is working on right now without needing anyone. */
  readonly autoFixing: number;
}

/**
 * What an open Pipeline task needs from the person, or null while an agent has
 * it or it waits on another task. `gated` says an open task still blocks it.
 */
export function pipelineWait(task: Task, gated = false): PipelineWait | null {
  const phase = taskPhase(task);
  if (task.threadStatus?.toLowerCase() === "needs_human") return "needs_you";
  if (phase === "review") return "review";
  if (task.threadStage === "plan") return "plan";
  if (task.status === "blocked") return "blocked";
  // The rest say nobody is on it. A task held by another one is not theirs to start yet.
  if (gated) return null;
  const running = phase === "working" || phase === "starting" || phase === "proving";
  // A probe task is driven by hand from start to finish.
  if (task.mode === "probe") return task.threadId || running ? "manual" : "unassigned";
  if (pipelineBlocking(task) && !running) return task.threadId ? "stalled" : "unassigned";
  return null;
}

const priorityRank = (task: Task) => {
  const at = taskPriorities.findIndex((p) => p === task.effectivePriority.toLowerCase());
  return at < 0 ? taskPriorities.length : at;
};

/**
 * The open Pipeline tasks that wait on the person, blocking ones first, read
 * from the graph the sidebar already keeps loaded. Work an agent is shipping
 * unattended is only counted.
 */
export function selectPipelineQueue(
  graph: Pick<FactoryGraphResponse, "nodes" | "completedNodes"> | null | undefined,
): PipelineQueue {
  const waiting: PipelineWaitingTask[] = [];
  let autoFixing = 0;
  if (!graph) return { waiting, autoFixing };
  const open = new Set<string>();
  for (const node of graph.nodes) if (taskBand(node) !== "completed") open.add(node.id);
  for (const task of graph.nodes) {
    // Parked work was set aside on purpose, so it asks for nothing.
    if (!inPipeline(task) || taskBand(task, false) !== "frontier") continue;
    const wait = pipelineWait(
      task,
      task.blockedBy.some((id) => open.has(id)),
    );
    if (!wait) {
      const phase = taskPhase(task);
      if (phase === "working" || phase === "starting" || phase === "proving") autoFixing++;
      continue;
    }
    const blocking = pipelineBlocking(task);
    const name = landmark(task);
    waiting.push({
      task,
      wait,
      blocking,
      title: (blocking && name.replace(/^\s*blocking\b[\s:·—–-]*/i, "").trim()) || name,
    });
  }
  waiting.sort(
    (a, b) =>
      Number(b.blocking) - Number(a.blocking) ||
      pipelineWaits.indexOf(a.wait) - pipelineWaits.indexOf(b.wait) ||
      priorityRank(a.task) - priorityRank(b.task) ||
      a.task.updatedAt.localeCompare(b.task.updatedAt) ||
      a.task.id.localeCompare(b.task.id),
  );
  return { waiting, autoFixing };
}
