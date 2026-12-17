import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import { seedCharter } from "./ThreadLedger.ts";

// EventSink owns the write transaction. These effects must complete on that connection
// before it advances the projection sequence or publishes the event.
export function make(sql: SqlClient.SqlClient) {
  const beforeThread = Effect.fnUntraced(function* (thread: OrchestrationV2AppThread) {
    const id = thread.id;
    const settledAt =
      thread.settledOverride === "settled" && thread.settledAt
        ? DateTime.formatIso(thread.settledAt)
        : null;
    const [previous] = yield* sql<{
      title: string;
      interaction_mode: string;
      is_factory: number;
      settled_at: string | null;
    }>`SELECT title, interaction_mode, is_factory,
        CASE WHEN ${settledAt} IS NOT NULL THEN json_extract(payload_json,'$.settledAt') END settled_at
      FROM orchestration_v2_projection_threads WHERE thread_id=${id}`;
    if (!previous) return thread;

    if (settledAt !== null && previous.settled_at !== settledAt) {
      yield* sql`DELETE FROM thread_alerts WHERE thread_id=${id} AND source='agent'`;
      yield* sql`INSERT INTO factory_settlements(thread_id,settled_at) VALUES(${id},${settledAt})
        ON CONFLICT(thread_id,settled_at) DO NOTHING`;
    }
    if (thread.deletedAt !== null || thread.archivedAt !== null) {
      yield* sql`DELETE FROM thread_alerts WHERE thread_id=${id}`;
    } else {
      if (previous.title !== thread.title) {
        yield* sql`INSERT INTO factory_pending_renames(thread_id,title) VALUES(${id},${thread.title})
          ON CONFLICT(thread_id) DO UPDATE SET title=excluded.title, attempts=0, next_attempt_at='', dead_lettered_at=NULL`;
      }
      if (
        previous.interaction_mode !== thread.interactionMode &&
        !id.startsWith("workflow:") &&
        !thread.workflowRun &&
        !thread.lineage.parentThreadId &&
        !thread.delegatedFrom
      ) {
        const plan = thread.interactionMode === "plan";
        yield* sql`UPDATE thread_stages SET stage=${plan ? "plan" : "working"},
          waiting_on=NULL, waiting_on_kind=NULL, waiting_on_ref=NULL, check_after=NULL,
          verdict=NULL, what_changed=NULL, verified=NULL, risk=NULL, decision_needed=NULL,
          updated_at=${DateTime.formatIso(thread.updatedAt)}
          WHERE thread_id=${id} AND stage=${plan ? "working" : "plan"}`;
      }
    }
    // Promotion is one-way. Older full-thread snapshots can predate the link.
    return previous.is_factory && !thread.isFactory ? { ...thread, isFactory: true } : thread;
  });

  const afterRun = Effect.fnUntraced(function* (run: OrchestrationV2Run) {
    if (run.status === "completed" && run.completedAt) {
      // A late checkpoint update must not clear a newer turn's stage.
      yield* sql`DELETE FROM thread_stages WHERE thread_id=${run.threadId} AND stage='working'
        AND updated_at<=${DateTime.formatIso(run.completedAt)}
        AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs
          WHERE thread_id=${run.threadId} AND ordinal>${run.ordinal})`;
    }
    switch (run.status) {
      case "completed":
      case "failed":
      case "cancelled":
      case "interrupted":
      case "rolled_back":
        yield* sql`DELETE FROM thread_alerts WHERE thread_id=${run.threadId} AND run_id=${run.id}`;
    }
  });

  const isNewHumanMessage = Effect.fnUntraced(function* (
    message: OrchestrationV2ConversationMessage,
  ) {
    if (
      message.role !== "user" ||
      message.createdBy !== "user" ||
      message.senderThreadId != null ||
      message.linkedSender != null ||
      message.scheduledTaskId != null ||
      message.notification != null
    )
      return false;
    const rows =
      yield* sql`SELECT 1 FROM orchestration_v2_projection_messages WHERE message_id=${message.id}`;
    return rows.length === 0;
  });

  const afterHumanMessage = Effect.fnUntraced(function* (
    message: OrchestrationV2ConversationMessage,
  ) {
    const id = message.threadId;
    yield* seedCharter(sql, id);
    if (message.delegatedCompletion != null) return;
    // Steering the current run does not replenish its budget. Keep old request keys as receipts.
    yield* sql`UPDATE review_rounds SET active=0 WHERE thread_id=${id} AND active=1
      AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs WHERE run_id=${message.runId} AND status='running')`;
    if (
      (message.creationSource !== "web" && message.creationSource !== "mobile") ||
      message.idleCompaction != null ||
      message.workflowScript
    )
      return;
    yield* sql`INSERT INTO review_followups(thread_id,message_id,question_text,provider_instance_id,model,
        stage_updated_at,verdict,what_changed,verified,risk,decision_needed,created_at)
      SELECT s.thread_id,${message.id},${message.text},t.provider_instance_id,
        json_extract(t.payload_json,'$.modelSelection.model'),s.updated_at,s.verdict,s.what_changed,
        s.verified,s.risk,s.decision_needed,${DateTime.formatIso(message.createdAt)}
      FROM thread_stages s LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=s.thread_id
      WHERE s.thread_id=${id} AND s.stage='review'
      ON CONFLICT(message_id) DO NOTHING`;
  });

  return { beforeThread, afterRun, isNewHumanMessage, afterHumanMessage };
}
