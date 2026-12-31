import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

// A rollback to the previous build deletes this migration's receipt but keeps its columns, so the
// next upgrade runs it again.
const addColumnIfMissing = Effect.fn("addColumnIfMissing")(function* (
  table: string,
  column: string,
  definition: string,
) {
  const sql = yield* SqlClient.SqlClient;
  const existing = yield* sql`SELECT 1 FROM pragma_table_info(${table}) WHERE name = ${column}`;
  if (existing.length > 0) return;
  yield* sql`ALTER TABLE ${sql(table)} ADD COLUMN ${sql(column)} ${sql.literal(definition)}`;
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* addColumnIfMissing("factory_leases", "revoked_at", "INTEGER");
  // Epoch 0 puts leases revoked before this column past the deadline, so their slots free at boot.
  yield* sql`UPDATE factory_leases SET revoked_at = 0 WHERE state = 'revoked' AND revoked_at IS NULL`;
  yield* sql`CREATE TABLE IF NOT EXISTS server_boot_generations (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    generation INTEGER NOT NULL
  )`;
  yield* Effect.forEach(
    [
      "orchestration_v2_projection_turn_items",
      "orchestration_v2_projection_provider_threads",
      "orchestration_v2_projection_runtime_requests",
      "orchestration_v2_projection_subagents",
      "orchestration_v2_effect_outbox",
    ],
    (table) => addColumnIfMissing(table, "boot_generation", "INTEGER"),
    { discard: true },
  );
});
