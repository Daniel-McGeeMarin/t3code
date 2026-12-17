import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  for (const table of ["factory_settlements", "factory_awaits", "factory_pending_renames"]) {
    yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0`;
    yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN next_attempt_at TEXT NOT NULL DEFAULT ''`;
    yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN dead_lettered_at TEXT`;
  }
  yield* sql`CREATE INDEX factory_pending_settlements ON factory_settlements(next_attempt_at,settled_at,thread_id)
    WHERE receipt_json IS NULL AND dead_lettered_at IS NULL`;
  yield* sql`CREATE INDEX factory_pending_delivery ON factory_awaits(next_attempt_at,deadline)
    WHERE done_at IS NULL AND dead_lettered_at IS NULL`;
});
