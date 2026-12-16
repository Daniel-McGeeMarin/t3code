import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { Entry, Feed } from "./BoardProjection.ts";
import { encodeJson } from "./ThreadLedger.ts";

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return Effect.fn("ThreadLinks.resolve")(function* (
    environmentId: EnvironmentId,
    rows: readonly Entry[],
    pager: Feed,
  ) {
    const resolved = new Map<string, ThreadId>();
    // The agent step records its thread at launch. The pager learns it only
    // after the first turn finishes. A later repair step has its own chat.
    if (pager.incidentRunKeys?.size) {
      const chats = yield* sql<{ generation: string; thread_id: string }>`
        SELECT fire.key AS generation, step.thread_id
        FROM json_each(${encodeJson(Object.fromEntries(pager.incidentRunKeys))}) AS fire
        CROSS JOIN workflow_runs AS run
          ON run.workflow = 'incident' AND run.idempotency_key = fire.value
        JOIN workflow_steps AS step ON step.rowid = (
          SELECT rowid FROM workflow_steps
          WHERE run_id = run.run_id AND kind = 'agent' AND thread_id GLOB 'workflow:*'
            AND name NOT GLOB 'stage1-*' AND name NOT GLOB 'repair-*'
            AND name NOT GLOB 'fix-*' AND name NOT GLOB 'root-cause-pr*'
          ORDER BY started_at DESC, rowid DESC LIMIT 1
        )
        JOIN orchestration_v2_projection_threads t ON t.thread_id = step.thread_id
        WHERE (step.environment_id IS NULL OR step.environment_id = ${environmentId})
          AND t.deleted_at IS NULL AND t.archived_at IS NULL`;
      for (const chat of chats)
        resolved.set("incident:" + chat.generation, ThreadId.make(chat.thread_id));
    }
    const candidates = new Map<string, string[]>();
    for (const row of rows) {
      const ids = candidates.get(row.ref) ?? [];
      for (const link of row.links ?? []) {
        if (link.environmentId && link.environmentId !== environmentId) continue;
        // Check-In keeps prior diagnoses. A pending question names the current discussion.
        if (row.source === "workflows") ids.unshift(link.threadId);
        else ids.push(link.threadId);
      }
      candidates.set(row.ref, ids);
    }
    for (const [generation, chats] of pager.incidentThreadIds ?? []) {
      const ref = "incident:" + generation;
      candidates.set(ref, [...(candidates.get(ref) ?? []), ...chats]);
    }
    const ids = [...new Set([...candidates.values()].flat())];
    if (!ids.length) return resolved;
    const active = yield* sql<{ thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL AND thread_id IN (SELECT value FROM json_each(${encodeJson(ids)}))`;
    const available = new Set(active.map((t) => t.thread_id));
    for (const [ref, ids] of candidates) {
      const id = ids.find((candidate) => available.has(candidate));
      if (id && !resolved.has(ref)) resolved.set(ref, ThreadId.make(id));
    }
    return resolved;
  });
});
