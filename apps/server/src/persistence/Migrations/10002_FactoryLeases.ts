import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE factory_boots (
    environment_id TEXT PRIMARY KEY, generation INTEGER NOT NULL
  )`;
  // Retain terminal rows. A stale outbox entry must never see an unbound thread.
  yield* sql`CREATE TABLE factory_leases (
    thread_id TEXT PRIMARY KEY, environment_id TEXT NOT NULL,
    factory_task_id TEXT NOT NULL, lease_id TEXT NOT NULL UNIQUE,
    fencing_token INTEGER NOT NULL, attempt_num INTEGER NOT NULL,
    autonomy TEXT NOT NULL, branch_name TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'launching', lease_json TEXT NOT NULL,
    seq INTEGER NOT NULL DEFAULT 0, pending_json TEXT,
    cursor TEXT NOT NULL DEFAULT '', diff TEXT, progress TEXT,
    receipt_json TEXT
  )`;
  yield* sql`CREATE INDEX factory_leases_active ON factory_leases(environment_id,state)`;
  yield* sql`CREATE TABLE factory_commands (
    lease_id TEXT NOT NULL, command_id TEXT NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (lease_id,command_id)
  )`;
});
