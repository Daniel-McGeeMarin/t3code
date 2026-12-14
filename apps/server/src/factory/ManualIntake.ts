import type { OrchestrationV2Run } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as CheckInDeliveries from "./CheckInDeliveries.ts";
import { compact, humanMessage } from "./ThreadLedger.ts";

type Run = Pick<
  OrchestrationV2Run,
  "threadId" | "id" | "startedAt" | "completedAt" | "delegatedTaskId"
>;

export const make = Effect.fn("ManualIntake.make")(function* (
  deliveries: Effect.Success<ReturnType<typeof CheckInDeliveries.make>>,
) {
  const sql = yield* SqlClient.SqlClient;
  // Check-In's source key remains authoritative after a restart, eviction or lost receipt.
  const linked = new Set<string>();
  return Effect.fn("ManualIntake.enroll")(
    function* (run: Run) {
      const { threadId, id, startedAt, completedAt } = run;
      if (linked.has(threadId) || threadId.startsWith("workflow:") || run.delegatedTaskId) return;
      const long =
        startedAt &&
        completedAt &&
        DateTime.toEpochMillis(completedAt) - DateTime.toEpochMillis(startedAt) > 120_000;
      const messages = yield* sql<{ title: string; request: string; worked: number }>`
      SELECT t.title, substr(json_extract(m.payload_json,'$.text'),1,480) request,
        (EXISTS(SELECT 1 FROM orchestration_v2_projection_turn_items i
          WHERE i.run_id=${id} AND i.type IN ('file_change','subagent') AND i.status='completed')
        OR EXISTS(SELECT 1 FROM orchestration_v2_projection_subagents s
          WHERE s.thread_id=t.thread_id AND s.run_id=${id})) worked
      FROM orchestration_v2_projection_threads t JOIN orchestration_v2_projection_messages m
        ON t.thread_id=m.thread_id
      WHERE t.thread_id=${threadId} AND t.deleted_at IS NULL AND t.archived_at IS NULL
        AND json_extract(t.payload_json,'$.createdBy')='user'
        AND json_extract(t.payload_json,'$.creationSource') IN ('web','mobile')
        AND json_extract(t.payload_json,'$.lineage.parentThreadId') IS NULL
        AND json_extract(t.payload_json,'$.delegatedFrom') IS NULL
        AND json_extract(t.payload_json,'$.workflowRun') IS NULL
        AND m.streaming=0 AND ${humanMessage(sql)}
      ORDER BY m.created_at,m.rowid LIMIT 2`;
      const first = messages[0];
      if (!first || (messages.length < 2 && !long && !first.worked) || linked.has(threadId)) return;
      const title = compact(first.title, 160) || compact(first.request, 160) || "Untitled chat";
      const description = [compact(first.request, 240), "Latest turn completed."]
        .filter(Boolean)
        .join("\n");
      if (linked.size >= 4096) linked.delete(linked.values().next().value!);
      linked.add(threadId);
      yield* deliveries
        .enroll(threadId, title, description)
        .pipe(Effect.onError(() => Effect.sync(() => linked.delete(threadId))));
    },
    (effect) =>
      effect.pipe(Effect.catchCause(() => Effect.logDebug("Skipped manual thread intake"))),
  );
});
