// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
/**
 * The Owner axis of a Factory task: who moves it next. Progress, the other axis, stays with
 * `taskPhase`. Kept free of React so the card, the filter chips, the strip and the inspector
 * agree and can be tested. The desktop graph keeps the same model beside its own views.
 */
import { taskAutonomy } from "@t3tools/client-runtime/state/factory-overview";
import {
  isHumanAttentionTask,
  taskBand,
  taskPhase,
  teammate,
  type GraphIndex,
  type Task,
  type TaskPhase,
} from "@t3tools/client-runtime/state/task-graph";
import {
  taskDomain,
  type FactoryGraphResponse,
  type FactoryHealth,
} from "@t3tools/contracts/factory";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";

/** `teammate` is a person other than the viewer. It has no chip: their name is already on the card. */
export type TaskOwner = "you" | "auto" | "escalated" | "teammate";

export { taskAutonomy };

/**
 * Escalated wins over both owners: an automatic task that stopped for a person is no longer
 * handled, and it is not yet the planned work of anyone either. Finished work escalates nothing.
 */
export function taskOwner(task: Task, external = false): TaskOwner {
  if (
    (isHumanAttentionTask(task) || task.factoryTask?.state === "waiting_human") &&
    taskBand(task) !== "completed"
  )
    return "escalated";
  if (taskAutonomy(task) === "auto") return "auto";
  return external ? "teammate" : "you";
}

function factorySubject(
  environmentId: EnvironmentId,
  task: Pick<Task, "id"> & Partial<Pick<Task, "revision">>,
) {
  return {
    environmentId,
    taskId: task.id,
    ...(typeof task.revision === "number" ? { expectedRevision: task.revision } : {}),
  };
}

/** Null when the task already runs that way, so a second tap sends nothing. */
export function autonomyAction(
  environmentId: EnvironmentId,
  task: Pick<Task, "id" | "autonomy"> & Partial<Pick<Task, "revision" | "mode">>,
  autonomy: "auto" | "human",
) {
  if (task.autonomy !== "unclassified" && taskAutonomy(task) === autonomy) return null;
  return { ...factorySubject(environmentId, task), action: "set_autonomy" as const, autonomy };
}

export interface FactoryStats {
  /** `derived` counts come from the tasks on screen while Check-In still runs the Factory. */
  readonly source: "factory" | "derived";
  readonly connected: boolean;
  readonly running: number;
  readonly queued: number;
  readonly escalated: number;
  readonly shipped: number;
  /** Null when nothing reports it. A derived zero would be a claim nobody checked. */
  readonly unlaunchable: number | null;
  readonly lanes: FactoryHealth["lanes"];
  /** What is stuck, worst first: the Factory's own items, then the warnings it only counted. */
  readonly items: FactoryHealth["items"];
  /** Work that cannot launch is critical, like a Factory that stopped reporting. */
  readonly level: "ok" | "warn" | "critical";
}

const laneOrder = ["repair", "product", "hardening"];
function laneRank(lane: string) {
  const at = laneOrder.indexOf(lane.trim().toLowerCase());
  return at < 0 ? laneOrder.length : at;
}

const severityRank = { critical: 0, warn: 1, info: 2 };
const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

/** The reported items, plus the looping and long-running tasks the Factory counts but does not list. */
function healthItems(health: FactoryHealth): FactoryHealth["items"] {
  const listed = (prefix: string) =>
    health.items.filter((item) => item.key.startsWith(prefix)).length;
  const loops = health.doomLoopWarnings - listed("doom_loop:");
  const long = health.longAutoWarnings - listed("long_auto:");
  return [
    ...health.items,
    ...(loops > 0
      ? [
          {
            key: "doom_loop",
            severity: "warn" as const,
            title: `${loops} repeating ${plural(loops, "failure", "failures")}`,
            summary: `${plural(loops, "An attempt keeps", "Attempts keep")} repeating the same failing action.`,
          },
        ]
      : []),
    ...(long > 0
      ? [
          {
            key: "long_auto",
            severity: "warn" as const,
            title: `${long} long ${plural(long, "run", "runs")}`,
            summary: `${plural(long, "An autonomous task has", "Autonomous tasks have")} run over two hours without a commit.`,
          },
        ]
      : []),
  ].sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
}

/**
 * Whether a person may only look at a Factory's tasks. Every surface that edits a task asks this:
 * it needs operator access over a live connection (`operable`), and a graph the server read fresh.
 */
export function graphReadOnly(
  operable: boolean,
  graph: Pick<FactoryGraphResponse, "sources"> | null | undefined,
) {
  return !operable || graph?.sources.checkin.status !== "fresh";
}

/** What an automatic task is doing, in the words the Factory strip uses. */
function autoState(phase: TaskPhase) {
  if (phase === "working" || phase === "starting") return "running";
  return phase === "proving" || phase === "review" ? "shipped" : "queued";
}

/** The Factory strip's numbers: the Factory's own report, or a count of the graph without one. */
export function factoryStats(data: FactoryGraphResponse, index: GraphIndex): FactoryStats {
  const health = data.factoryHealth;
  if (health) {
    const items = healthItems(health);
    return {
      source: "factory",
      connected: health.connected,
      running: health.runningCount,
      queued: health.queuedCount,
      escalated: health.escalatedCount,
      shipped: health.shippedCount,
      unlaunchable: health.unlaunchableCount,
      lanes: [...health.lanes].sort((a, b) => laneRank(a.lane) - laneRank(b.lane)),
      items,
      level:
        health.unlaunchableCount > 0 || items.some((item) => item.severity === "critical")
          ? "critical"
          : items.some((item) => item.severity === "warn")
            ? "warn"
            : "ok",
    };
  }
  const counts = { running: 0, queued: 0, shipped: 0 };
  let escalated = 0;
  for (const task of data.nodes) {
    if (taskDomain(task) !== "factory" || teammate(task, index)) continue;
    const band = taskBand(task);
    if (band === "completed") continue;
    const owner = taskOwner(task);
    if (owner === "escalated") escalated++;
    if (owner !== "auto") continue;
    const own = task.factoryTask?.state ?? task.state;
    if (own === "sleeping" || own === "parked" || own === "trashed" || own === "done") continue;
    // The Factory's own state is newer than the phase Check-In keeps.
    const state =
      own === "running"
        ? "running"
        : own === "waiting_release"
          ? "shipped"
          : autoState(taskPhase(task));
    // Only a placed task with nothing ahead of it is waiting for a turn.
    if (state === "queued" && (band !== "frontier" || task.triageState !== "placed")) continue;
    counts[state]++;
  }
  return {
    source: "derived",
    connected: false,
    ...counts,
    escalated,
    unlaunchable: null,
    lanes: [],
    items: [],
    level: "ok",
  };
}

/** The share of a lane in use, from 0 to 1. A lane without capacity is full once anything runs. */
export function laneLoad(lane: { readonly active: number; readonly cap: number }) {
  if (lane.cap <= 0) return lane.active > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, lane.active / lane.cap));
}
