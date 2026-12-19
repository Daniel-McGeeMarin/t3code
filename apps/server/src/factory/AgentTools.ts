import { FactoryAuthority, proof, type Authority } from "./FactoryAuthority.ts";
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
  rosterAliases,
  taskRosterKey as nodeKey,
  threadLockKey,
  setRosterSize,
  unpinFromQueue,
} from "@t3tools/shared/factoryRoster";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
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
    "already_fixed",
    "close_no_change",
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
  q: Schema.optionalKey(Schema.String),
  cursor: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  status: Schema.optionalKey(TrimmedNonEmptyString),
  domain: Schema.optionalKey(TaskDomain),
  title: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(300))),
  description: Schema.optionalKey(Schema.String),
  brief: Schema.optionalKey(TrimmedNonEmptyString),
  acceptance: Schema.optionalKey(TrimmedNonEmptyString),
  autonomy: Schema.optionalKey(Schema.Literals(["auto", "human", "unclassified"])),
  lane: Schema.optionalKey(Schema.Literals(["repair", "product", "hardening"])),
  source_key: Schema.optionalKey(TrimmedNonEmptyString),
  intent_id: Schema.optionalKey(TrimmedNonEmptyString),
  prNumber: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  pr_number: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  pr_url: Schema.optionalKey(TrimmedNonEmptyString),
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

export const leasedTask = Effect.fn("Factory.leasedTask")(function* (
  factory: Authority,
  settleThread: ThreadManagementService["Service"]["settleThread"],
  caller: ThreadId,
  input: typeof TaskInput.Type,
) {
  const { action, parentTaskId } = input;
  if (
    action === "complete" ||
    action === "already_fixed" ||
    action === "close_no_change" ||
    action === "create_subtask"
  ) {
    const binding = yield* factory.binding(caller);
    if (binding) {
      const taskId = binding.factory_task_id;
      if (action !== "create_subtask") {
        if (input.taskId && input.taskId !== taskId)
          return yield* invalid("Complete only this lease's task.");
        let result;
        if (action === "close_no_change") {
          if (!input.summary) return yield* invalid("Provide a summary of the evidence.");
          result = yield* factory.closeNoChange(binding, { summary: input.summary });
        } else if (action === "already_fixed") {
          const { prNumber, summary } = input;
          if (!prNumber || !summary) return yield* invalid("Provide prNumber and summary.");
          const receipt = yield* factory.alreadyFixed(binding, { prNumber, summary });
          result = {
            ok: true,
            prNumber: receipt.pr_number,
            prUrl: receipt.pr_url,
            mergedSha: receipt.merged_sha,
          };
        } else {
          const receipt = yield* factory.complete(binding, input);
          result = { taskId, status: receipt.state };
        }
        yield* settleThread({
          commandId: CommandId.make("factory:shipped:" + binding.lease_id),
          threadId: caller,
          byOwnAgent: true,
        }).pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                cause,
                status: 503,
                message: `Task accepted. Retry ${action} to settle the thread.`,
              }),
          ),
        );
        return result;
      }
      if ((parentTaskId && parentTaskId !== taskId) || !input.title || !input.source_key)
        return yield* invalid("Use this lease's parent, a title and a stable source_key.");
      yield* factory.requireOwned(binding);
      const child = yield* factory.client.subtask(taskId, {
        proof: proof(binding),
        source_kind: "t3",
        source_key: input.source_key,
        created_by: factory.actor,
        title: input.title,
        ...(input.brief ? { brief: input.brief } : {}),
        ...(input.acceptance ? { acceptance: input.acceptance } : {}),
        ...(input.autonomy ? { autonomy: input.autonomy } : {}),
        ...(input.lane ? { lane: input.lane } : {}),
        ...(input.priority ? { priority: input.priority } : {}),
        ...(input.project ? { project: input.project } : {}),
      });
      return { taskId: child.id, parentTaskId: taskId };
    }
  }
  return undefined;
});

export const make = Effect.gen(function* () {
  const factory = yield* FactoryAuthority;
  const ops = yield* Operations.make;
  const environmentId = yield* (yield* ServerEnvironmentIdentity).getEnvironmentId;
  const threads = yield* ThreadManagementService;
  const update = (change: (current: FactoryRosterSettings) => FactoryRosterSettings | string) =>
    ops.lineup(change).pipe(Effect.map(describe));
  const lineup = Effect.fn("Factory.lineup")(function* (
    caller: ThreadId,
    input: typeof LineupInput.Type,
  ) {
    const { action, size } = input;
    if (action === "read") return describe(yield* ops.lineup(undefined));
    if (action === "resize") {
      if (size === undefined) return yield* invalid("Resize requires size.");
      return yield* update((current) => setRosterSize(current, size));
    }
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
    const needsLinks = [key, oldKey].some((value) => value?.startsWith("thread:"));
    const aliases = rosterAliases([
      { environmentId, taskLinks: needsLinks ? yield* ops.taskLinks : [] },
    ]);
    if (!key) return yield* invalid("Specify a task, thread or roster key.");
    return yield* update((current) =>
      changeRoster(
        current,
        action,
        aliases.get(key) ?? key,
        oldKey && (aliases.get(oldKey) ?? oldKey),
      ),
    );
  });
  const task = Effect.fn("Factory.task")(function* (
    caller: ThreadId,
    input: typeof TaskInput.Type,
  ) {
    const { action, parentTaskId, domain, status } = input;
    if (input.environmentId && input.environmentId !== environmentId)
      return yield* invalid("Run this tool on the thread’s own server.");
    if (factory) {
      const result = yield* leasedTask(factory, threads.settleThread, caller, input);
      if (result) return result;
    }
    if (action === "already_fixed" || action === "close_no_change")
      return yield* invalid(`${action} requires this thread’s Factory lease.`);
    if (action === "list") {
      const page = yield* ops.searchTasks({
        environmentId,
        status: status === "done" || status === "parked" || status === "open" ? status : "all",
        ...(domain ? { domain } : {}),
        ...(input.q ? { q: input.q } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit ?? 50,
      });
      return {
        nextCursor: page.nextCursor,
        tasks: page.items
          .filter(
            (t) =>
              (!domain || domain === t.domain) &&
              (input.includeParked || status === "parked" || t.triageState !== "parked") &&
              (!status || ["open", "all", "parked"].includes(status) || status === t.status) &&
              (!parentTaskId || parentTaskId === t.parentId),
          )
          .map((t) => ({
            taskId: t.id,
            title: t.title,
            threadTitle: t.threadTitle ?? null,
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
      const { title, priority, mode, project } = input;
      const description = input.brief ?? input.description;
      const created = yield* ops.graphAction({
        environmentId,
        primaryCaller: caller,
        action: "attach_child",
        nodeId: parentTaskId,
        title,
        ...(description ? { description } : {}),
        ...(input.acceptance ? { acceptance: input.acceptance } : {}),
        ...(factory
          ? {
              intakeFields: {
                ...(input.source_key ? { source_key: input.source_key } : {}),
                ...(input.lane ? { lane: input.lane } : {}),
                ...(input.autonomy ? { autonomy: input.autonomy } : {}),
              },
            }
          : {}),
        ...(priority ? { priority } : {}),
        ...(mode ? { mode } : {}),
        ...(project ? { project } : {}),
        ...(domain ? { domain } : {}),
      });
      return { taskId: created.nodeId!, parentTaskId };
    }
    const nodeId =
      input.taskId ?? (action === "complete" ? yield* ops.linkedTaskId(caller) : undefined);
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
          primaryCaller: caller,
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
          primaryCaller: caller,
          ...(summary ? { completionNote: summary } : {}),
        });
        const settle = Effect.gen(function* () {
          yield* threads.settleThread({
            commandId: CommandId.make(`factory:complete:${nodeId}:${caller}:${yield* nowIso}`),
            threadId: caller,
            byOwnAgent: true,
          });
        }).pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                status: 503,
                cause,
                message:
                  "Task completed, but the chat could not settle. Retry completion to finish.",
              }),
          ),
        );
        const unlock =
          !factory || input.unlockFromLineup === false
            ? Effect.succeed({})
            : update((roster) => {
                const remove = (key: string) =>
                  key !== nodeKey(nodeId) && key !== threadLockKey(environmentId, caller);
                const locked = roster.locked.filter(remove);
                return {
                  ...roster,
                  locked,
                  queuePinned: (roster.queuePinned ?? []).filter(remove),
                };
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
        const result = yield* unlock;
        yield* settle;
        return { taskId: nodeId, status: "done", ...result };
      });
      return yield* Effect.uninterruptible(complete);
    }
    if (action === "link") {
      const threadId = input.threadId ?? caller;
      if (input.addToLineup && !factory) return yield* invalid("Factory is unavailable.");
      let origin;
      if (factory) {
        const remote = yield* factory.client.task(nodeId);
        if (remote.origin.kind === "legacy") {
          const linked = yield* factory.client.setOrigin(nodeId, {
            expected_revision: remote.revision,
            origin: { kind: "chat", thread_id: threadId, environment_id: environmentId },
          });
          origin = linked.origin;
        } else {
          origin = remote.origin;
        }
      }
      yield* ops.graphAction({ ...target, action: "link_thread", threadId });
      const result = input.addToLineup
        ? yield* update((roster) => changeRoster(roster, "add", nodeKey(nodeId))).pipe(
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
      return { taskId: nodeId, threadId, environmentId, ...(origin ? { origin } : {}), ...result };
    }
    yield* ops.graphAction({ ...target, action });
    return { taskId: nodeId, triageState: action === "park" ? "parked" : "placed" };
  });
  return { lineup, task };
});
