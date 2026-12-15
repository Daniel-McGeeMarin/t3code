import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE orchestration_v2_projection_threads ADD COLUMN is_factory INTEGER NOT NULL DEFAULT 0`;
  // Keep all existing threads as normal non-factory chats with a clean starter Factory.
  yield* sql`DELETE FROM thread_stages WHERE thread_id IN (
    SELECT thread_id FROM orchestration_v2_projection_threads WHERE is_factory = 0
  )`;
});
