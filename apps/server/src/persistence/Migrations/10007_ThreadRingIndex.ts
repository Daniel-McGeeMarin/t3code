import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Keep the shell index read independent of the size of idle thread payloads.
  yield* sql`CREATE INDEX orchestration_v2_projection_threads_ringing_idx
    ON orchestration_v2_projection_threads(thread_id)
    WHERE CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.ring') = 'object' ELSE 0 END`;
});
