import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE thread_alerts (
    thread_id TEXT NOT NULL, source TEXT NOT NULL, reason TEXT, triggered_at TEXT NOT NULL, run_id TEXT,
    PRIMARY KEY(thread_id, source)
  )`;
  yield* sql`CREATE TRIGGER expire_thread_alerts AFTER UPDATE OF deleted_at, archived_at
    ON orchestration_v2_projection_threads
    WHEN new.archived_at IS NOT NULL OR new.deleted_at IS NOT NULL
    BEGIN DELETE FROM thread_alerts WHERE thread_id = new.thread_id; END`;
  yield* sql`CREATE TRIGGER expire_run_alert AFTER UPDATE OF status ON orchestration_v2_projection_runs
    WHEN new.status IN ('completed','failed','cancelled','interrupted','rolled_back')
    BEGIN DELETE FROM thread_alerts WHERE thread_id=new.thread_id AND run_id=new.run_id; END`;
  yield* sql`ALTER TABLE factory_awaits ADD COLUMN breached_at TEXT`;
  yield* sql`ALTER TABLE factory_awaits ADD COLUMN source_key TEXT`;
  yield* sql`ALTER TABLE factory_exports ADD COLUMN source_key TEXT`;
  yield* sql`CREATE TABLE focus_undo_receipts (
    mitigation_id TEXT PRIMARY KEY, revision TEXT NOT NULL, requested_at TEXT NOT NULL,
    reason TEXT NOT NULL, executed_at TEXT, confirmed_at TEXT
  )`;
});
