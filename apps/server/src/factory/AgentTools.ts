import {
  FactoryAuthority,
  isReviewEnding,
  leaseProof,
  readClaim,
  refuseReviewer,
} from "./FactoryAuthority.ts";
import { FactoryRosterSettings } from "@t3tools/contracts/settings";
import {
  FactoryExecutionGrant,
  FactoryRequestedPauseKind,
  FactoryTaskState,
  FactoryTurnRole,
  FactoryWaitFor,
} from "@t3tools/contracts/factory";
import { CommandId, ThreadId, TrimmedNonEmptyString as text } from "@t3tools/contracts/baseSchemas";
import { cleanEmergencyTitle } from "@t3tools/shared/emergencyTitle";
import * as SecureRandom from "effect/crypto/SecureRandom";
import {
  addToRoster,
  pinToQueueTop,
  removeFromRoster,
  taskRosterKey,
  setRosterSize,
  unpinFromQueue,
} from "@t3tools/shared/factoryRoster";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { taskWait, type TurnEnd } from "./FactoryClient.ts";
import { digest } from "./BoardProjection.ts";
import * as Operations from "./Operations.ts";
import { FactoryError, humanMessage, invalid } from "./ThreadLedger.ts";
import { isFactoryManagerThread, isLiveOperatorChat } from "./FactoryManagerPrompt.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";

import { healthyChain } from "./FactoryProviderRecovery.ts";

const optional = Schema.optionalKey;
export const AgentsInput = Schema.Struct({
  action: Schema.Literals(["read", "resolve"]),
  role: optional(text),
});
const taskId = text.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/));
const priority = Schema.Literals(["p0", "p1", "p2", "p3"]);
const starter = Schema.NullOr(Schema.Literals(["execute", "plan", "emergency", "review"]));
const json = Schema.Record(Schema.String, Schema.Json);
const strings = Schema.mutable(Schema.Array(text));
const waitFor = Schema.Struct({
  target: FactoryWaitFor.fields.target,
  deadline_hours: optional(Schema.Number),
  after_wait_items: optional(strings),
  after_wait_role: optional(FactoryTurnRole),
});
const phase = { emergency_phase: optional(Schema.Literals(["contained", "non_fire"])) };
const report = { ...phase, reason: optional(text), evidence: optional(strings) };
const reviewFinding = Schema.Struct({
  file: text,
  line: Schema.Int.check(Schema.isGreaterThan(0)),
  repro: text,
  fix_plan: text,
  severity: optional(Schema.Literals(["p0", "p1", "regression"])),
  root_cause: optional(text),
  evidence: optional(text),
  root_cause_class: optional(text),
  versus_base: optional(Schema.Literals(["introduced", "worsened", "preexisting"])),
  disposition: optional(Schema.Literals(["block_merge", "block_enablement", "note"])),
});
const review = { reviewed_head_sha: optional(text), reason: optional(text) };
export const TurnEndInput = Schema.Union([
  Schema.Struct({
    ending: Schema.Literal("done"),
    ...report,
    outcome: optional(
      Schema.Literals([
        "merged",
        "completed",
        "no_change",
        "false_positive",
        "duplicate_of",
        "already_fixed",
        "error",
        "cancelled",
      ]),
    ),
    duplicate_of: optional(taskId),
    head_sha: optional(text),
  }),
  Schema.Struct({
    ending: Schema.Literal("ship"),
    ...report,
    pr_url: optional(text),
    pr_number: optional(Schema.Int.check(Schema.isGreaterThan(0))),
    repo: optional(text),
    intent_id: optional(text),
    head_sha: optional(text),
    wait_for: optional(waitFor),
    follow_up_task_id: optional(taskId),
  }).check(
    Schema.makeFilter(
      (input) => !!(input.pr_url || input.pr_number) || "Ship requires pr_url or pr_number.",
    ),
  ),
  Schema.Struct({
    ending: Schema.Literal("wait"),
    ...report,
    wait_on_tasks: Schema.NonEmptyArray(taskId),
  }),
  Schema.Struct({
    ending: Schema.Literal("handoff"),
    ...phase,
    next_role: FactoryTurnRole,
    brief: text,
    model_hint: optional(text),
    reuse_thread: optional(Schema.Boolean),
    reuse_thread_role: optional(text),
  }),
  Schema.Struct({
    ending: Schema.Literal("approve"),
    ...review,
    summary: optional(text),
    follow_up_notes: optional(strings),
    finding: optional(reviewFinding),
    findings: optional(Schema.NonEmptyArray(reviewFinding)),
    evidence: optional(strings),
  }).check(
    Schema.makeFilter(
      (input) =>
        [...(input.finding ? [input.finding] : []), ...(input.findings ?? [])].every(
          (item) => item.disposition === "note" || item.disposition === "block_enablement",
        ) ||
        'Approve cannot carry blocking findings; set disposition to "note" or "block_enablement".',
    ),
  ),
  Schema.Struct({
    ending: Schema.Literal("repair"),
    ...review,
    summary: optional(text),
    finding: optional(reviewFinding),
    findings: optional(Schema.NonEmptyArray(reviewFinding)),
    extend_review_round: optional(Schema.Boolean),
    extension_reason: optional(text),
    review_extension_reason: optional(text),
  }).check(
    Schema.makeFilter(
      (input) => !!(input.finding || input.findings) || "Repair requires a finding or findings.",
    ),
    Schema.makeFilter(
      (input) =>
        input.extension_reason === undefined ||
        input.review_extension_reason === undefined ||
        input.extension_reason === input.review_extension_reason ||
        "Conflicting review extension reasons.",
    ),
    Schema.makeFilter(
      (input) =>
        input.extend_review_round !== true ||
        !!(input.extension_reason ?? input.review_extension_reason) ||
        "extend_review_round requires extension_reason or review_extension_reason.",
    ),
  ),
  Schema.Struct({
    ending: Schema.Literal("redesign"),
    ...review,
    structural_smell: text,
    smell_evidence: text,
    summary: optional(text),
    evidence: optional(strings),
  }),
  Schema.Struct({
    ending: Schema.Literal("escalate_human"),
    ...review,
    escalation_category: Schema.Literals([
      "founder_policy",
      "irreversible_migration",
      "product_call",
    ]),
    question: text,
    options: optional(strings),
    recommended: optional(text),
    evidence: optional(strings),
  }),
  Schema.Struct({
    ending: Schema.Literal("sleep"),
    ...phase,
    sleep_until: optional(text),
    duration_seconds: optional(Schema.Int),
    reason: optional(text),
  }),
  Schema.Struct({
    ending: Schema.Literal("needs_human"),
    ...phase,
    question: text,
    options: optional(strings),
    recommended: optional(text),
    pause_kind: FactoryRequestedPauseKind,
    what_broke: optional(text),
    mess_summary: optional(text),
    blast_radius: optional(text),
  }).check(
    Schema.makeFilter(
      (input) =>
        input.pause_kind !== "mess_report" ||
        (Boolean(input.what_broke || input.mess_summary) && Boolean(input.blast_radius)) ||
        "A mess_report requires what_broke or mess_summary, and blast_radius.",
    ),
  ),
]);

function turnEnding(input: typeof TurnEndInput.Type): TurnEnd {
  if (input.ending !== "repair") return input;
  const { review_extension_reason, ...repair } = input;
  // Factory ignores a reason without the flag, so giving one asks for the round.
  const extension_reason = input.extension_reason ?? review_extension_reason;
  return extension_reason === undefined
    ? repair
    : { ...repair, extend_review_round: input.extend_review_round ?? true, extension_reason };
}

export const DigestInput = Schema.Struct({
  window_hours: optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 168 }))),
});
export const TaskListInput = Schema.Struct({
  q: optional(text),
  state: optional(FactoryTaskState),
  emergency: optional(Schema.Boolean),
  repo: optional(text),
  limit: optional(Schema.Int),
  cursor: optional(text),
  include_telemetry: optional(Schema.Boolean),
});
export const TaskInspectInput = Schema.Struct({
  taskId,
  detail: optional(Schema.Literals(["summary", "full"])),
});
export const TaskEditInput = Schema.Struct({
  taskId,
  ...phase,
  expected_revision: optional(Schema.Int),
  title: optional(text),
  brief: optional(text),
  acceptance: optional(text),
  autonomy: optional(Schema.Literals(["auto", "human", "unclassified"])),
  lane: optional(Schema.Literals(["repair", "product", "hardening"])),
  priority: optional(priority),
  project: optional(Schema.NullOr(text)),
  repo: optional(Schema.NullOr(text)),
  landmark: optional(Schema.NullOr(text)),
  wait_for: optional(Schema.NullOr(waitFor)),
  starter_turn: optional(starter),
  auto_start: optional(Schema.Boolean),
  execution_grant: optional(FactoryExecutionGrant),
  depends_on: optional(Schema.Array(taskId)),
}).check(
  Schema.makeFilter((input) => {
    if (input.depends_on === undefined) return true;
    if (input.depends_on.includes(input.taskId)) return "A task cannot depend on itself.";
    const otherFields = Object.keys(input).filter(
      (key) => key !== "taskId" && key !== "expected_revision" && key !== "depends_on",
    );
    return (
      otherFields.length === 0 ||
      "Edit depends_on in its own call (without other patch fields) so dependency updates stay atomic."
    );
  }),
);
export const ReparentDependenciesInput = Schema.Struct({
  fromTaskId: taskId,
  toTaskId: taskId,
}).check(
  Schema.makeFilter(
    (input) => input.fromTaskId !== input.toTaskId || "fromTaskId and toTaskId must differ.",
  ),
);
export const MergeTasksInput = Schema.Struct({
  dominantTaskId: taskId,
  absorbedTaskId: taskId,
  reason: text,
  inheritBlockers: optional(Schema.Boolean),
}).check(
  Schema.makeFilter(
    (input) =>
      input.dominantTaskId !== input.absorbedTaskId ||
      "dominantTaskId and absorbedTaskId must differ.",
  ),
);
export const TaskWakeInput = Schema.Struct({ taskId, message: text });
export const TaskReplyInput = Schema.Struct({
  taskId,
  message: text,
  selectedOption: optional(text),
  execution_grant: optional(FactoryExecutionGrant),
  reply_intent: optional(Schema.Literals(["approve", "ask", "reject"])),
});
export const TaskInterveneInput = Schema.Struct({
  taskId,
  action: Schema.Literals([
    "evict_mq",
    "evict_main",
    "reopen_turn",
    "unpause",
    "park",
    "dismiss_emergency",
  ]),
  reason: optional(text),
  brief: optional(text),
  reuse_thread: optional(Schema.Boolean),
  dismissed: optional(Schema.Boolean),
  expected_revision: optional(Schema.Int),
  expected_generation: optional(Schema.Int.check(Schema.isGreaterThan(0))),
}).check(
  Schema.makeFilter((input) => {
    const { action } = input;
    if (input.dismissed !== undefined && action !== "dismiss_emergency")
      return "dismissed applies only to dismiss_emergency.";
    if (input.expected_revision !== undefined && action !== "park")
      return "expected_revision applies only to park.";
    if (input.expected_generation !== undefined && action !== "dismiss_emergency")
      return "expected_generation applies only to dismiss_emergency.";
    if (action !== "park" && action !== "dismiss_emergency")
      return !!input.reason || `${action} requires a reason.`;
    return (
      (input.brief === undefined && input.reuse_thread === undefined) ||
      `${action} does not accept brief or reuse_thread.`
    );
  }),
);
export const TaskCreateInput = Schema.Struct({
  title: text,
  brief: text,
  acceptance: optional(text),
  repo: optional(text),
  priority: optional(priority),
  lane: optional(Schema.Literals(["repair", "product", "hardening"])),
  parent_emergency_task_id: optional(Schema.NullOr(taskId)),
  parentEmergencyTaskId: optional(Schema.NullOr(taskId)),
  starterTurn: optional(starter),
  starter_turn: optional(starter),
  autonomy: optional(Schema.Literals(["auto", "human"])),
  autoStart: optional(Schema.Boolean),
  auto_start: optional(Schema.Boolean),
  execution_grant: optional(FactoryExecutionGrant),
  waitFor: optional(FactoryWaitFor),
  dependsOn: optional(Schema.Array(taskId)),
  provenance: optional(json),
}).check(
  Schema.makeFilter(
    (input) =>
      input.starterTurn === undefined ||
      input.starter_turn === undefined ||
      input.starterTurn === input.starter_turn ||
      "Conflicting starter turns.",
  ),
  Schema.makeFilter(
    (input) =>
      input.parentEmergencyTaskId === undefined ||
      input.parent_emergency_task_id === undefined ||
      input.parentEmergencyTaskId === input.parent_emergency_task_id ||
      "Conflicting parent emergency tasks.",
  ),
  Schema.makeFilter(
    (input) =>
      input.autoStart === undefined ||
      input.auto_start === undefined ||
      input.autoStart === input.auto_start ||
      "Conflicting auto start values.",
  ),
  // Factory leaves an auto task unstarted when it lacks either field.
  Schema.makeFilter(
    (input) =>
      input.autonomy !== "auto" ||
      (input.autoStart ?? input.auto_start) === false ||
      !!(input.lane && input.acceptance) ||
      "An auto task requires lane and acceptance. Pass auto_start: false to file it unstarted.",
  ),
);
export const AlarmInput = Schema.Struct({
  taskId: optional(taskId),
  action: Schema.Literals(["ring_now", "cancel", "snooze"]),
  reason: text,
  minutes: optional(Schema.Int),
});
export const FounderOverrideInput = Schema.Struct({
  reason: text,
  actions: Schema.Array(json),
  approved: optional(Schema.Boolean),
});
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
  taskId: optional(taskId),
  removeTaskId: optional(taskId),
  addTaskId: optional(taskId),
  size: optional(FactoryRosterSettings.fields.size),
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

function explainDependencyError(action: string) {
  return (err: FactoryError) =>
    err.status === 422 && err.code === "constraint"
      ? new FactoryError({
          status: err.status,
          code: err.code,
          message: `${action} rejected: ${err.message} (likely a dependency cycle, self-dependency, or unknown blocker task).`,
        })
      : err;
}

function describe(factoryRoster: FactoryRosterSettings) {
  const { locked, queuePinned = [], size } = factoryRoster;
  return {
    factoryRoster,
    summary: `Lineup size ${size}. Locked: ${locked.join(", ") || "none"}. Queue pinned: ${queuePinned.join(", ") || "none"}.`,
  };
}

export const make = Effect.gen(function* () {
  const authority = yield* FactoryAuthority;
  const sql = yield* SqlClient.SqlClient;
  const ops = yield* Operations.make;
  const serverSettings = yield* ServerSettingsService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const configured = authority
    ? Effect.succeed(authority)
    : Effect.fail(invalid("Factory is unavailable."));
  const agents = Effect.fn("Factory.agents")(function* ({ role, action }: typeof AgentsInput.Type) {
    const snapshot = yield* (yield* configured).client.getAgentConfig();
    const roles = snapshot.config.roles;
    if (role && !Object.hasOwn(roles, role)) return yield* invalid("Unknown Factory role.");
    if (action === "read")
      return role
        ? { ...snapshot, config: { ...snapshot.config, roles: { [role]: roles[role]! } } }
        : snapshot;
    const resolve = (key: string) => {
      const chain = healthyChain(roles[key]!.chain, snapshot.providers);
      return { role: key, primary: chain[0] ?? null, fallbacks: chain.slice(1), chain };
    };
    return role
      ? resolve(role)
      : { roles: Object.fromEntries(Object.keys(roles).map((key) => [key, resolve(key)])) };
  });
  const writer = Effect.fn("Factory.writer")(function* (caller: ThreadId) {
    const factory = yield* configured;
    const binding = yield* factory.binding(caller);
    yield* refuseReviewer(binding, "change Factory tasks");
    if (binding) yield* factory.requireOwned(binding);
    const client = binding ? factory.client : yield* factory.operator;
    return { factory, binding, client, proof: binding ? leaseProof(binding) : {} };
  });
  const operatorOnly = Effect.fn("Factory.operatorOnly")(function* (
    caller: ThreadId,
    action = "modify task dependencies, reparent dependencies, or merge tasks",
  ) {
    const factory = yield* configured;
    if (yield* factory.binding(caller))
      return yield* new FactoryError({
        status: 403,
        code: "forbidden",
        message: `Leased turns cannot ${action}. Use an operator chat or request a founder override.`,
      });
    if (!(yield* isLiveOperatorChat(sql, caller)))
      return yield* new FactoryError({
        status: 403,
        code: "forbidden",
        message: `Only a live operator chat can ${action}. Factory threads, subagents, delegates, workflow steps, and side chats cannot use operator credentials.`,
      });
    return yield* factory.operator;
  });
  const lineup = Effect.fn("Factory.lineup")(function* (
    caller: ThreadId,
    input: typeof LineupInput.Type,
  ) {
    const { action, size } = input;
    if (action === "read") return describe(yield* ops.lineup(undefined));
    const binding = authority ? yield* authority.binding(caller) : undefined;
    yield* refuseReviewer(binding, "change the lineup");
    if (authority && binding) yield* authority.requireOwned(binding);
    if (action === "resize") {
      if (size === undefined) return yield* invalid("Resize requires size.");
      return describe(yield* ops.lineup((current) => setRosterSize(current, size)));
    }
    const id = action === "replace" ? input.addTaskId : (input.taskId ?? binding?.factory_task_id);
    if (!id) return yield* invalid("Specify a task.");
    const removed = input.removeTaskId ?? binding?.factory_task_id;
    return describe(
      yield* ops.lineup((current) =>
        changeRoster(current, action, taskRosterKey(id), removed && taskRosterKey(removed)),
      ),
    );
  });
  const endTurn = Effect.fn("Factory.turnEnd")(function* (
    caller: ThreadId,
    input: typeof TurnEndInput.Type,
  ) {
    const factory = yield* configured;
    const binding = yield* factory.binding(caller);
    if (!binding) return yield* invalid("Only a leased thread can end a turn.");
    if (!isReviewEnding(input.ending) && input.ending !== "needs_human")
      yield* refuseReviewer(binding, `end with ${input.ending}`);
    return yield* factory.endTurn(binding, turnEnding(input));
  });
  const listTasks = Effect.fn("Factory.taskList")(function* (input: typeof TaskListInput.Type) {
    return yield* (yield* configured).client.listTasks(input);
  });
  const readDigest = Effect.fn("Factory.digest")(function* (input: typeof DigestInput.Type) {
    return yield* (yield* configured).client.digest(input.window_hours);
  });
  const inspectTask = Effect.fn("Factory.taskInspect")(function* (
    input: typeof TaskInspectInput.Type,
  ) {
    return yield* (yield* configured).inspectTask(input.taskId, input.detail ?? "summary");
  });
  const editTask = Effect.fn("Factory.taskEdit")(function* (
    caller: ThreadId,
    input: typeof TaskEditInput.Type,
  ) {
    const { taskId, expected_revision, depends_on, ...patch } = input;
    if (depends_on !== undefined) {
      if (Object.keys(patch).length > 0)
        return yield* invalid(
          "Edit depends_on in its own call (without other patch fields) so dependency updates stay atomic.",
        );
      if (depends_on.includes(taskId)) return yield* invalid("A task cannot depend on itself.");
      const operator = yield* operatorOnly(caller);
      const revision =
        expected_revision ?? (yield* operator.inspectTask(taskId, "summary")).revision;
      if (!revision) return yield* invalid("Missing task revision.");
      return yield* operator
        .dependencies(taskId, {
          expected_revision: revision,
          depends_on: [...new Set(depends_on)],
        })
        .pipe(Effect.mapError(explainDependencyError("Dependency update")));
    }
    const { client, proof } =
      patch.execution_grant === "autonomous_to_done"
        ? { client: yield* operatorOnly(caller, "grant autonomous_to_done execution"), proof: {} }
        : yield* writer(caller);
    const current =
      expected_revision === undefined ? yield* client.inspectTask(taskId, "summary") : null;
    const revision = expected_revision ?? current?.revision;
    if (!revision) return yield* invalid("Missing task revision.");
    const updated = yield* client.editTask(taskId, {
      ...patch,
      expected_revision: revision,
      ...proof,
    });
    if (patch.title && updated.is_emergency === true) {
      const nextTitle = cleanEmergencyTitle(updated.title ?? patch.title);
      if (nextTitle) {
        yield* Effect.gen(function* () {
          const boundThreads = yield* sql<{ thread_id: string; title: string }>`
            SELECT DISTINCT t.thread_id, t.title
            FROM factory_leases l
            JOIN orchestration_v2_projection_threads t ON t.thread_id = l.thread_id
            WHERE l.factory_task_id = ${taskId} AND t.deleted_at IS NULL`;
          for (const row of boundThreads) {
            if (row.title === nextTitle) continue;
            yield* orchestrator
              .dispatch({
                type: "thread.metadata.update",
                threadId: ThreadId.make(row.thread_id),
                commandId: CommandId.make(`factory:title:${taskId}:${revision}:${row.thread_id}`),
                title: nextTitle,
              })
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Failed to sync emergency thread title after task edit", {
                    taskId,
                    threadId: row.thread_id,
                    cause,
                  }),
                ),
              );
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("Failed to query bound emergency threads for title sync", {
              taskId,
              cause,
            }),
          ),
        );
      }
    }
    return updated;
  });
  const reparentDependencies = Effect.fn("Factory.reparentDependencies")(function* (
    caller: ThreadId,
    { fromTaskId, toTaskId }: typeof ReparentDependenciesInput.Type,
  ) {
    const operator = yield* operatorOnly(caller);
    return yield* operator
      .reparentDependencies(fromTaskId, { to_task_id: toTaskId })
      .pipe(Effect.mapError(explainDependencyError("Reparent dependencies")));
  });
  const mergeTasks = Effect.fn("Factory.mergeTasks")(function* (
    caller: ThreadId,
    { dominantTaskId, absorbedTaskId, reason, inheritBlockers }: typeof MergeTasksInput.Type,
  ) {
    const operator = yield* operatorOnly(caller);
    return yield* operator
      .mergeTasks(dominantTaskId, {
        absorbed_task_id: absorbedTaskId,
        reason,
        ...(inheritBlockers !== undefined ? { inherit_blockers: inheritBlockers } : {}),
      })
      .pipe(Effect.mapError(explainDependencyError("Merge tasks")));
  });
  const wakeTask = Effect.fn("Factory.taskWake")(function* (
    caller: ThreadId,
    { taskId, message }: typeof TaskWakeInput.Type,
  ) {
    return yield* (yield* writer(caller)).client.wakeTask(taskId, { message });
  });
  const replyTask = Effect.fn("Factory.taskReply")(function* (
    caller: ThreadId,
    { taskId, selectedOption, ...reply }: typeof TaskReplyInput.Type,
  ) {
    const operator = yield* operatorOnly(caller, "reply to waiting_human tasks");
    return yield* operator.replyTask(taskId, {
      ...reply,
      ...(selectedOption !== undefined ? { selected_option: selectedOption } : {}),
    });
  });
  const interveneTask = Effect.fn("Factory.taskIntervene")(function* (
    caller: ThreadId,
    {
      taskId,
      action,
      reason,
      dismissed,
      expected_revision,
      expected_generation,
      ...input
    }: typeof TaskInterveneInput.Type,
  ) {
    if (action === "park") {
      const operator = yield* operatorOnly(caller, "park Factory tasks");
      const revision =
        expected_revision ?? (yield* operator.inspectTask(taskId, "summary")).revision;
      if (!revision) return yield* invalid("Missing task revision.");
      return yield* operator
        .transition(taskId, {
          expected_revision: revision,
          state: "parked",
          ...(reason ? { reason } : {}),
        })
        .pipe(Effect.ensuring(ops.clear));
    }
    if (action === "dismiss_emergency") {
      const operator = yield* operatorOnly(caller, "dismiss emergency alerts");
      if (expected_generation !== undefined) {
        const current = (yield* operator.incident(taskId)).incidents?.[0];
        if (!current || current.generation !== expected_generation)
          return yield* new FactoryError({
            status: 409,
            message: "This incident moved to a new generation. Refresh before acting.",
          });
      }
      return yield* operator
        .dismissEmergencyOperator(taskId, {
          ...(dismissed !== undefined ? { dismissed } : {}),
          ...(expected_generation !== undefined ? { expected_generation } : {}),
        })
        .pipe(Effect.ensuring(ops.clear));
    }
    if (!reason) return yield* invalid(`${action} requires a reason.`);
    const { client, proof } = yield* writer(caller);
    return yield* ops.interveneTask(client, taskId, { action, reason, ...input, ...proof });
  });
  const createTask = Effect.fn("Factory.taskCreate")(function* (
    caller: ThreadId,
    input: typeof TaskCreateInput.Type,
  ) {
    const {
      starterTurn,
      autoStart: camelAutoStart,
      auto_start: autoStart = camelAutoStart,
      waitFor,
      dependsOn,
      parent_emergency_task_id,
      parentEmergencyTaskId,
      ...task
    } = input;
    if (input.execution_grant === "autonomous_to_done") {
      yield* operatorOnly(caller, "grant autonomous_to_done execution");
    }
    const { factory, binding } = yield* writer(caller);
    const claim = binding ? yield* readClaim(binding) : undefined;
    let parent =
      parent_emergency_task_id !== undefined ? parent_emergency_task_id : parentEmergencyTaskId;
    if (parent === undefined && binding && claim) {
      if (
        claim.task?.is_emergency === true ||
        (claim.turn.role === "emergency" && claim.task?.is_emergency !== false)
      )
        parent = binding.factory_task_id;
    }
    return yield* (yield* factory.operator).createTask({
      ...task,
      source_kind: "agent",
      source_key: SecureRandom.uuidV4Unsafe(),
      created_by: factory.actor,
      ...(parent ? { parent_emergency_task_id: parent } : {}),
      ...(starterTurn !== undefined ? { starter_turn: starterTurn } : {}),
      ...(autoStart !== undefined ? { auto_start: autoStart } : {}),
      ...(dependsOn ? { depends_on: [...dependsOn] } : {}),
      ...(waitFor ? { wait_for: taskWait(waitFor) } : {}),
    });
  });
  const alarm = Effect.fn("Factory.alarm")(function* (
    caller: ThreadId,
    { taskId, ...input }: typeof AlarmInput.Type,
  ) {
    const { client, binding } = yield* writer(caller);
    const id = taskId ?? binding?.factory_task_id;
    if (!id) return yield* invalid("Specify the emergency task.");
    return yield* client.alarmAction(id, input);
  });
  const founderOverride = Effect.fn("Factory.founderOverride")(function* (
    caller: ThreadId,
    input: typeof FounderOverrideInput.Type,
  ) {
    const factory = yield* configured;
    const binding = yield* factory.binding(caller);
    yield* refuseReviewer(binding, "request a founder override");
    if (input.approved) {
      if (binding) return yield* invalid("Leased turns cannot approve overrides.");
      if (
        !(yield* isFactoryManagerThread(
          sql,
          serverSettings,
          factory.identity.environment_id,
          caller,
        ))
      ) {
        // Bind explicit approval to the exact request. Agent-generated messages cannot grant it.
        const confirmation =
          "Approve Factory override " + digest(caller, input.reason, input.actions).slice(0, 16);
        const [message] = yield* sql<{
          body: string;
        }>`SELECT json_extract(m.payload_json,'$.text') body
          FROM orchestration_v2_projection_messages m WHERE m.thread_id=${caller} AND ${humanMessage(sql)}
          ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`;
        if (message?.body?.trim() !== confirmation)
          return yield* invalid(
            `Show the operator the actions and request this exact confirmation in chat: ${confirmation}`,
          );
      }
    }
    if (binding) yield* factory.requireOwned(binding);
    const client = binding ? factory.client : yield* factory.operator;
    const proof = binding ? leaseProof(binding) : {};
    return yield* client.createFounderOverride({
      ...input,
      ...proof,
      requested_by_thread_id: caller,
      ...(binding ? { requested_by_task_id: binding.factory_task_id, approved: false } : {}),
    });
  });
  return {
    agents,
    lineup,
    endTurn,
    listTasks,
    digest: readDigest,
    inspectTask,
    editTask,
    reparentDependencies,
    mergeTasks,
    wakeTask,
    replyTask,
    interveneTask,
    createTask,
    alarm,
    founderOverride,
  };
});
