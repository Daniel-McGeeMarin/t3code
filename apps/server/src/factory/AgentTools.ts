import {
  CommandId,
  EnvironmentId,
  FactoryRosterSettings,
  FocusTask,
  TaskDomain,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  addToRoster,
  pinToQueueTop,
  removeFromRoster,
  resolveRosterLocks,
  rosterAliases,
  taskRosterKey as nodeKey,
  threadLockKey,
  setRosterSize,
  unpinFromQueue,
} from "@t3tools/shared/factoryRoster";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Operations from "./Operations.ts";
import { compact, FactoryError, invalid, nowIso } from "./ThreadLedger.ts";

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

function changeRoster(
  roster: FactoryRosterSettings,
  action: Exclude<(typeof LineupInput.Type)["action"], "read" | "resize">,
  key: string,
  oldKey?: string,
): FactoryRosterSettings | string {
  switch (action) {
    case "pin_queue":
      return pinToQueueTop(roster, key);
    case "unpin_queue":
      return unpinFromQueue(roster, key);
    case "remove":
      return removeFromRoster(roster, key);
    case "replace": {
      if (!oldKey || !roster.locked.includes(oldKey))
        return "The member to replace is not in the lineup.";
      if (key === oldKey) return roster;
      const removed = removeFromRoster(roster, oldKey);
      if (removed.locked.includes(key)) return removed;
      const added = addToRoster(removed, key);
      return { ...added, locked: roster.locked.map((k) => (k === oldKey ? key : k)) };
    }
    case "add":
      if (!roster.locked.includes(key) && roster.locked.length >= roster.size)
        return "All lineup slots are locked. Replace a member or resize the lineup.";
      return addToRoster(roster, key);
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
  const threads = yield* ThreadManagementService;
  const linkedTaskId = (thread: ThreadId) =>
    ops.taskLinks.pipe(
      Effect.map(
        (links) =>
          links.find(
            (link) =>
              link.threadId === thread &&
              (!link.environmentId || link.environmentId === environmentId),
          )?.nodeId,
      ),
    );
  const update = Effect.fn("Factory.updateRoster")(function* (
    change: (current: FactoryRosterSettings) => FactoryRosterSettings | string,
    saved?: FactoryRosterSettings,
  ) {
    const current = saved ?? (yield* settings.getSettings).factoryRoster;
    const next = change(current);
    if (typeof next === "string") return yield* invalid(next);
    if (next === current) return describe(current);
    return describe((yield* settings.updateSettings({ factoryRoster: next })).factoryRoster);
  });
  const lineup = Effect.fn("Factory.lineup")(function* (
    caller: ThreadId,
    input: typeof LineupInput.Type,
  ) {
    const { action, size } = input;
    const saved = (yield* settings.getSettings).factoryRoster;
    const rawKey = (id?: string, thread?: ThreadId, key?: string) =>
      id ? nodeKey(id) : (key ?? (thread && threadLockKey(environmentId, thread)));
    const key =
      action === "replace"
        ? rawKey(input.addTaskId, input.addThreadId)
        : rawKey(
            input.taskId,
            input.threadId ?? (action === "remove" ? caller : undefined),
            input.key,
          );
    const oldKey =
      action === "replace" ? rawKey(input.removeTaskId, input.removeThreadId ?? caller) : undefined;
    const needsLinks = [key, oldKey, ...saved.locked].some((value) => value?.startsWith("thread:"));
    // Reading settings still works offline. Mutations need the mapping before touching a thread lock.
    const links = !needsLinks
      ? []
      : action === "read"
        ? yield* ops.taskLinks.pipe(Effect.orElseSucceed(() => []))
        : yield* ops.taskLinks;
    const aliases = rosterAliases([{ environmentId, taskLinks: links }]);
    const roster = resolveRosterLocks(saved, aliases);
    if (action === "read") return describe(roster);
    if (action === "resize") {
      if (size === undefined) return yield* invalid("Resize requires size.");
      return yield* update(() => setRosterSize(roster, size), saved);
    }
    if (!key) return yield* invalid("Specify a task, thread or roster key.");
    return yield* update(
      () =>
        changeRoster(
          roster,
          action,
          aliases.get(key) ?? key,
          oldKey && (aliases.get(oldKey) ?? oldKey),
        ),
      saved,
    );
  }, withRosterLock);
  const task = Effect.fn("Factory.task")(function* (
    caller: ThreadId,
    input: typeof TaskInput.Type,
  ) {
    const { action, parentTaskId, domain, status } = input;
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
    const nodeId =
      input.taskId ?? (action === "complete" ? yield* linkedTaskId(caller) : undefined);
    if (!nodeId)
      return yield* invalid(
        action === "complete"
          ? "Specify taskId or run from a task-linked thread."
          : "Provide taskId.",
      );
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
        const settle = Effect.gen(function* () {
          yield* threads.settleThread({
            commandId: CommandId.make(`factory:complete:${nodeId}:${caller}:${yield* nowIso}`),
            threadId: caller,
            byOwnAgent: true,
          });
        }).pipe(Effect.ignoreCause({ log: true }));
        const unlock =
          input.unlockFromLineup === false
            ? Effect.succeed({})
            : update((roster) => {
                const locked = roster.locked.filter(
                  (key) => key !== nodeKey(nodeId) && key !== threadLockKey(environmentId, caller),
                );
                return locked.length === roster.locked.length ? roster : { ...roster, locked };
              }).pipe(
                Effect.mapError(
                  (cause) =>
                    new FactoryError({
                      cause,
                      status: 503,
                      message:
                        "Task completed, but lineup unlock failed. Retry complete to unlock it.",
                    }),
                ),
              );
        const result = yield* unlock.pipe(Effect.ensuring(settle));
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
              const threadKey = threadLockKey(environmentId, threadId);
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
