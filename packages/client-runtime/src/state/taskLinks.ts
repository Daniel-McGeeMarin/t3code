import { taskDomain, type FactoryGraphResponse, type TaskDomain } from "@t3tools/contracts/factory";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { taskMentionIds } from "@t3tools/shared/taskLinks";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import type { createFocusEnvironmentAtoms } from "./factory.ts";
import { orderServersForSharedTasks, type FocusServer } from "./focus.ts";
import { landmark, taskPhase, type TaskPhase } from "./taskGraph.ts";

export interface TaskLinkInfo {
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly phase: TaskPhase;
  readonly domain: TaskDomain;
  readonly project: string | null;
}

export function taskLinkIcon(phase: TaskPhase | undefined) {
  switch (phase) {
    case "completed":
      return "circle-check";
    case "working":
    case "proving":
    case "starting":
      return "circle-dot";
    case "ready":
    case "starter":
      return "circle-dashed";
    case "blocked":
      return "lock";
    default:
      return "target";
  }
}

function taskLinkIndex(
  servers: readonly FocusServer[],
  preferred: EnvironmentId | null,
  graph: FactoryGraphResponse | undefined,
) {
  const tasks = new Map<string, TaskLinkInfo>();
  for (const { board } of orderServersForSharedTasks(servers, preferred)) {
    if (!board) continue;
    for (const link of board.taskLinks ?? []) {
      const label = link.settlement?.landmark.trim();
      if (!label || tasks.has(link.nodeId)) continue;
      tasks.set(link.nodeId, {
        id: link.nodeId,
        label,
        title: label,
        phase:
          link.phase === "ready_for_review"
            ? "review"
            : !link.phase || link.phase === "idle"
              ? "ready"
              : link.phase,
        domain: taskDomain(link),
        project: null,
      });
    }
    for (const [rows, domain] of [
      [board.readyTasks, "factory"],
      [board.personalTasks, "personal"],
    ] as const) {
      for (const row of rows ?? []) {
        if (tasks.has(row.nodeId)) continue;
        tasks.set(row.nodeId, {
          id: row.nodeId,
          label: landmark(row),
          title: row.title,
          phase: row.starterReady ? "starter" : "ready",
          domain: row.domain ?? domain,
          project: row.project,
        });
      }
    }
  }
  if (graph) {
    for (const rows of [graph.completedNodes, graph.nodes]) {
      for (const node of rows) {
        tasks.set(node.id, {
          id: node.id,
          label: landmark(node),
          title: node.title,
          phase: taskPhase(node),
          domain: taskDomain(node),
          project: node.project,
        });
      }
    }
  }
  return tasks;
}

/** Only messages with candidates mount the same cached query the Graph screen uses. */
export function createTaskLinkAtoms(
  focus: Pick<ReturnType<typeof createFocusEnvironmentAtoms>, "servers" | "graph">,
  preferred: Atom.Atom<EnvironmentId | null>,
) {
  const index = Atom.make((get) => {
    const environmentId = get(preferred);
    const graph = environmentId
      ? Option.getOrUndefined(AsyncResult.value(get(focus.graph({ environmentId }))))
      : undefined;
    return taskLinkIndex(get(focus.servers), environmentId, graph);
  }).pipe(Atom.withLabel("focus:task-links"));
  const task = Atom.family((id: string) =>
    Atom.map(index, (tasks) => tasks.get(id)).pipe(Atom.withEquality(Equal.equals)),
  );
  const mentions = Atom.family((key: string) => {
    const ids = key ? key.split(" ") : [];
    return Atom.make((get): ReadonlyMap<string, TaskLinkInfo> => {
      const selected = new Map<string, TaskLinkInfo>();
      for (const id of ids) {
        const entry = get(task(id));
        if (entry) selected.set(id, entry);
      }
      return selected;
    });
  });
  return {
    task,
    forMarkdown: (markdown: string) => mentions(taskMentionIds(markdown).join(" ")),
  };
}
