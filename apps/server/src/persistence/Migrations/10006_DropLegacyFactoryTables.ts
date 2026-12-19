import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER IF EXISTS end_thread_stage`;
  yield* sql`DROP INDEX IF EXISTS factory_await_producer`;
  yield* sql`DROP INDEX IF EXISTS factory_pending_settlements`;
  yield* sql`DROP INDEX IF EXISTS factory_pending_delivery`;
  yield* sql`DROP TABLE IF EXISTS factory_splits`;
  yield* sql`DROP TABLE IF EXISTS factory_awaits`;
  yield* sql`DROP TABLE IF EXISTS factory_settlements`;
  yield* sql`DROP TABLE IF EXISTS factory_exports`;
  yield* sql`DROP TABLE IF EXISTS factory_launches`;
  yield* sql`DROP TABLE IF EXISTS factory_pending_renames`;
});
