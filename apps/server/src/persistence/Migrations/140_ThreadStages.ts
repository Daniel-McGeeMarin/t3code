import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE thread_stages (
    thread_id TEXT PRIMARY KEY,
    stage TEXT NOT NULL CHECK(stage IN ('plan','working','waiting','review','shipping')),
    waiting_on TEXT, verdict TEXT, what_changed TEXT, verified TEXT, risk TEXT, decision_needed TEXT,
    run_id TEXT, updated_at TEXT NOT NULL,
    CHECK(stage <> 'waiting' OR length(trim(coalesce(waiting_on,''))) > 0),
    CHECK(stage <> 'review' OR (length(trim(coalesce(verdict,''))) > 0
      AND length(trim(coalesce(what_changed,''))) > 0
      AND length(trim(coalesce(risk,'') || coalesce(decision_needed,''))) > 0))
  )`;
  yield* sql`INSERT INTO thread_stages(thread_id,stage,updated_at)
    SELECT thread_id,CASE choice WHEN 'continue' THEN 'plan' ELSE 'shipping' END,updated_at
    FROM review_decisions WHERE choice IN ('continue','finish')`;
  yield* sql`CREATE TRIGGER end_thread_stage AFTER INSERT ON factory_settlements
    BEGIN DELETE FROM thread_stages WHERE thread_id=new.thread_id; END`;
  // The provider reads a local link snapshot, never Check-In over the network on turn start.
  yield* sql`CREATE TABLE thread_checkin_links (thread_id TEXT PRIMARY KEY, phase TEXT NOT NULL)`;
  // A metadata event contains the entire thread, even when only its branch changed.
  yield* sql`CREATE TABLE factory_pending_renames (thread_id TEXT PRIMARY KEY, title TEXT NOT NULL)`;
  yield* sql`CREATE TRIGGER queue_thread_rename AFTER UPDATE OF title ON orchestration_v2_projection_threads
    WHEN new.title <> old.title AND new.deleted_at IS NULL AND new.archived_at IS NULL
    BEGIN
      INSERT INTO factory_pending_renames(thread_id,title) VALUES(new.thread_id,new.title)
        ON CONFLICT(thread_id) DO UPDATE SET title=excluded.title;
    END`;
});
