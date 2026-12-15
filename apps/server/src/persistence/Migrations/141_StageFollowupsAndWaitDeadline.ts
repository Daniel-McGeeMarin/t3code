import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE thread_stages ADD COLUMN check_after TEXT`;
  yield* sql`CREATE TABLE focus_overrides (
    node_id TEXT PRIMARY KEY,
    thread_id TEXT,
    mode TEXT NOT NULL CHECK(mode IN ('queue_top','cram')),
    updated_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX focus_overrides_thread ON focus_overrides(thread_id)`;
  yield* sql`CREATE TRIGGER end_focus_override AFTER INSERT ON factory_settlements
    BEGIN DELETE FROM focus_overrides WHERE thread_id=new.thread_id; END`;
  yield* sql`CREATE TABLE review_followups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    thread_id TEXT NOT NULL,
    message_id TEXT NOT NULL UNIQUE,
    question_text TEXT NOT NULL,
    provider_instance_id TEXT,
    model TEXT,
    stage_updated_at TEXT,
    verdict TEXT,
    what_changed TEXT,
    verified TEXT,
    risk TEXT,
    decision_needed TEXT,
    created_at TEXT NOT NULL
  )`;
  yield* sql`CREATE INDEX review_followups_created ON review_followups(created_at DESC)`;
  yield* sql`CREATE INDEX review_followups_thread_created ON review_followups(thread_id, created_at DESC)`;
  // Desktop shares the web composer. Factory decisions dispatch as agent/server, even with a note.
  yield* sql`CREATE TRIGGER capture_review_followup AFTER INSERT ON orchestration_v2_projection_messages
    WHEN new.role='user' AND json_valid(new.payload_json)
      AND json_extract(new.payload_json,'$.createdBy')='user'
      AND json_extract(new.payload_json,'$.creationSource') IN ('web','mobile')
      AND json_extract(new.payload_json,'$.senderThreadId') IS NULL
      AND json_extract(new.payload_json,'$.linkedSender') IS NULL
      AND json_extract(new.payload_json,'$.scheduledTaskId') IS NULL
      AND json_extract(new.payload_json,'$.notification') IS NULL
      AND json_extract(new.payload_json,'$.delegatedCompletion') IS NULL
      AND json_extract(new.payload_json,'$.idleCompaction') IS NULL
      AND json_extract(new.payload_json,'$.workflowScript') IS NOT 1
      AND json_type(new.payload_json,'$.text')='text'
    BEGIN
      INSERT INTO review_followups(thread_id,message_id,question_text,provider_instance_id,model,
        stage_updated_at,verdict,what_changed,verified,risk,decision_needed,created_at)
      SELECT s.thread_id,new.message_id,json_extract(new.payload_json,'$.text'),t.provider_instance_id,
        json_extract(t.payload_json,'$.modelSelection.model'),s.updated_at,s.verdict,s.what_changed,
        s.verified,s.risk,s.decision_needed,new.created_at
      FROM thread_stages s LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id=s.thread_id
      WHERE s.thread_id=new.thread_id AND s.stage='review'
      ON CONFLICT(message_id) DO NOTHING;
    END`;
});
