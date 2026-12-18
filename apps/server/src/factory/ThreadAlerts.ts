import { FactoryAuthority, type Authority, type Binding } from "./FactoryAuthority.ts";
import type { RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { FactoryError, nowIso } from "./ThreadLedger.ts";

/**
 * A thread on a live Factory lease asks through its task's gate, which Factory
 * alone stores and resolves. Feeds that read `thread_alerts` skip agent rows on
 * these threads (the same lease states), so a row written before this rule, or
 * left after the gate was resolved elsewhere, never shows a second request.
 */
export const factoryOwned = (b: Pick<Binding, "state"> | undefined) =>
  b?.state === "launching" || b?.state === "active";

export const clear = Effect.fn("ThreadAlerts.clear")(function* (
  sql: SqlClient.SqlClient,
  factory: Authority | undefined,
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
  if (factory) yield* factory.clearAndon(threadId);
  if (row)
    yield* sql`DELETE FROM thread_alerts WHERE thread_id=${threadId}
    AND source='agent' AND triggered_at=${row.triggered_at} AND reason IS ${row.reason}`;
});

export const update = Effect.fn("ThreadAlerts.update")(function* (
  threadId: ThreadId,
  state: "needs_human" | "clear",
  reason?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const factory = yield* FactoryAuthority;
  if (state === "clear") {
    yield* clear(sql, factory, threadId);
    return {};
  }
  if (factory && factoryOwned(yield* factory.binding(threadId))) {
    // No local fallback: a copy here would outlive a gate resolved through Factory.
    const task = yield* factory.andon(threadId, reason?.trim() || "Human input required");
    yield* sql`DELETE FROM thread_alerts WHERE thread_id=${threadId} AND source='agent'`;
    return task?.gate ? { triggeredAt: task.gate.raised_at } : {};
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
