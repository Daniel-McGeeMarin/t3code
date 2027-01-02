// oxlint-disable t3code/no-untranslated-copy -- Shared Factory labels are in English.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeTurn,
  incidentChatForThread,
  latestWorkChat,
  taskStateName,
  taskTurnLabel,
  waitLabel,
  type FleetIncident,
  type WorkChatTask,
} from "@t3tools/client-runtime/state/factory-board";
import {
  createFactoryTasksAtom,
  orderServersForSharedTasks,
  type FactoryTaskEntry,
  type FocusServer,
} from "@t3tools/client-runtime/state/focus";
import {
  dependencyWaitLabel,
  graphResumeInput,
  teammate,
  type GraphIndex,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import {
  taskDomain,
  type FactoryGraphNode,
  type FactoryGraphResponse,
  type FactoryTaskSnapshot,
  type FactoryTurn,
} from "@t3tools/contracts/factory";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

export type FactoryRun = Pick<FactoryTaskSnapshot, "id" | "title"> &
  Partial<Omit<FactoryTaskSnapshot, "revision" | "priority">> &
  Pick<WorkChatTask, "threadId" | "environmentId" | "execution"> & {
    readonly revision?: FactoryGraphNode["revision"];
  };

export function nodeRun(node: FactoryGraphNode): FactoryRun | null {
  if (node.domain === "personal") return null;
  if (node.factoryTask) {
    const task = node.factoryTask;
    // The chat linked to the node stands in when no turn names one.
    const { threadId, environmentId, execution } = node;
    // A fetched detail joins its full history to the node. The nested summary can lag behind it.
    const turns =
      node.turns?.length && node.turns.length >= (task.turns?.length ?? 0)
        ? node.turns
        : task.turns;
    return {
      ...task,
      ...(turns && { turns }),
      brief: task.brief || node.description || node.starterPrompt,
      threadId,
      environmentId,
      execution,
    };
  }
  if (taskDomain(node) !== "factory") return null;
  return { ...node, brief: node.description || node.starterPrompt };
}

export function needsRunDetail(task: FactoryRun) {
  return (
    !task.state ||
    (!task.turns && task.turnsTotal !== 0) ||
    (task.turnsTotal ?? 0) > (task.turns?.length ?? 0) ||
    (task.state === "waiting_release" &&
      !task.delivery &&
      !task.waitFor &&
      !task.waitOnTasks?.length) ||
    (task.state === "sleeping" && !task.sleepUntil) ||
    ((task.state === "ready" || task.state === "unstarted") && !task.brief)
  );
}

export function runLabel(task: FactoryRun, waitingBlockers?: number) {
  if (waitingBlockers && waitingBlockers > 0) return dependencyWaitLabel(waitingBlockers);
  if (task.state === "waiting_release") return waitLabel(task);
  if (task.state && task.state !== "running") return taskStateName[task.state];
  const turn = taskTurnLabel(task);
  if (turn) return turn;
  return task.state ? taskStateName[task.state] : "Factory";
}

/** Between turns the task's own state says where it stands, so a row drops its chat's status. */
export function betweenTurns(task: FactoryRun) {
  return task.state !== undefined && task.state !== "running" && task.state !== "done";
}

/** The chat a tap opens: the latest one that did the work. Null only before the first chat. */
export function currentChat(task: FactoryRun, fallback: EnvironmentId): ScopedThreadRef | null {
  return latestWorkChat(task, fallback);
}

/** A task that has not had a chat yet has only its status to show. */
export function showTaskStatus(task: FactoryRun, fallback: EnvironmentId) {
  return betweenTurns(task) && !currentChat(task, fallback);
}

/**
 * The chat a tap on a listed Factory task opens. Null leads to its details instead: personal and
 * teammates' tasks, tasks without a chat, and ones whose chat has to be resumed first.
 */
export function tapChat(
  node: Task,
  index: GraphIndex,
  environmentId: EnvironmentId,
): ScopedThreadRef | null {
  const run = nodeRun(node);
  if (!run || teammate(node, index)) return null;
  if (!run.state && graphResumeInput(environmentId, node)) return null;
  return currentChat(run, environmentId);
}

export function turnDestination(turn: FactoryTurn, fallback: EnvironmentId) {
  if (!turn.threadId) return null;
  return {
    ref: { environmentId: turn.environmentId ?? fallback, threadId: turn.threadId },
    bookmark: turn.threadBookmarkMsgId,
  };
}

/** The chat an agent holds right now, a review's included. */
function heldChat(task: FactoryRun, fallback: EnvironmentId): ScopedThreadRef | null {
  if (betweenTurns(task)) return null;
  const held = task.activeAgent?.threadId ? task.activeAgent : activeTurn(task);
  return held?.threadId
    ? { environmentId: held.environmentId ?? fallback, threadId: held.threadId }
    : null;
}

export interface LocatedRun {
  readonly environmentId: EnvironmentId;
  readonly task: FactoryRun;
}

/** The run behind a chat an incident feed lists before any board indexes its task. */
export function incidentRun(
  entry: FleetIncident,
  thread: ScopedThreadRef,
  taskId: string | undefined,
): LocatedRun {
  const { commander, supporting, fixes } = entry.incident.coordination;
  const chat =
    incidentChatForThread(entry, thread) ??
    // A chat found by its task link must not stand in for the lead: the sheet acts on this task.
    [commander, ...fixes.flatMap((fix) => [fix, fix.audit]), ...supporting].find(
      (candidate) => candidate?.taskId === taskId,
    ) ??
    commander;
  return {
    environmentId: entry.environmentId,
    task: {
      id: chat.taskId,
      title: chat.title,
      state: chat.state,
      isEmergency: true,
    },
  };
}

interface FactoryTaskIndex {
  readonly byId: ReadonlyMap<string, FactoryTaskEntry>;
}

/** The shared index over fixed inputs, for callers that hold a page instead of its atom. */
function readTaskIndex(
  servers: readonly FocusServer[],
  page: FactoryGraphResponse | null,
): FactoryTaskIndex {
  const registry = AtomRegistry.make();
  const graph = Atom.make(
    page ? AsyncResult.success(page) : AsyncResult.initial<FactoryGraphResponse>(),
  );
  const index = registry.get(
    createFactoryTasksAtom(
      { servers: Atom.make(servers), graph: () => graph },
      Atom.make(page?.environmentId ?? null),
    ),
  );
  registry.dispose();
  return index;
}

/** A task as this app draws it, with what only its page has. Null when it is not Factory work. */
function locateRun(
  { environmentId, task }: FactoryTaskEntry,
  node: FactoryGraphNode | undefined,
): LocatedRun | null {
  const full = node ? nodeRun(node) : null;
  if (node && task === (node.factoryTask ?? node)) return full && { environmentId, task: full };
  const turns = (full?.turns?.length ?? 0) > (task.turns?.length ?? 0) ? full?.turns : undefined;
  // A summary can omit delivery that the full page has, even while its status is fresher. A
  // summary that says `delivery: null` is an answer, so it stays.
  const delivery = task.delivery === undefined ? full?.delivery : undefined;
  return {
    environmentId,
    task: { ...task, ...(turns && { turns }), ...(delivery && { delivery }) },
  };
}

/**
 * Finds the task behind each chat. `index` decides which copy of a task is current, so this only
 * adds the links. The open page also includes unstarted and finished tasks.
 */
export function factoryRuns(
  servers: readonly FocusServer[],
  page: FactoryGraphResponse | null,
  index: FactoryTaskIndex = readTaskIndex(servers, page),
) {
  const tasks = new Map<string, LocatedRun>();
  const threads = new Map<string, LocatedRun>();
  const indexThread = (entry: LocatedRun, ref: ScopedThreadRef) => {
    const key = scopedThreadKey(ref);
    if (!threads.has(key)) threads.set(key, entry);
  };
  const nodes = page ? [...page.nodes, ...page.completedNodes] : [];
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const available = orderServersForSharedTasks(
    servers.filter(
      (s) =>
        s.board?.environmentId === s.environmentId && (s.status === "live" || s.status === "stale"),
    ),
    page?.environmentId,
  );
  for (const [id, entry] of index.byId) {
    const run = locateRun(
      entry,
      entry.environmentId === page?.environmentId ? nodeById.get(id) : undefined,
    );
    if (run) tasks.set(id, run);
  }
  // The shared index leaves the page out while no server is connected.
  if (page) {
    for (const node of nodes) {
      const task = index.byId.has(node.id) ? null : nodeRun(node);
      if (task && !tasks.has(task.id))
        tasks.set(task.id, { environmentId: page.environmentId, task });
    }
  }
  // Held chats and primary links win over historical turns sharing a chat.
  for (const entry of tasks.values()) {
    const chat = heldChat(entry.task, entry.environmentId);
    if (chat) indexThread(entry, chat);
  }
  const related: Array<readonly [LocatedRun, ScopedThreadRef]> = [];
  for (const { environmentId, board } of available) {
    for (const link of board?.taskLinks ?? []) {
      const entry = tasks.get(link.nodeId);
      if (!entry || link.domain === "personal") continue;
      const ref = { environmentId: link.environmentId ?? environmentId, threadId: link.threadId };
      if (link.primary === false) related.push([entry, ref]);
      else indexThread(entry, ref);
    }
  }
  for (const entry of tasks.values()) {
    for (const turn of entry.task.turns ?? []) {
      const target = turnDestination(turn, entry.environmentId);
      if (target) indexThread(entry, target.ref);
    }
  }
  if (page) {
    for (const node of nodes) {
      const entry = tasks.get(node.id);
      const threadId = node.execution?.threadId ?? node.threadId;
      if (!entry || !threadId) continue;
      const host = node.execution?.environmentId ?? node.environmentId;
      if (!host && entry.task.turns?.some((turn) => turn.threadId === threadId)) continue;
      indexThread(entry, { environmentId: host ?? page.environmentId, threadId });
    }
  }
  for (const [entry, ref] of related) indexThread(entry, ref);
  return { tasks, threads };
}
