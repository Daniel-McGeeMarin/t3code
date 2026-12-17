import {
  graphSubject,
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

/** Who moves a task next. An escalation outranks the autonomy the task was given. */
export type Ownership = "auto" | "human" | "escalated";
type Autonomy = "auto" | "human";
export type Lane = NonNullable<Task["lane"]>;
export const laneOrder: readonly Lane[] = ["repair", "product", "hardening"];

/** An unclassified task waits for a person to decide, so it counts as theirs. */
export function autonomyOf(task: Task): Autonomy {
  const autonomy = task.autonomy ?? (task.mode === "ship" ? "auto" : "human");
  return autonomy === "auto" ? "auto" : "human";
}

export function ownership(task: Task): Ownership {
  if (task.escalated && taskBand(task) !== "completed") return "escalated";
  return autonomyOf(task);
}

export interface BoardFilter {
  readonly owner?: Ownership | null;
  readonly lane?: Lane | null;
}

export function matchesBoard(task: Task, filter: BoardFilter) {
  return (
    (!filter.owner || ownership(task) === filter.owner) &&
    (!filter.lane || task.lane === filter.lane)
  );
}

/** What an autonomous task is doing, in the three words the Factory strip uses. */
type AutoState = "running" | "queued" | "shipped";
export function autoState(phase: TaskPhase): AutoState {
  if (phase === "working" || phase === "starting") return "running";
  return phase === "proving" || phase === "review" ? "shipped" : "queued";
}

export interface FactoryWarning {
  readonly key: string;
  readonly severity: FactoryHealth["items"][number]["severity"];
  /** A counted warning carries its number. A reported item carries the server's own words. */
  readonly kind: "unlaunchable" | "doom_loop" | "long_auto" | "item";
  readonly count: number;
  readonly heading?: string;
  readonly body?: string;
  readonly taskId?: string;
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
  readonly warnings: readonly FactoryWarning[];
  readonly level: "ok" | "warn" | "critical";
}

const severityRank = { critical: 0, warn: 1, info: 2 };

function laneRank(lane: string) {
  const at = laneOrder.findIndex((name) => name === lane.toLowerCase());
  return at < 0 ? laneOrder.length : at;
}

function fromHealth(health: FactoryHealth): FactoryStats {
  const counted = (prefix: string) =>
    health.items.filter((item) => item.key.startsWith(prefix)).length;
  const warnings: FactoryWarning[] = health.items.map((item) => ({
    key: item.key,
    severity: item.severity,
    kind: "item",
    count: 1,
    heading: item.title,
    body: item.summary,
    ...(item.taskId ? { taskId: item.taskId } : {}),
  }));
  if (health.unlaunchableCount > 0)
    warnings.push({
      key: "unlaunchable",
      severity: "critical",
      kind: "unlaunchable",
      count: health.unlaunchableCount,
    });
  // The server lists one item per warned task. Count only what those items leave out.
  const loops = health.doomLoopWarnings - counted("doom_loop:");
  if (loops > 0)
    warnings.push({ key: "doom_loop", severity: "warn", kind: "doom_loop", count: loops });
  const long = health.longAutoWarnings - counted("long_auto:");
  if (long > 0)
    warnings.push({ key: "long_auto", severity: "warn", kind: "long_auto", count: long });
  warnings.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  return {
    source: "factory",
    connected: health.connected,
    running: health.runningCount,
    queued: health.queuedCount,
    escalated: health.escalatedCount,
    shipped: health.shippedCount,
    unlaunchable: health.unlaunchableCount,
    lanes: health.lanes.toSorted((a, b) => laneRank(a.lane) - laneRank(b.lane)),
    warnings,
    level: warnings.some((w) => w.severity === "critical")
      ? "critical"
      : warnings.some((w) => w.severity === "warn")
        ? "warn"
        : "ok",
  };
}

/** The Factory strip's numbers: the Factory's own report, or a count of the graph without one. */
export function factoryStats(data: FactoryGraphResponse, index: GraphIndex): FactoryStats {
  if (data.factoryHealth) return fromHealth(data.factoryHealth);
  const counts = { running: 0, queued: 0, shipped: 0 };
  let escalated = 0;
  for (const task of data.nodes) {
    if (taskDomain(task) !== "factory" || teammate(task, index)) continue;
    const band = taskBand(task);
    if (band === "completed") continue;
    const owner = ownership(task);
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
    warnings: [],
    level: "ok",
  };
}

function factorySubject(environmentId: EnvironmentId, node: Task) {
  const { nodeId, ...subject } = graphSubject(environmentId, node);
  return { ...subject, taskId: nodeId };
}

export function autonomyAction(
  environmentId: EnvironmentId,
  node: Task,
  autonomy: Autonomy,
): FactoryGraphAction {
  return { ...factorySubject(environmentId, node), action: "set_autonomy", autonomy };
}

/** Null when the option is not one this gate offers, so a stale card cannot answer a new gate. */
export function gateAction(
  environmentId: EnvironmentId,
  node: Task,
  optionId: string,
  note = "",
): FactoryGraphAction | null {
  if (!node.gate?.options.some((option) => option.id === optionId)) return null;
  const text = note.trim();
  return {
    ...factorySubject(environmentId, node),
    action: "resolve_gate",
    optionId,
    ...(text ? { note: text } : {}),
  };
}

/** Gate options arrive as ids such as `retry_once`. Show them as a short phrase. */
export function optionName(option: { readonly id: string; readonly label: string }) {
  const words = (option.label.trim() || option.id).replace(/[_-]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
