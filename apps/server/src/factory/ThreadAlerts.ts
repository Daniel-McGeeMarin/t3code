import { FactoryAuthority } from "./FactoryAuthority.ts";
import type { RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { nowIso } from "./ThreadLedger.ts";

export const update = Effect.fn("ThreadAlerts.update")(function* (
  threadId: ThreadId,
  state: "needs_human" | "clear",
  reason?: string,
) {
  const sql = yield* SqlClient.SqlClient;
  if (state === "clear") {
    yield* sql`DELETE FROM thread_alerts WHERE thread_id=${threadId} AND source='agent'`;
    return {};
  }
  const factory = yield* FactoryAuthority;
  if (factory) yield* factory.andon(threadId, reason?.trim() || "Human input required");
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
