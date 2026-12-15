import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`DROP TRIGGER IF EXISTS end_focus_override`;
  yield* sql`DROP INDEX IF EXISTS focus_overrides_thread`;
  yield* sql`DROP TABLE IF EXISTS focus_overrides`;
  yield* sql`DROP TABLE IF EXISTS thread_checkin_links`;
  yield* sql`ALTER TABLE thread_stages ADD COLUMN waiting_on_kind TEXT CHECK(waiting_on_kind IS NULL OR waiting_on_kind IN ('todo','delegate','pr','ci','thread'))`;
  yield* sql`ALTER TABLE thread_stages ADD COLUMN waiting_on_ref TEXT`;
  yield* sql`CREATE TRIGGER sync_thread_stage_mode AFTER UPDATE OF interaction_mode ON orchestration_v2_projection_threads
    WHEN new.interaction_mode <> old.interaction_mode
      AND new.deleted_at IS NULL AND new.archived_at IS NULL
      AND new.thread_id NOT GLOB 'workflow:*'
      AND json_extract(new.payload_json,'$.workflowRun') IS NULL
      AND json_extract(new.payload_json,'$.lineage.parentThreadId') IS NULL
      AND json_extract(new.payload_json,'$.delegatedFrom') IS NULL
    BEGIN
      UPDATE thread_stages
      SET stage = CASE WHEN new.interaction_mode = 'plan' THEN 'plan' ELSE 'working' END,
          waiting_on = NULL,
          waiting_on_kind = NULL,
          waiting_on_ref = NULL,
          check_after = NULL,
          verdict = NULL,
          what_changed = NULL,
          verified = NULL,
          risk = NULL,
          decision_needed = NULL,
          updated_at = new.updated_at
      WHERE thread_id = new.thread_id
        AND ((new.interaction_mode = 'plan' AND stage = 'working')
          OR (new.interaction_mode = 'default' AND stage = 'plan'));
    END`;
});
