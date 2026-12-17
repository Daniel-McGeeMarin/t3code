import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // A projection UPSERT overrides INSERT OR IGNORE in its triggers. Target the
  // receipt key explicitly so replay preserves both the receipt and shipment intent.
  yield* sql`DROP TRIGGER factory_queue_settlement`;
  yield* sql`CREATE TRIGGER factory_queue_settlement AFTER UPDATE OF payload_json ON orchestration_v2_projection_threads
    WHEN json_valid(new.payload_json) AND json_valid(old.payload_json) AND json_extract(new.payload_json,'$.settledOverride')='settled'
      AND json_extract(new.payload_json,'$.settledAt') IS NOT NULL
      AND json_extract(old.payload_json,'$.settledAt') IS NOT json_extract(new.payload_json,'$.settledAt')
    BEGIN
      INSERT INTO factory_settlements(thread_id,settled_at)
      VALUES(new.thread_id,json_extract(new.payload_json,'$.settledAt'))
      ON CONFLICT(thread_id,settled_at) DO NOTHING;
    END`;
});
