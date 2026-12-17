/**
 * The Owner axis of a Factory task: who moves it next. Progress, the other axis, stays with
 * `taskPhase`. Kept free of React so the card, the filter chips, the strip and the inspector
 * agree and can be tested. The desktop graph keeps the same model beside its own views.
 */
import {
  taskBand,
  taskPhase,
  teammate,
  type GraphIndex,
  type Task,
  type TaskPhase,
} from "@t3tools/client-runtime/state/task-graph";
import {
  taskDomain,
  type EnvironmentId,
  type FactoryGraphAction,
  type FactoryGraphResponse,
  type FactoryHealth,
} from "@t3tools/contracts";

/** `teammate` is a person other than the viewer. It has no chip: their name is already on the card. */
export type TaskOwner = "you" | "auto" | "escalated" | "teammate";
export const ownerFilters = ["you", "auto", "escalated"] as const;
export type OwnerFilter = (typeof ownerFilters)[number];

/**
 * How a task runs. A server that predates the Owner axis says it through the mode, and an
 * unclassified task waits for a person to decide, so it counts as theirs.
 */
export function taskAutonomy(task: Pick<Task, "autonomy" | "mode">): "auto" | "human" {
  const autonomy = task.autonomy ?? (task.mode === "ship" ? "auto" : "human");
  return autonomy === "auto" ? "auto" : "human";
}

/**
 * Escalated wins over both owners: an automatic task that stopped for a person is no longer
 * handled, and it is not yet the planned work of anyone either. Finished work escalates nothing.
 */
export function taskOwner(task: Task, external = false): TaskOwner {
  if (task.escalated && taskBand(task) !== "completed") return "escalated";
  if (taskAutonomy(task) === "auto") return "auto";
  return external ? "teammate" : "you";
}

export function emptyOwnerCounts(): Record<OwnerFilter, number> {
  return { you: 0, auto: 0, escalated: 0 };
}

/** The question a task waits on. A raised hand in chat escalates without a gate. */
export function gateQuestion(task: Pick<Task, "gate">) {
  return task.gate?.question.trim() || null;
}

/** The Factory sends an option's id as its label. Read `retry_once` as "Retry once". */
export function gateOptionLabel(option: { readonly id: string; readonly label: string }) {
  const text = (option.label.trim() || option.id).replace(/[_-]+/g, " ").trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function factorySubject(environmentId: EnvironmentId, task: Pick<Task, "id" | "revision">) {
  return {
    environmentId,
    taskId: task.id,
    ...(typeof task.revision === "number" ? { expectedRevision: task.revision } : {}),
  };
}

/** Null when the task already runs that way, so a second tap sends nothing. */
export function autonomyAction(
  environmentId: EnvironmentId,
  task: Pick<Task, "id" | "revision" | "autonomy" | "mode">,
  autonomy: "auto" | "human",
): FactoryGraphAction | null {
  if (task.autonomy !== "unclassified" && taskAutonomy(task) === autonomy) return null;
  return { ...factorySubject(environmentId, task), action: "set_autonomy", autonomy };
}

/** Null for an option the open gate does not offer, so a stale card cannot answer a new gate. */
export function gateAction(
  environmentId: EnvironmentId,
  task: Pick<Task, "id" | "revision" | "gate">,
  optionId: string,
  note = "",
): FactoryGraphAction | null {
  if (!task.gate?.options.some((option) => option.id === optionId)) return null;
  const text = note.trim();
  return {
    ...factorySubject(environmentId, task),
    action: "resolve_gate",
    optionId,
    ...(text ? { note: text } : {}),
  };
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
  readonly items: FactoryHealth["items"];
  /** Work that cannot launch is critical, like a Factory that stopped reporting. */
  readonly level: "ok" | "warn" | "critical";
}

const laneOrder = ["repair", "product", "hardening"];
function laneRank(lane: string) {
  const at = laneOrder.indexOf(lane.trim().toLowerCase());
  return at < 0 ? laneOrder.length : at;
}

/** What an automatic task is doing, in the words the Factory strip uses. */
function autoState(phase: TaskPhase) {
  if (phase === "working" || phase === "starting") return "running";
  return phase === "proving" || phase === "review" ? "shipped" : "queued";
}

/** The Factory strip's numbers: the Factory's own report, or a count of the graph without one. */
export function factoryStats(data: FactoryGraphResponse, index: GraphIndex): FactoryStats {
  const health = data.factoryHealth;
  if (health)
    return {
      source: "factory",
      connected: health.connected,
      running: health.runningCount,
      queued: health.queuedCount,
      escalated: health.escalatedCount,
      shipped: health.shippedCount,
      unlaunchable: health.unlaunchableCount,
      lanes: [...health.lanes].sort((a, b) => laneRank(a.lane) - laneRank(b.lane)),
      items: health.items,
      level:
        health.unlaunchableCount > 0 || health.items.some((item) => item.severity === "critical")
          ? "critical"
          : health.items.some((item) => item.severity === "warn")
            ? "warn"
            : "ok",
    };
  const counts = { running: 0, queued: 0, shipped: 0 };
  let escalated = 0;
  for (const task of data.nodes) {
    if (taskDomain(task) !== "factory" || teammate(task, index)) continue;
    const band = taskBand(task);
    if (band === "completed") continue;
    const owner = taskOwner(task);
    if (owner === "escalated") escalated++;
    if (owner !== "auto") continue;
    const state = autoState(taskPhase(task));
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
