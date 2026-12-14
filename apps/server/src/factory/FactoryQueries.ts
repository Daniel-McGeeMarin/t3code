import type {
  DecisionHits,
  FactoryRecall,
  RecallMatchingNode,
  RecallLineageGroup,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { invalid } from "./ThreadLedger.ts";

interface ThreadRow {
  readonly threadId: string;
  readonly title: string;
  readonly relationship: RecallMatchingNode["relationship"];
  readonly parent: string | null;
  readonly settled: number;
  readonly status: string;
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const load = Effect.fn("FactoryQueries.recallRoots")(function* () {
    const rows = yield* sql<ThreadRow>`
      SELECT t.thread_id AS threadId,t.title,
        coalesce(s.parent_id,json_extract(t.payload_json,'$.lineage.parentThreadId')) parent,
        coalesce(s.relationship,json_extract(t.payload_json,'$.lineage.relationshipToParent'),'root') relationship,
        json_extract(t.payload_json,'$.settledOverride') IS 'settled' settled,
        CASE WHEN EXISTS (SELECT 1 FROM factory_awaits w WHERE w.consumer=t.thread_id AND w.done_at IS NULL AND w.artifact_id IS NULL)
          THEN 'waiting' ELSE coalesce((SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1),'idle') END status
      FROM orchestration_v2_projection_threads t LEFT JOIN factory_splits s ON t.thread_id=s.child_id
      WHERE t.deleted_at IS NULL ORDER BY t.updated_at DESC,t.thread_id`;
    const nodes = new Map(rows.map((row) => [row.threadId, row]));
    const family = new Map<string, ThreadRow>();
    for (const row of rows) {
      const path = new Set<string>();
      let root = row;
      while (root.parent && !path.has(root.threadId)) {
        const parent = nodes.get(root.parent);
        if (!parent || family.has(root.threadId)) break;
        path.add(root.threadId);
        root = parent;
      }
      const ancestor = family.get(root.threadId) ?? root;
      family.set(root.threadId, ancestor);
      for (const id of path) family.set(id, ancestor);
    }
    return { nodes, family };
  });
  const recall = Effect.fn("FactoryQueries.recall")(function* (query: string) {
    const q = query.trim().toLowerCase();
    if (!q || q.length > 240) return yield* invalid("Enter a search query up to 240 characters.");
    const start = yield* Clock.currentTimeMillis;
    const { nodes, family } = yield* load();
    type Hit = Omit<RecallMatchingNode, "threadTitle" | "settled" | "relationship"> & {
      weight: number;
    };
    const matches = yield* sql<Hit>`
      WITH hits(threadId,entryId,kind,body,date,messageId,turn,weight) AS (
        SELECT thread_id,id,kind,text,created_at,evidence_message_id,evidence_turn,
          CASE WHEN status!='active' THEN 0.5 WHEN basis='human_ratified' THEN 4 WHEN basis='measured' THEN 3 ELSE 2 END
        FROM current_thread_ledger WHERE instr(lower(text),${q})>0
        UNION ALL
        SELECT thread_id,NULL,'title',title,updated_at,NULL,NULL,2 FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL AND instr(lower(title),${q})>0
        UNION ALL
        SELECT m.thread_id,NULL,m.role,m.search_text,m.created_at,m.message_id,r.ordinal,
          CASE WHEN json_extract(m.payload_json,'$.createdBy')='user' THEN 2 ELSE 1 END
          FROM orchestration_v2_projection_messages m LEFT JOIN orchestration_v2_projection_runs r ON m.run_id=r.run_id
          WHERE m.streaming=0 AND instr(lower(m.search_text),${q})>0
      )
      SELECT threadId,entryId,kind,substr(body,max(1,instr(lower(body),${q})-64),240) snippet,date,messageId,turn,weight
      FROM hits ORDER BY date DESC LIMIT 1000`;
    const groups = new Map<string, RecallLineageGroup & { matchingNodes: RecallMatchingNode[] }>();
    for (const { weight, ...hit } of matches) {
      const node = nodes.get(hit.threadId);
      const root = family.get(hit.threadId);
      if (!node || !root) continue;
      const score = weight / (1 + Math.max(0, start - Date.parse(hit.date)) / 2_592_000_000);
      const topHit = {
        ...hit,
        threadTitle: node.title,
        relationship: node === root ? ("root" as const) : node.relationship,
        settled: Boolean(node.settled),
      };
      const group = groups.get(root.threadId);
      const matchingNodes = group?.matchingNodes ?? [];
      matchingNodes.push(topHit);
      if (!group || score > group.authorityScore)
        groups.set(root.threadId, {
          rootThreadId: root.threadId,
          rootTitle: root.title,
          latestStatus: root.status,
          authorityScore: score,
          topHit,
          matchingNodes,
        });
    }
    return {
      groups: [...groups.values()].sort((a, b) => b.authorityScore - a.authorityScore),
      elapsedMs: (yield* Clock.currentTimeMillis) - start,
    } satisfies FactoryRecall;
  });
  // Palette queries run as the user types. Search only decisions and load
  // their thread titles, without walking the entire message archive.
  const decisions = Effect.fn("FactoryQueries.decisions")(function* (query: string) {
    const q = query.trim().toLowerCase();
    if (!q || q.length > 240) return [];
    return yield* sql<DecisionHits[number]>`
      SELECT l.id,l.thread_id AS threadId,t.title AS threadTitle,l.text,
        l.evidence_message_id AS evidenceMessageId,l.created_at AS createdAt
      FROM current_thread_ledger l JOIN orchestration_v2_projection_threads t ON t.thread_id=l.thread_id
      WHERE t.deleted_at IS NULL AND l.status='active' AND l.kind='decision'
        AND (instr(lower(l.text),${q})>0 OR instr(lower(t.title),${q})>0)
      ORDER BY l.created_at DESC LIMIT 8`;
  });
  return { recall, decisions };
});
