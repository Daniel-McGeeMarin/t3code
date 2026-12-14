import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type { Entry } from "./BoardProjection.ts";
import { encodeJson } from "./ThreadLedger.ts";

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return Effect.fn("ThreadLinks.resolve")(function* (
    environmentId: EnvironmentId,
    rows: readonly Entry[],
  ) {
    const resolved = new Map<string, ThreadId>();
    if (rows.length === 0) return resolved;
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
    const ids = [...new Set([...candidates.values()].flat())];
    if (!ids.length) return resolved;
    const active = yield* sql<{ thread_id: string }>`
      SELECT thread_id FROM orchestration_v2_projection_threads
      WHERE deleted_at IS NULL AND archived_at IS NULL AND thread_id IN (SELECT value FROM json_each(${encodeJson(ids)}))`;
    const available = new Set(active.map((t) => t.thread_id));
    for (const [ref, ids] of candidates) {
      const id = ids.find((candidate) => available.has(candidate));
      if (id) resolved.set(ref, ThreadId.make(id));
    }
    return resolved;
  });
});
