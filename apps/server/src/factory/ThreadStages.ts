import {
  IsoDateTimeWithOffset,
  ThreadId,
  hasChangeSummary,
  type FocusStage,
  type ThreadStage,
  type ThreadStageInput,
  type WaitingOnKind,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { FactoryError, invalid, nowIso } from "./ThreadLedger.ts";

const rules = {
  plan: 'Align briefly with the human on scope, tradeoffs and verification. Wait for approval before implementing. Once they choose Send to work or clearly authorize execution in chat (for example, "1 + 2" or "go"), call t3_thread_stage(stage:"working") and execute end-to-end. For clarifying questions or open choices, stay in plan.',
  working:
    'Execute the agreed work autonomously end-to-end, including remote tests and internal review. For an external trigger, deploy, CI, delegate, thread or todo wait call t3_thread_stage(stage:"waiting", waitingOn:"specific reason", waitingOnKind?, waitingOnRef?, checkAfter?). On Auto-ship tasks: execute end-to-end, pass remote tests and independent review, land on main and verify Dev, split any post-merge Prod rollout follow-ups with hub todos add-followup, post the report with hub todos report, mark done with hub todos done, and auto-settle with t3_thread_organize(action:"settle") without bothering the human. Only escalate mid-flight to plan or review if scope expands into an architectural refactor, ambiguity, or an unresolvable gate failure. On Manual / Review first tasks: call t3_thread_stage(stage:"review", verdict, whatChanged, verified, risk, decisionNeeded) only when genuinely ready for a human decision.',
  waiting:
    'Stay quiet until the external condition resolves. Bind waitingOnKind ("todo"|"delegate"|"pr"|"ci"|"thread") and waitingOnRef when waiting on a tracked ref for automatic wake, and optionally set checkAfter as an ISO 8601 timestamp with a time zone. Do not interrupt the human. When it resolves call t3_thread_stage(stage:"working") and resume the work.',
  review:
    'Wait for the human to choose Ship & settle, Send to work, Replan or Park. Answer clarifying questions briefly and stay in review. Do not edit code in response to a question. Clear chat approval of the proposed closeout (e.g. "go with your recommendations", "ship it" or "do 1 + 2") is enough. Immediately call t3_thread_stage(stage:"shipping") and carry it through to settlement without waiting for a click. If the human requests more work first, call t3_thread_stage(stage:"working") and execute it.',
  shipping:
    'Thread shipping ends at merged on main, CI green, Dev verified, follow-ups split, and settled. Never invent per-thread Prod promotion questions (the single Prod Release Train owns Prod). Split post-merge customer, Prod, or flag rollouts into a fresh Check-In follow-up using hub todos add-followup. For a linked task, post the final Check-In report with hub todos report and mark it done with hub todos done once all work is finished. On success, settle this thread automatically with t3_thread_organize(action:"settle") without asking again.',
} satisfies Record<ThreadStage, string>;

export const changed = () =>
  new FactoryError({ status: 409, message: "This stage changed. Refresh before taking action." });

interface Row {
  thread_id: string;
  stage: ThreadStage;
  waiting_on: string | null;
  waiting_on_kind: WaitingOnKind | null;
  waiting_on_ref: string | null;
  check_after: string | null;
  verdict: string | null;
  what_changed: string | null;
  verified: string | null;
  risk: string | null;
  decision_needed: string | null;
  run_id: string | null;
  updated_at: string;
}

function record(row: Row): FocusStage {
  return {
    threadId: ThreadId.make(row.thread_id),
    stage: row.stage,
    runId: row.run_id,
    updatedAt: row.updated_at,
    ...(row.waiting_on ? { waitingOn: row.waiting_on } : {}),
    ...(row.waiting_on_kind ? { waitingOnKind: row.waiting_on_kind } : {}),
    ...(row.waiting_on_ref ? { waitingOnRef: row.waiting_on_ref } : {}),
    ...(row.check_after ? { checkAfter: row.check_after } : {}),
    ...(row.verdict ? { verdict: row.verdict } : {}),
    ...(row.what_changed ? { whatChanged: row.what_changed } : {}),
    ...(row.verified ? { verified: row.verified } : {}),
    ...(row.risk ? { risk: row.risk } : {}),
    ...(row.decision_needed ? { decisionNeeded: row.decision_needed } : {}),
  };
}

export const taggedErrand = (sql: SqlClient.SqlClient) =>
  sql`EXISTS(SELECT 1 FROM json_each(t.payload_json,'$.tags') WHERE value='errand')`;

const isTimestamp = Schema.is(IsoDateTimeWithOffset);

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A task with a starter prompt may reach the provider before launch returns.
  // Never regress a stage the agent already advanced if the launch is replayed.
  const initialize = Effect.fn("ThreadStages.initialize")(function* (
    threadId: ThreadId,
    stage: "plan" | "working",
  ) {
    yield* sql`INSERT OR IGNORE INTO thread_stages(thread_id,stage,updated_at)
        VALUES(${threadId},${stage},${yield* nowIso})`;
  });
  const discardUnlaunched = (threadId: ThreadId) =>
    sql`DELETE FROM thread_stages WHERE thread_id=${threadId} AND NOT EXISTS
        (SELECT 1 FROM orchestration_v2_projection_threads WHERE thread_id=${threadId})`;
  const current = Effect.fn("ThreadStages.current")(function* (threadId: string) {
    const [row] = yield* sql<Row>`SELECT * FROM thread_stages WHERE thread_id=${threadId}`;
    return row ? record(row) : undefined;
  });
  const list = Effect.fn("ThreadStages.list")(function* () {
    const rows =
      yield* sql<Row>`SELECT s.* FROM thread_stages s JOIN orchestration_v2_projection_threads t
      ON t.thread_id=s.thread_id WHERE t.archived_at IS NULL AND t.deleted_at IS NULL
      AND json_extract(t.payload_json,'$.settledOverride') IS NOT 'settled' AND json_extract(t.payload_json,'$.settledAt') IS NULL`;
    return rows.map(record);
  });
  const instructions = Effect.fn("ThreadStages.instructions")(function* (threadId: string) {
    const [row] = yield* sql<{
      stage: ThreadStage | null;
      errand: number;
    }>`SELECT s.stage, ${taggedErrand(sql)} errand
      FROM orchestration_v2_projection_threads t
      LEFT JOIN thread_stages s ON s.thread_id=t.thread_id
      WHERE t.thread_id=${threadId}`;
    const stage = row?.stage ?? (row?.errand ? "working" : null);
    if (!stage) return "";
    const instruction =
      stage === "working" && row?.errand
        ? 'Carry out this errand now and verify the result. If no decision remains, finish any linked task with hub todos done and settle this thread with t3_thread_organize(action:"settle").'
        : rules[stage];
    return `<t3_thread_stage stage="${stage}">\n${instruction}\n</t3_thread_stage>`;
  });
  const write = Effect.fn("ThreadStages.write")(function* (
    threadId: string,
    input: ThreadStageInput,
    runId: string | null,
    at?: string,
  ) {
    const { stage } = input;
    const review = stage === "review";
    const waiting = stage === "waiting";
    const waitingOn = waiting ? input.waitingOn?.trim() : undefined;
    const waitingOnKind = waiting ? (input.waitingOnKind ?? null) : null;
    const waitingOnRef = waiting ? input.waitingOnRef?.trim() || null : null;
    if (input.checkAfter !== undefined && !isTimestamp(input.checkAfter))
      return yield* invalid("checkAfter requires an ISO 8601 timestamp with a time zone.");
    const checkAfter = waiting ? (input.checkAfter ?? null) : null;
    if (waiting && !waitingOn) return yield* invalid("Waiting requires a short waitingOn reason.");
    if (waiting && Boolean(waitingOnKind) !== Boolean(waitingOnRef))
      return yield* invalid("waitingOnKind and waitingOnRef must be provided together.");
    if (
      review &&
      (!input.verdict?.trim() ||
        !hasChangeSummary(input.whatChanged ?? "", "packet") ||
        !(input.risk?.trim() || input.decisionNeeded?.trim()))
    )
      return yield* invalid(
        "Review requires verdict, a concrete whatChanged summary, and either risk or decisionNeeded.",
      );
    const field = (value?: string) => (review && value?.trim()) || null;
    const [saved] = yield* sql<Row>`INSERT INTO thread_stages
      (thread_id,stage,waiting_on,waiting_on_kind,waiting_on_ref,check_after,verdict,what_changed,verified,risk,decision_needed,run_id,updated_at)
      VALUES(${threadId},${stage},${waitingOn ?? null},${waitingOnKind},${waitingOnRef},${checkAfter},${field(input.verdict)},${field(input.whatChanged)},${field(input.verified)},${field(input.risk)},${field(input.decisionNeeded)},${runId},${at ?? (yield* nowIso)})
      ON CONFLICT(thread_id) DO UPDATE SET stage=excluded.stage,waiting_on=excluded.waiting_on,waiting_on_kind=excluded.waiting_on_kind,waiting_on_ref=excluded.waiting_on_ref,check_after=excluded.check_after,
      verdict=excluded.verdict,what_changed=excluded.what_changed,verified=excluded.verified,risk=excluded.risk,
      decision_needed=excluded.decision_needed,run_id=excluded.run_id,updated_at=excluded.updated_at RETURNING *`;
    return record(saved!);
  });
  const set = Effect.fn("ThreadStages.set")(function* (
    threadId: ThreadId,
    input: ThreadStageInput,
    runId: string | null = null,
  ) {
    return yield* sql.withTransaction(
      Effect.gen(function* () {
        // Only the turn that leaves review proves its prompt was a directive. Button
        // decisions use write directly and may share the last question's run ID.
        if (
          runId &&
          (input.stage === "shipping" || input.stage === "working" || input.stage === "plan")
        )
          yield* sql`DELETE FROM review_followups WHERE thread_id=${threadId} AND message_id=(
            SELECT json_extract(r.payload_json,'$.userMessageId')
            FROM orchestration_v2_projection_runs r JOIN thread_stages s ON s.thread_id=r.thread_id
            WHERE r.run_id=${runId} AND r.thread_id=${threadId} AND s.stage='review')`;
        const stage = yield* write(threadId, input, runId);
        // A new packet owns its own revision, even when a review-budget prompt came first.
        if (input.stage === "review")
          yield* sql`DELETE FROM review_decisions WHERE thread_id=${threadId}`;
        return stage;
      }),
    );
  });
  const restore = Effect.fn("ThreadStages.restore")(function* (
    claim: FocusStage,
    before: FocusStage | undefined,
  ) {
    yield* sql.withTransaction(
      Effect.gen(function* () {
        const removed =
          yield* sql`DELETE FROM thread_stages WHERE thread_id=${claim.threadId} AND stage=${claim.stage}
        AND updated_at=${claim.updatedAt} RETURNING thread_id`;
        if (removed.length && before)
          yield* write(before.threadId, before, before.runId, before.updatedAt);
      }),
    );
  });
  return { initialize, discardUnlaunched, current, list, instructions, write, set, restore };
});
