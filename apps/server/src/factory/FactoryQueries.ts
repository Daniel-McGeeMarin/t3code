import type {
  DecisionHits,
  FactoryLineage,
  FactoryRecall,
  LineageTreeNode,
  RecallMatchingNode,
  RecallLineageGroup,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { invalid } from "./ThreadLedger.ts";

interface ThreadRow extends Omit<LineageTreeNode, "depth" | "children" | "settled"> {
  readonly parent: string | null;
  readonly settled: number;
}
type Node = Omit<LineageTreeNode, "children"> & { children: Node[] };
function forest(rows: ReadonlyArray<ThreadRow>) {
  const byId = new Map(rows.map((row) => [row.threadId, row]));
  const nodes = new Map<string, Node>();
  const roots: Node[] = [];
  const family = new Map<string, Node>();
  for (const row of rows) {
    if (nodes.has(row.threadId)) continue;
    const pending: ThreadRow[] = [];
    const seen = new Set<string>();
    let cursor: ThreadRow | undefined = row;
    while (cursor && !nodes.has(cursor.threadId) && !seen.has(cursor.threadId)) {
      pending.push(cursor);
      seen.add(cursor.threadId);
      cursor = cursor.parent ? byId.get(cursor.parent) : undefined;
    }
    for (const { parent, settled, ...item } of pending.reverse()) {
      const ancestor = parent ? nodes.get(parent) : undefined;
      const node: Node = {
        ...item,
        settled: Boolean(settled),
        relationship: ancestor ? item.relationship : "root",
        depth: ancestor ? ancestor.depth + 1 : 0,
        children: [],
      };
      nodes.set(item.threadId, node);
      (ancestor?.children ?? roots).push(node);
      family.set(item.threadId, ancestor ? family.get(ancestor.threadId)! : node);
    }
  }
  return { roots, totalThreads: nodes.size, nodes, family };
}
export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const load = Effect.fn("FactoryQueries.load")(function* (threadId?: string) {
    // Follow native roots and explicit splits before doing any per-thread
    // message or run lookups. UNION visits a linked family just once, even
    // for a cycle. Match the shell's root expression index verbatim.
    const scope = !threadId
      ? sql``
      : sql`AND t.thread_id IN (
      WITH RECURSIVE members(id) AS (
        SELECT thread_id FROM orchestration_v2_projection_threads
          WHERE thread_id=${threadId} AND deleted_at IS NULL
        UNION
        SELECT coalesce(s.parent_id,json_extract(child.payload_json,'$.lineage.rootThreadId'))
          FROM members m JOIN orchestration_v2_projection_threads child ON child.thread_id=m.id
          LEFT JOIN factory_splits s ON s.child_id=m.id WHERE child.deleted_at IS NULL
        UNION
        SELECT child.thread_id FROM members m JOIN orchestration_v2_projection_threads child
          ON CASE WHEN json_valid(child.payload_json) THEN json_extract(child.payload_json, '$.lineage.rootThreadId') END=m.id
          WHERE child.deleted_at IS NULL
        UNION
        SELECT s.child_id FROM members m JOIN factory_splits s ON s.parent_id=m.id
      ) SELECT id FROM members
    )`;
    const rows = yield* sql<ThreadRow>`
      WITH counts AS (
        SELECT thread_id, sum(kind='artifact') artifacts, sum(kind IN ('want','open')) blockers,
          max(CASE WHEN kind='charter' THEN text END) charter
          FROM current_thread_ledger WHERE status='active' GROUP BY thread_id
      ), waiting AS (SELECT consumer,count(*) n FROM factory_awaits WHERE done_at IS NULL AND artifact_id IS NULL GROUP BY consumer)
      SELECT t.thread_id AS threadId,t.title,t.updated_at AS updatedAt,
        coalesce(s.parent_id,json_extract(t.payload_json,'$.lineage.parentThreadId')) parent,
        coalesce(s.relationship,json_extract(t.payload_json,'$.lineage.relationshipToParent'),'root') relationship,
        json_extract(t.payload_json,'$.settledOverride') IS 'settled' settled,
        CASE WHEN w.n>0 THEN 'waiting' ELSE coalesce((SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1),'idle') END status,
        coalesce(c.artifacts,0) activeArtifactCount, coalesce(c.blockers,0)+coalesce(w.n,0) openBlockers,
        coalesce(c.charter,(SELECT substr(json_extract(m.payload_json,'$.text'),1,240)
          FROM orchestration_v2_projection_messages m WHERE m.thread_id=t.thread_id AND m.role='user'
          AND json_extract(m.payload_json,'$.createdBy')='user' AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL
          AND json_extract(m.payload_json,'$.senderThreadId') IS NULL AND json_extract(m.payload_json,'$.linkedSender') IS NULL
          AND json_extract(m.payload_json,'$.notification') IS NULL
          ORDER BY m.created_at,m.rowid LIMIT 1)) latestCharter
      FROM orchestration_v2_projection_threads t LEFT JOIN factory_splits s ON t.thread_id=s.child_id
      LEFT JOIN counts c ON c.thread_id=t.thread_id LEFT JOIN waiting w ON t.thread_id=w.consumer
      WHERE t.deleted_at IS NULL ${scope} ORDER BY t.updated_at DESC,t.thread_id`;
    return forest(rows);
  });
  const lineage = Effect.fn("FactoryQueries.lineage")(function* (threadId?: string) {
    const { roots, totalThreads, family } = yield* load(threadId);
    if (threadId) {
      const root = family.get(threadId);
      const count = (node: Node): number =>
        1 + node.children.reduce((n, child) => n + count(child), 0);
      return { roots: root ? [root] : [], totalThreads: root ? count(root) : 0 };
    }
    return { roots, totalThreads } satisfies FactoryLineage;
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
        relationship: node.relationship,
        settled: node.settled,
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
  return { lineage, recall, decisions };
});
