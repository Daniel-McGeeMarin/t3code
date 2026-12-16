import {
  EnvironmentId,
  FactoryRosterSettings,
  FocusTask,
  TaskDomain,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Operations from "./Operations.ts";
import { compact, FactoryError, invalid } from "./ThreadLedger.ts";

const isFactoryError = Schema.is(FactoryError);
const taskId = Schema.NonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/));
export const LineupInput = Schema.Struct({
  action: Schema.Literals([
    "read",
    "add",
    "remove",
    "replace",
    "pin_queue",
    "unpin_queue",
    "resize",
  ]),
  key: Schema.optionalKey(
    Schema.String.check(Schema.isPattern(/^(node:[\w-]+|thread:[^\s]+:[^\s]+)$/)),
  ),
  taskId: Schema.optionalKey(taskId),
  threadId: Schema.optionalKey(ThreadId),
  removeTaskId: Schema.optionalKey(taskId),
  removeThreadId: Schema.optionalKey(ThreadId),
  addTaskId: Schema.optionalKey(taskId),
  addThreadId: Schema.optionalKey(ThreadId),
  size: Schema.optionalKey(FactoryRosterSettings.fields.size),
});

export const TaskInput = Schema.Struct({
  action: Schema.Literals([
    "list",
    "adopt_subtasks",
    "create_subtask",
    "complete",
    "link",
    "park",
    "unpark",
  ]),
  taskId: Schema.optionalKey(taskId),
  parentTaskId: Schema.optionalKey(taskId),
  childTaskIds: Schema.optionalKey(Schema.Array(taskId)),
  threadId: Schema.optionalKey(ThreadId),
  environmentId: Schema.optionalKey(EnvironmentId),
  includeParked: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(TrimmedNonEmptyString),
  domain: Schema.optionalKey(TaskDomain),
  title: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(300))),
  description: Schema.optionalKey(Schema.String),
  priority: Schema.optionalKey(Schema.Literals(["p0", "p1", "p2", "p3"])),
  mode: Schema.optionalKey(FocusTask.fields.mode),
  project: Schema.optionalKey(TrimmedNonEmptyString),
  summary: Schema.optionalKey(TrimmedNonEmptyString),
  reportBody: Schema.optionalKey(TrimmedNonEmptyString),
  unlockFromLineup: Schema.optionalKey(Schema.Boolean),
  addToLineup: Schema.optionalKey(Schema.Boolean),
});

const rosterKeyLimit = 200;
const without = (keys: readonly string[], key: string) => keys.filter((k) => k !== key);
const bench = (keys: readonly string[], key: string) =>
  [...without(keys, key), key].slice(-rosterKeyLimit);
const nodeKey = (id: string) => "node:" + id;

function resize(roster: FactoryRosterSettings, size: number): FactoryRosterSettings {
  if (size >= roster.size) return { ...roster, size };
  return {
    ...roster,
    size,
    locked: roster.locked.slice(0, size),
    benched: roster.locked.slice(size).reduce(bench, roster.benched),
    emptySlots: Math.max(0, roster.emptySlots - (roster.size - size)),
  };
}

function changeRoster(
  roster: FactoryRosterSettings,
  action: Exclude<(typeof LineupInput.Type)["action"], "read" | "resize">,
  key: string,
  oldKey?: string,
): FactoryRosterSettings {
  const { locked, benched, queuePinned = [], emptySlots } = roster;
  switch (action) {
    case "pin_queue":
      return {
        ...roster,
        queuePinned: [key, ...without(queuePinned, key)].slice(0, rosterKeyLimit),
      };
    case "unpin_queue":
      return { ...roster, queuePinned: without(queuePinned, key) };
    case "remove":
      return {
        ...roster,
        locked: without(locked, key),
        benched: bench(benched, key),
        emptySlots: benched.includes(key) ? emptySlots : Math.min(roster.size, emptySlots + 1),
      };
    case "replace":
    case "add": {
      const replacing = oldKey !== undefined && oldKey !== key;
      // Auto-filled members have no lock. Benching one keeps it out of the next deal.
      const next = replacing
        ? without(locked, key).map((k) => (k === oldKey ? key : k))
        : [...locked];
      if (!next.includes(key)) next.push(key);
      return {
        ...roster,
        locked: next,
        benched: without(replacing ? bench(benched, oldKey) : benched, key),
        queuePinned: without(queuePinned, key),
        emptySlots: replacing || locked.includes(key) ? emptySlots : Math.max(0, emptySlots - 1),
      };
    }
  }
}

function describe(factoryRoster: FactoryRosterSettings) {
  const { locked, queuePinned = [], size } = factoryRoster;
  return {
    factoryRoster,
    summary: `Lineup size ${size}. Locked: ${locked.join(", ") || "none"}. Queue pinned: ${queuePinned.join(", ") || "none"}.`,
  };
}

// ServerSettings serializes writes. Keep the read and transform in the same critical section
// across callers too, including the older whole-roster preferences tool.
export const withRosterLock = Semaphore.makeUnsafe(1).withPermits(1);

export const make = Effect.gen(function* () {
  const ops = yield* Operations.make;
  const settings = yield* ServerSettingsService;
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const resolve = Effect.fn("Factory.resolveKey")(function* (
    id?: string,
    thread?: ThreadId,
    key?: string,
  ) {
    if (id) return nodeKey(id);
    if (key) return key;
    if (!thread) return yield* invalid("Specify a task, thread or roster key.");
    const link = (yield* ops.taskLinks).find(
      (l) => l.threadId === thread && (!l.environmentId || l.environmentId === environmentId),
    );
    return link ? nodeKey(link.nodeId) : `thread:${environmentId}:${thread}`;
  });
  const update = Effect.fn("Factory.updateRoster")(function* (
    change: (current: FactoryRosterSettings) => FactoryRosterSettings,
  ) {
    const current = (yield* settings.getSettings).factoryRoster;
    const next = change(current);
    if (next === current) return describe(current);
    if (next.locked.length > next.size && next.locked.length > current.locked.length)
      return yield* invalid("All lineup slots are locked. Replace a member or resize the lineup.");
    return describe((yield* settings.updateSettings({ factoryRoster: next })).factoryRoster);
  });
  const lineup = Effect.fn("Factory.lineup")(function* (
    caller: ThreadId,
    input: typeof LineupInput.Type,
  ) {
    const { action, size } = input;
    if (action === "read") return describe((yield* settings.getSettings).factoryRoster);
    if (action === "resize") {
      if (size === undefined) return yield* invalid("Resize requires size.");
      return yield* update((roster) => resize(roster, size));
    }
    if (action === "replace") {
      const key = yield* resolve(input.addTaskId, input.addThreadId);
      const oldKey = yield* resolve(input.removeTaskId, input.removeThreadId ?? caller);
      return yield* update((roster) => changeRoster(roster, action, key, oldKey));
    }
    const key = yield* resolve(
      input.taskId,
      input.threadId ?? (action === "remove" ? caller : undefined),
      input.key,
    );
    return yield* update((roster) => changeRoster(roster, action, key));
  }, withRosterLock);
  const task = Effect.fn("Factory.task")(function* (
    caller: ThreadId,
    input: typeof TaskInput.Type,
  ) {
    const { action, taskId: nodeId, parentTaskId, domain, status } = input;
    if (input.environmentId && input.environmentId !== environmentId)
      return yield* invalid("Run this tool on the thread’s own server.");
    if (action === "list") {
      const graph = yield* ops.graph(input.includeParked ?? false);
      return {
        tasks: [...graph.nodes, ...graph.completedNodes]
          .filter(
            (t) =>
              (!domain || domain === t.domain) &&
              (!status || status === t.status) &&
              (!parentTaskId || parentTaskId === t.parentId),
          )
          .map((t) => ({
            taskId: t.id,
            title: t.title,
            domain: t.domain,
            status: t.status,
            triageState: t.triageState,
            priority: t.effectivePriority,
            mode: t.mode,
            project: t.project,
            parentTaskId: t.parentId,
            threadId: t.threadId,
            environmentId: t.environmentId,
          })),
      };
    }
    if (action === "adopt_subtasks") {
      const children = [...new Set(input.childTaskIds)];
      if (!parentTaskId || !children.length || children.includes(parentTaskId))
        return yield* invalid("Provide parentTaskId and distinct childTaskIds.");
      for (const child of children) {
        yield* ops
          .graphAction({
            environmentId,
            action: "link",
            nodeId: child,
            edgeKind: "parent",
            targetNodeId: parentTaskId,
            reparent: true,
          })
          .pipe(
            Effect.mapError(
              (error) =>
                new FactoryError({
                  cause: error,
                  status: isFactoryError(error) ? error.status : 503,
                  message: `Adoption stopped at ${child}. ${children.indexOf(child)} updated. ${isFactoryError(error) ? error.message : "Check-In unavailable."}`,
                }),
            ),
          );
      }
      return { parentTaskId, childTaskIds: children };
    }
    if (action === "create_subtask") {
      if (!parentTaskId || !input.title) return yield* invalid("Provide parentTaskId and title.");
      const { title, description, priority, mode, project } = input;
      const created = yield* ops.graphAction({
        environmentId,
        action: "attach_child",
        nodeId: parentTaskId,
        title,
        ...(description ? { description } : {}),
        ...(priority ? { priority } : {}),
        ...(mode ? { mode } : {}),
        ...(project ? { project } : {}),
        ...(domain ? { domain } : {}),
      });
      return { taskId: created.nodeId!, parentTaskId };
    }
    if (!nodeId) return yield* invalid("Provide taskId.");
    const target = { environmentId, nodeId };
    if (action === "complete") {
      const { summary, reportBody } = input;
      if (reportBody)
        yield* ops.graphAction({
          ...target,
          action: "submit_report",
          tier: "1m",
          summary: summary ?? compact(reportBody, 240),
          body: reportBody,
          verifiedStatus: "Not specified",
          safeToClose: false,
        });
      const complete = Effect.gen(function* () {
        yield* ops.graphAction({
          ...target,
          action: "done",
          ...(summary ? { completionNote: summary } : {}),
        });
        if (input.unlockFromLineup === false) return { taskId: nodeId, status: "done" };
        const result = yield* update((roster) =>
          roster.locked.includes(nodeKey(nodeId))
            ? { ...roster, locked: without(roster.locked, nodeKey(nodeId)) }
            : roster,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                cause,
                status: 503,
                message: "Task completed, but lineup unlock failed. Retry complete to unlock it.",
              }),
          ),
        );
        return { taskId: nodeId, status: "done", ...result };
      });
      return yield* withRosterLock(Effect.uninterruptible(complete));
    }
    if (action === "link") {
      const threadId = input.threadId ?? caller;
      yield* ops.graphAction({ ...target, action: "link_thread", threadId });
      const result = input.addToLineup
        ? yield* withRosterLock(
            update((roster) => {
              const threadKey = `thread:${environmentId}:${threadId}`;
              return roster.locked.includes(threadKey)
                ? changeRoster(roster, "replace", nodeKey(nodeId), threadKey)
                : changeRoster(roster, "add", nodeKey(nodeId));
            }),
          ).pipe(
            Effect.mapError(
              (cause) =>
                new FactoryError({
                  cause,
                  status: 409,
                  message:
                    "Thread linked, but the lineup could not be updated. Check the roster and add the task.",
                }),
            ),
          )
        : {};
      return { taskId: nodeId, threadId, environmentId, ...result };
    }
    yield* ops.graphAction({ ...target, action });
    return { taskId: nodeId, triageState: action === "park" ? "parked" : "placed" };
  });
  return { lineup, task };
});
