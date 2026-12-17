import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER IF EXISTS queue_thread_rename`;
  yield* sql`DROP TRIGGER IF EXISTS factory_queue_settlement`;
  yield* sql`DROP TRIGGER IF EXISTS sync_thread_stage_mode`;
  yield* sql`DROP TRIGGER IF EXISTS expire_thread_alerts`;
  yield* sql`DROP TRIGGER IF EXISTS expire_run_alert`;
  yield* sql`DROP TRIGGER IF EXISTS factory_initial_charter`;
  yield* sql`DROP TRIGGER IF EXISTS capture_review_followup`;
  yield* sql`DROP TRIGGER IF EXISTS begin_review_cycle`;
  yield* sql`DROP TRIGGER IF EXISTS capture_requested_shipment`;
  yield* sql`DROP TABLE review_decisions`;

  // Legacy links changed only the column. Seed replay from the creation event where
  // retained, and repair current snapshots independently since old events can be pruned.
  yield* sql`UPDATE orchestration_v2_projection_threads
    SET payload_json=json_set(payload_json,'$.isFactory',json('true'))
    WHERE is_factory=1 AND json_valid(payload_json) AND json_type(payload_json,'$.isFactory') IS NOT 'true'`;
  yield* sql`UPDATE orchestration_events
    SET payload_json=json_set(payload_json,'$.isFactory',json('true'))
    WHERE application_event_version=2 AND aggregate_kind='thread' AND event_type='thread.created'
      AND stream_id IN (SELECT thread_id FROM orchestration_v2_projection_threads WHERE is_factory=1)
      AND json_valid(payload_json) AND json_type(payload_json,'$.isFactory') IS NOT 'true'`;
});
