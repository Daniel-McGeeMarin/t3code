import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`CREATE TABLE remote_delegation_intents (
    command_id TEXT PRIMARY KEY,
    launch_json TEXT NOT NULL,
    child_json TEXT
  )`;
  yield* sql`CREATE TABLE checkpoint_rollback_intents (
    thread_id TEXT PRIMARY KEY,
    plan_json TEXT NOT NULL,
    provider_thread_json TEXT,
    files_restored INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`CREATE TABLE relay_active_threads (
    environment_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    PRIMARY KEY (environment_id, thread_id)
  ) WITHOUT ROWID`;
});
