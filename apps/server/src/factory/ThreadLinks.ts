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
    if (pager.incidents?.length) {
      const refs = pager.incidents.map((i) => "incident:" + i.generation);
      const chats = yield* sql<{ ref: string; thread_id: string }>`
        SELECT l.ref,l.thread_id FROM factory_launches l
        JOIN orchestration_v2_projection_threads t ON t.thread_id=l.thread_id
        WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
        AND l.ref IN (SELECT value FROM json_each(${encodeJson(refs)}))`;
      for (const chat of chats) resolved.set(chat.ref, ThreadId.make(chat.thread_id));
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
      if (id) resolved.set(ref, ThreadId.make(id));
    }
    return resolved;
  });
});
