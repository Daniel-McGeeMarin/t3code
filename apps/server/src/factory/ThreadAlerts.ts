import { threadBinding } from "./FactoryAuthority.ts";
import type { RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { FactoryError, nowIso } from "./ThreadLedger.ts";

export const clear = Effect.fn("ThreadAlerts.clear")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
  expected?: string,
) {
  const [row] = yield* sql<{
    triggered_at: string;
    reason: string | null;
  }>`SELECT triggered_at,reason FROM thread_alerts
    WHERE thread_id=${threadId} AND source='agent'`;
  if (expected && row?.triggered_at !== expected)
    return yield* new FactoryError({
      status: 409,
      message: "This request changed. Refresh before clearing.",
    });
  if (row)
    yield* sql`DELETE FROM thread_alerts WHERE thread_id=${threadId}
    AND source='agent' AND triggered_at=${row.triggered_at} AND reason IS ${row.reason}`;
});

export const update = Effect.fn("ThreadAlerts.update")(function* (
  threadId: ThreadId,
  state: "needs_human" | "ring" | "clear",
  reason?: string,
  ringingSince?: string,
) {
  // Rings travel with the thread metadata event so the shell stream, replay and
  // cold snapshots all observe the same state, independently of Factory polling.
  if (state === "ring") return { ring: { reason: reason?.trim() || null } };
  const sql = yield* SqlClient.SqlClient;
  if (state === "clear") {
    yield* clear(sql, threadId);
    return ringingSince ? { ring: { silence: ringingSince } } : {};
  }
  // A binding outlives both the lease and the configured Factory connection.
  const binding = yield* threadBinding(sql, threadId);
  if (binding) {
    yield* sql`DELETE FROM thread_alerts WHERE thread_id=${threadId} AND source='agent'`;
    if (binding.state !== "launching" && binding.state !== "active")
      return yield* new FactoryError({
        status: 409,
        message: "This Factory lease is no longer active.",
      });
    return yield* new FactoryError({
      status: 409,
      message: "Ask for a decision with t3_factory_turn_end using needs_human.",
    });
  }
  // Rewording an open request must not generate another notification.
  const [alert] = yield* sql<{ triggeredAt: string }>`
    INSERT INTO thread_alerts(thread_id, source, reason, triggered_at)
    VALUES(${threadId}, 'agent', ${reason?.trim() || null}, ${yield* nowIso})
    ON CONFLICT(thread_id, source) DO UPDATE SET reason=excluded.reason
    RETURNING triggered_at AS triggeredAt`;
  return { triggeredAt: alert!.triggeredAt };
});

// Liveness is a property of a run, never a replacement for an agent's ask.
// The run projection also clears it during restart recovery.
export const makeLivenessReporter = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return (threadId: ThreadId, runId: RunId, reason: string | null) =>
    Effect.gen(function* () {
      if (reason === null) {
        yield* sql`DELETE FROM thread_alerts WHERE thread_id=${threadId} AND source='liveness' AND run_id=${runId}`;
        return;
      }
      yield* sql`INSERT INTO thread_alerts(thread_id,source,run_id,reason,triggered_at)
        SELECT thread_id,'liveness',run_id,${reason},${yield* nowIso} FROM orchestration_v2_projection_runs
        WHERE thread_id=${threadId} AND run_id=${runId} AND status IN ('preparing','starting','running','waiting')
        ON CONFLICT(thread_id,source) DO UPDATE SET reason=excluded.reason,run_id=excluded.run_id,
          triggered_at=CASE WHEN thread_alerts.run_id=excluded.run_id THEN thread_alerts.triggered_at ELSE excluded.triggered_at END`;
    }).pipe(
      Effect.catch(() =>
        Effect.logWarning("Failed to update the run progress warning", { threadId, runId }),
      ),
    );
});
