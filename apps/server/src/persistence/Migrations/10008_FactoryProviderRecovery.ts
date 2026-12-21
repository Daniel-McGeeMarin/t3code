import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`ALTER TABLE factory_leases ADD COLUMN provider_retry_json TEXT`;
  yield* sql`ALTER TABLE factory_leases ADD COLUMN exhausted_run_id TEXT`;
  yield* sql`CREATE TRIGGER factory_clear_provider_retry AFTER UPDATE OF state,lease_id ON factory_leases
    WHEN NEW.state <> 'active' OR NEW.lease_id <> OLD.lease_id
    BEGIN
      UPDATE factory_leases SET provider_retry_json=NULL, exhausted_run_id=NULL WHERE thread_id=NEW.thread_id;
    END`;
});
