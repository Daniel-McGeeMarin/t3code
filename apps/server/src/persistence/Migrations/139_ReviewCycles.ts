import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Keep request keys as replay receipts even after a new cycle starts.
  yield* sql`ALTER TABLE review_rounds ADD COLUMN active INTEGER NOT NULL DEFAULT 1`;
  yield* sql`CREATE INDEX active_review_rounds ON review_rounds(thread_id) WHERE active=1`;
  yield* sql`ALTER TABLE review_decisions ADD COLUMN token TEXT`;
  yield* sql`UPDATE review_decisions SET token=hex(randomblob(16))`;
  yield* sql`ALTER TABLE review_decisions DROP COLUMN bonus_rounds`;
  yield* sql`DELETE FROM review_decisions WHERE choice IS NOT NULL`;
  // Capture intent with the settlement. A new turn may start before delivery runs.
  yield* sql`ALTER TABLE factory_settlements ADD COLUMN finish_linked INTEGER NOT NULL DEFAULT 0`;
  yield* sql`CREATE TRIGGER capture_requested_shipment AFTER INSERT ON factory_settlements
    WHEN EXISTS (SELECT 1 FROM review_decisions WHERE thread_id=new.thread_id AND choice='finish' AND updated_at<=new.settled_at)
    BEGIN
      UPDATE factory_settlements SET finish_linked=1 WHERE thread_id=new.thread_id AND settled_at=new.settled_at;
      DELETE FROM review_decisions WHERE thread_id=new.thread_id;
    END`;
  yield* sql`CREATE TEMP TABLE latest_review_input AS
    SELECT m.thread_id, max(m.created_at) at FROM orchestration_v2_projection_messages m
      WHERE m.thread_id IN (SELECT thread_id FROM review_rounds) AND m.role='user'
        AND json_extract(m.payload_json,'$.createdBy')='user'
        AND json_extract(m.payload_json,'$.senderThreadId') IS NULL AND json_extract(m.payload_json,'$.linkedSender') IS NULL
        AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL AND json_extract(m.payload_json,'$.notification') IS NULL
        AND json_extract(m.payload_json,'$.delegatedCompletion') IS NULL
      GROUP BY m.thread_id`;
  yield* sql`UPDATE review_rounds SET active=0 WHERE created_at < (SELECT at FROM latest_review_input WHERE thread_id=review_rounds.thread_id)`;
  yield* sql`DELETE FROM review_decisions WHERE updated_at < (SELECT at FROM latest_review_input WHERE thread_id=review_decisions.thread_id)`;
  yield* sql`DROP TABLE latest_review_input`;
  yield* sql`CREATE TRIGGER begin_review_cycle AFTER INSERT ON orchestration_v2_projection_messages
    WHEN new.role='user' AND json_valid(new.payload_json) AND json_extract(new.payload_json,'$.createdBy')='user'
      AND json_extract(new.payload_json,'$.senderThreadId') IS NULL AND json_extract(new.payload_json,'$.linkedSender') IS NULL
      AND json_extract(new.payload_json,'$.scheduledTaskId') IS NULL AND json_extract(new.payload_json,'$.notification') IS NULL
      AND json_extract(new.payload_json,'$.delegatedCompletion') IS NULL
      AND (EXISTS (SELECT 1 FROM review_decisions WHERE thread_id=new.thread_id)
        OR (EXISTS (SELECT 1 FROM review_rounds WHERE thread_id=new.thread_id AND active=1)
          AND NOT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs r WHERE r.run_id=new.run_id AND r.status='running')))
    BEGIN
      UPDATE review_rounds SET active=0 WHERE thread_id=new.thread_id AND active=1;
      DELETE FROM review_decisions WHERE thread_id=new.thread_id;
    END`;
});
