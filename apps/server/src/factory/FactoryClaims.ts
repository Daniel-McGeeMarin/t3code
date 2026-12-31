import { isCompactionCommandMessage } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { digest } from "./BoardProjection.ts";
import { readClaim, type Authority, type Binding } from "./FactoryAuthority.ts";
import type { Claim, Task, Turn } from "./FactoryClient.ts";
import { encodeJson, invalid } from "./ThreadLedger.ts";

export interface HumanChatSleepContext {
  readonly until: string | null;
  readonly reason: string | null;
}

export type HumanChatPreparation =
  | {
      readonly kind: "turn";
      readonly turn: Turn;
      readonly priorSleep?: HumanChatSleepContext;
      readonly priorWaitTasks?: readonly string[];
    }
  | {
      readonly kind: "waiting_release";
      readonly taskId: string;
      readonly prNumber: number | null;
      readonly prUrl: string | null;
    };

export const turnHeader = (
  turn: Turn,
  enrolled = false,
  priorSleep?: HumanChatSleepContext,
  priorWaitTasks: readonly string[] = [],
) => {
  const instruction = enrolled
    ? // oxlint-disable-next-line t3code/no-em-dash-copy -- Preserve the provider-only enrollment prompt.
      " — enrolled from new Factory chat. First call t3_factory_task_update to set a crisp title, priority, repo, description/brief, and acceptance criteria (and create/note dependencies as needed), then immediately proceed with the user's request."
    : "";
  const sleepParts = priorSleep
    ? [
        priorSleep.until ? `prior wake time: ${priorSleep.until}` : null,
        priorSleep.reason?.trim() ? `reason: ${priorSleep.reason.trim()}` : null,
      ].filter(Boolean)
    : [];
  const sleepNote = priorSleep
    ? ` · woken from sleep${sleepParts.length ? ` (${sleepParts.join(", ")})` : ""}. If the user only asked a status question, answer cleanly and call t3_factory_turn_end(ending="sleep"${priorSleep.until ? `, sleep_until="${priorSleep.until}"` : ""}${priorSleep.reason?.trim() ? `, reason=${JSON.stringify(priorSleep.reason.trim())}` : ""}) to resume sleeping. If the user gave a new instruction, execute it with full Factory authority.`
    : "";
  const waitNote = priorWaitTasks.length
    ? ` · interrupted wait on ${priorWaitTasks.join(", ")} (linked tasks remain running undisturbed).`
    : "";
  return `[Factory Turn ${turn.turn_seq} · ${turn.role} · task ${turn.task_id} · lease active${instruction}${sleepNote}${waitNote}]`;
};

export const humanChatHeader = (prepared: HumanChatPreparation, enrolled = false): string => {
  if (prepared.kind === "waiting_release") {
    const pr = prepared.prNumber ? ` (PR #${prepared.prNumber})` : "";
    return `[Factory context · task ${prepared.taskId}${pr} · shipping in progress (no lease taken; live release pipeline stays active). Answer the user's question concisely without modifying, cancelling, or aborting the active release. If they want to stop the release and start a repair turn, tell them to evict the release or wait for it to finish.]`;
  }
  return turnHeader(prepared.turn, enrolled, prepared.priorSleep, prepared.priorWaitTasks);
};

export const insertClaim = Effect.fn("Factory.insertClaim")(function* (
  factory: Authority,
  sql: SqlClient.SqlClient,
  lease: Claim,
  reply?: { thread: string; messageId: string; ordinal: number },
) {
  const { identity } = factory;
  const state = reply ? "active" : "launching";
  if (
    !(Date.parse(lease.lease_expires_at) > (yield* Clock.currentTimeMillis)) ||
    !lease.lease_id ||
    !lease.task?.id ||
    !lease.task.title ||
    !Number.isSafeInteger(lease.fencing_token) ||
    lease.fencing_token < 1 ||
    lease.attempt_num < 1 ||
    !Number.isSafeInteger(lease.attempt_num) ||
    !["active", "launch_pending"].includes(lease.phase) ||
    !lease.turn?.id ||
    lease.turn.task_id !== lease.task.id ||
    !Array.isArray(lease.prior_turns) ||
    !Array.isArray(lease.disallowed_tools) ||
    lease.task.state !== "running"
  )
    return yield* invalid("Invalid Factory lease.");
  const { turns: prior_turns } = yield* factory.locateTurns(lease.task.id, lease.prior_turns);
  const targetRole = lease.reuse_thread_role ?? lease.turn.reuse_thread_role;
  const matchesRole = (role: Turn["role"]) => {
    if (!targetRole) return (role === "review") === (lease.turn.role === "review");
    if (targetRole === "execute" || targetRole === "repair" || targetRole === "builder")
      return role === "execute" || role === "repair";
    return role === targetRole;
  };
  const prior =
    lease.reuse_thread &&
    prior_turns
      .filter(
        (t) =>
          t.task_id === lease.task.id &&
          t.environment_id === identity.environment_id &&
          t.thread_id &&
          matchesRole(t.role),
      )
      .sort((a, b) => b.turn_seq - a.turn_seq)[0];
  const thread = reply?.thread ?? ((prior && prior.thread_id) || "factory-turn-" + lease.turn.id);
  // Reclaiming the same turn after a provider failure also needs a new message.
  // Persist the launch mode and bookmark before dispatch so replay uses the same command.
  const [existing] = yield* sql<{ ordinal: number; cursor: string }>`
      SELECT coalesce((SELECT max(ordinal) FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id),0) ordinal,
        coalesce((SELECT max(updated_at || ':' || turn_item_id) FROM orchestration_v2_projection_turn_items
          WHERE thread_id=t.thread_id AND type IN ('command_execution','dynamic_tool','file_change')
            AND status IN ('completed','failed')),'') cursor
      FROM orchestration_v2_projection_threads t WHERE t.thread_id=${thread} AND t.deleted_at IS NULL`;
  const stored = {
    ...lease,
    disallowed_tools:
      lease.shipping_allowed === false && !lease.disallowed_tools.includes("ship")
        ? [...lease.disallowed_tools, "ship"]
        : lease.disallowed_tools,
    prior_turns,
    ...(reply
      ? { previousRunOrdinal: reply.ordinal - 1 }
      : prior || existing
        ? { previousRunOrdinal: existing?.ordinal ?? 0 }
        : {}),
    turn: {
      ...lease.turn,
      thread_id: thread,
      environment_id: identity.environment_id,
      thread_bookmark_msg_id:
        reply?.messageId ?? `factory:turn:${lease.turn.id}:${lease.attempt_num}`,
    },
  };
  const [binding] =
    yield* sql<Binding>`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,
          fencing_token,attempt_num,autonomy,branch_name,lease_json,cursor,state) VALUES(${thread},${identity.environment_id},
          ${lease.task.id},${lease.lease_id},${lease.fencing_token},${lease.attempt_num},${lease.task.autonomy === "human" ? "human" : "auto"},
          ${lease.branch_name ?? "work/" + thread},${encodeJson(stored)},${existing?.cursor ?? ""},${state}) ON CONFLICT(lease_id) DO NOTHING
          ON CONFLICT(thread_id) DO UPDATE SET lease_id=excluded.lease_id, fencing_token=excluded.fencing_token,
            attempt_num=excluded.attempt_num, autonomy=excluded.autonomy, branch_name=excluded.branch_name,
            lease_json=excluded.lease_json, state=excluded.state, seq=0, human_resumed_ordinal=NULL, revoked_at=NULL, pending_json=NULL, cursor=excluded.cursor, diff=NULL, progress=NULL, receipt_json=NULL
          WHERE factory_leases.state IN ('stopped','shipped') AND factory_leases.factory_task_id=excluded.factory_task_id
            AND factory_leases.environment_id=excluded.environment_id AND factory_leases.attempt_num<excluded.attempt_num RETURNING *`;
  return binding ?? null;
});

export const isHumanChat = (message: {
  readonly createdBy: string;
  readonly creationSource: string;
  readonly senderThreadId?: string | null | undefined;
  readonly scheduledTaskId?: string | null | undefined;
  readonly role?: "user" | "assistant" | "system" | undefined;
  readonly text?: string | undefined;
  readonly attachments?: ReadonlyArray<unknown> | undefined;
}) =>
  message.createdBy === "user" &&
  !message.senderThreadId &&
  !message.scheduledTaskId &&
  (message.creationSource === "web" || message.creationSource === "mobile") &&
  (message.text === undefined ||
    !isCompactionCommandMessage({
      role: message.role ?? "user",
      text: message.text,
      attachments: message.attachments,
    }));

const enrollChat = Effect.fn("Factory.enrollChat")(function* (
  factory: Authority,
  sql: SqlClient.SqlClient,
  thread: string,
  message: { id: string; text: string },
  ordinal: number,
) {
  yield* factory.checkOwner;
  const operator = yield* factory.operator;
  if (!factory.connected()) return yield* invalid("Factory worker is disconnected.");
  const { environment_id, boot_generation } = factory.identity;
  const firstLine = message.text.trim().split(/[\r\n]/, 1)[0] || "New Factory chat";
  const { id, lease } = yield* operator.createChatTask({
    source_kind: "human",
    source_key: digest("chat", environment_id, thread, message.id),
    created_by: factory.actor,
    title: Array.from(firstLine).slice(0, 80).join(""),
    ...(message.text.trim() ? { brief: message.text } : {}),
    autonomy: "human",
    claim_immediately: true,
    worker_id: environment_id,
    environment_id,
    thread_id: thread,
    thread_bookmark_msg_id: message.id,
    role: "execute",
  });
  if (
    !id ||
    lease?.task?.id !== id ||
    lease.task.autonomy !== "human" ||
    lease.phase !== "active" ||
    lease.boot_generation !== boot_generation ||
    lease.shipping_allowed !== true ||
    !Array.isArray(lease.disallowed_tools) ||
    lease.disallowed_tools.includes("ship") ||
    lease.turn?.turn_seq !== 1 ||
    lease.turn.role !== "execute" ||
    lease.turn.state !== "active" ||
    lease.turn.thread_id !== thread ||
    lease.turn.environment_id !== environment_id ||
    lease.turn.thread_bookmark_msg_id !== message.id
  )
    return yield* invalid("Factory did not confirm the first turn lease.");
  yield* factory.checkOwner;
  const bound = yield* insertClaim(factory, sql, lease, { thread, messageId: message.id, ordinal });
  if (!bound) return yield* invalid("Factory could not bind the first turn lease.");
  yield* factory.client.boardChanged.open;
  return lease.turn;
});

const IDLE_CONTINUABLE_STATES = new Set(["waiting_human", "sleeping", "done", "parked", "ready"]);

const waitTaskIds = (waitFor: Task["wait_for"]): readonly string[] =>
  waitFor && "task_ids" in waitFor && Array.isArray(waitFor.task_ids)
    ? waitFor.task_ids.filter((id) => typeof id === "string" && id.length > 0)
    : [];

const isTaskWait = (waitFor: Task["wait_for"]) =>
  Boolean(waitFor && "kind" in waitFor && waitFor.kind === "tasks") ||
  waitTaskIds(waitFor).length > 0;

const isEmergencyTask = (task: Pick<Task, "is_emergency">, previousClaim: Claim | null) =>
  task.is_emergency === true ||
  (task.is_emergency !== false &&
    (previousClaim?.task?.is_emergency === true || previousClaim?.turn.role === "emergency"));

const canInterruptWaitingRelease = (
  task: Pick<Task, "is_emergency" | "wait_for">,
  previousClaim: Claim | null,
) => isEmergencyTask(task, previousClaim) || isTaskWait(task.wait_for);

function isReadOnlyReviewThread(
  thread: string,
  environmentId: string,
  turns: readonly Turn[] | undefined,
  previousRole: Turn["role"] | null,
): boolean {
  const matching = (turns ?? []).filter(
    (turn) =>
      turn.thread_id === thread && (!turn.environment_id || turn.environment_id === environmentId),
  );
  if (matching.length > 0) {
    return matching.every((turn) => turn.role === "review");
  }
  return previousRole === "review";
}

export const prepareHumanChat = Effect.fn("Factory.prepareHumanChat")(function* (
  factory: Authority,
  sql: SqlClient.SqlClient,
  thread: string,
  message: { id: string; text: string },
  ordinal: number,
  enrollmentMessageId?: string,
) {
  const previous = yield* factory.binding(thread);
  if (!previous) {
    if (!enrollmentMessageId) return;
    if (message.id !== enrollmentMessageId)
      return yield* invalid("Factory enrollment failed. Retry the first message.");
    const turn = yield* enrollChat(factory, sql, thread, message, ordinal);
    return { kind: "turn", turn } satisfies HumanChatPreparation;
  }
  if (previous.environment_id !== factory.identity.environment_id) {
    if (enrollmentMessageId) return yield* invalid("Wrong Factory environment.");
    return;
  }
  if (message.id === enrollmentMessageId) {
    const { turn } = yield* readClaim(previous);
    if (
      previous.state !== "active" ||
      turn.turn_seq !== 1 ||
      turn.thread_bookmark_msg_id !== message.id
    )
      return yield* invalid("The first Factory lease is no longer active.");
    return { kind: "turn", turn } satisfies HumanChatPreparation;
  }
  if (previous.state === "active" || previous.state === "launching") {
    const claim = yield* readClaim(previous);
    return { kind: "turn", turn: claim.turn } satisfies HumanChatPreparation;
  }
  if (previous.state !== "stopped" && previous.state !== "shipped") return;
  const taskId = previous.factory_task_id;
  const task = yield* factory.client.inspectTask(taskId, "summary").pipe(
    Effect.catchIf(
      (error) => error.status === 409 || error.status === 404,
      () => Effect.succeed(null),
    ),
  );
  if (!task) return;
  if (task.id !== taskId) return yield* invalid("Unexpected Factory task.");
  if (!message.text.trim()) return;
  const previousClaim = yield* readClaim(previous).pipe(Effect.orElseSucceed(() => null));
  const interruptsWait =
    task.state === "waiting_release" && canInterruptWaitingRelease(task, previousClaim);
  if (task.state === "waiting_release" && !interruptsWait) {
    return {
      kind: "waiting_release",
      taskId,
      prNumber: task.delivery?.pr_number ?? task.pr_number ?? null,
      prUrl: task.delivery?.pr_url ?? task.pr_url ?? null,
    } satisfies HumanChatPreparation;
  }
  if (
    (!IDLE_CONTINUABLE_STATES.has(task.state) && !interruptsWait) ||
    task.active_agent ||
    isReadOnlyReviewThread(
      thread,
      previous.environment_id,
      task.turns,
      previousClaim?.turn.role ?? null,
    ) ||
    task.turns?.some(
      (turn) =>
        turn.thread_id === thread &&
        turn.environment_id === previous.environment_id &&
        turn.thread_bookmark_msg_id === message.id,
    )
  )
    return;
  yield* factory.checkOwner;
  const current = yield* factory.binding(thread);
  if (!current || current.lease_id !== previous.lease_id || current.state !== previous.state)
    return;
  const priorSleepFromTask: HumanChatSleepContext | undefined =
    task.state === "sleeping"
      ? {
          until: task.sleep_until ?? null,
          reason: task.sleep_reason ?? null,
        }
      : undefined;
  const environment_id = factory.identity.environment_id;
  // A person wrote this, so their "approved" may grant what a worker credential cannot.
  const operator = yield* Effect.result(factory.operator);
  if (operator._tag === "Failure" && task.state === "waiting_human")
    yield* Effect.logWarning(
      "Factory operator credentials are not configured. This reply cannot approve autonomous work.",
      { taskId, threadId: thread },
    );
  const replyClient = operator._tag === "Success" ? operator.success : factory.client;
  const replyResult = yield* Effect.result(
    replyClient.replyTask(taskId, {
      message: message.text,
      claim_immediately: true,
      worker_id: environment_id,
      thread_id: thread,
      environment_id,
      thread_bookmark_msg_id: message.id,
      reuse_thread: true,
    }),
  );
  if (replyResult._tag === "Failure") {
    const error = replyResult.failure;
    // An emergency must never fall back to an unleased Q&A turn, so its conflict fails loudly.
    if (
      !isEmergencyTask(task, previousClaim) &&
      error.status === 409 &&
      error.message.toLowerCase().includes("waiting for release")
    ) {
      return {
        kind: "waiting_release",
        taskId,
        prNumber: task.delivery?.pr_number ?? task.pr_number ?? null,
        prUrl: task.delivery?.pr_url ?? task.pr_url ?? null,
      } satisfies HumanChatPreparation;
    }
    return yield* error;
  }
  const result = replyResult.success;
  const lease = "lease" in result ? result.lease : undefined;
  if (
    !lease ||
    lease.phase !== "active" ||
    (lease.boot_generation !== undefined &&
      lease.boot_generation !== factory.identity.boot_generation) ||
    result.task?.id !== taskId ||
    lease.task?.id !== taskId ||
    (lease.turn?.thread_id && lease.turn.thread_id !== thread) ||
    (lease.turn?.environment_id && lease.turn.environment_id !== environment_id)
  )
    return yield* invalid("Factory did not confirm the reply lease.");
  yield* factory.checkOwner;
  const bound = yield* insertClaim(factory, sql, lease, { thread, messageId: message.id, ordinal });
  if (!bound) return yield* invalid("Factory reply could not replace the previous lease.");
  yield* factory.client.boardChanged.open;
  const sleepUntil =
    "prior_sleep_until" in result && result.prior_sleep_until !== undefined
      ? result.prior_sleep_until
      : (priorSleepFromTask?.until ?? null);
  const sleepReason =
    "prior_sleep_reason" in result && result.prior_sleep_reason !== undefined
      ? result.prior_sleep_reason
      : (priorSleepFromTask?.reason ?? null);
  const priorSleep =
    task.state === "sleeping" || sleepUntil !== null || Boolean(sleepReason?.trim())
      ? { until: sleepUntil, reason: sleepReason }
      : undefined;
  const priorWaitTasks = interruptsWait ? waitTaskIds(task.wait_for) : [];
  return {
    kind: "turn",
    turn: lease.turn,
    ...(priorSleep ? { priorSleep } : {}),
    ...(priorWaitTasks.length ? { priorWaitTasks } : {}),
  } satisfies HumanChatPreparation;
});
