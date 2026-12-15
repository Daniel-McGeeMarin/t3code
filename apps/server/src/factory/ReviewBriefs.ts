import {
  ThreadId,
  hasChangeSummary,
  isReportAcknowledgement,
  type FocusStage,
  type EnvironmentId,
  type FactoryGraphReport,
  type FocusOverview,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { inferredStage } from "./ThreadStages.ts";
import { type Todo } from "./GraphSource.ts";
import { FactoryError, encodeJson } from "./ThreadLedger.ts";

interface Evidence {
  readonly title: string;
  readonly threadId: string;
  readonly runId: string | null;
  readonly charter: string | null;
  readonly artifact: string | null;
  readonly risk: string | null;
  readonly answer: string;
}

const trace =
  /^\s*(?:<\|(?:assistant|channel|start|message|end)\||(?:assistant\s+)?to=(?:functions|mcp__|tools|multi_tool_use|container)[.\w]*\b|(?:functions|tools)\.[\w_]+\s*(?:[({]|$)|\[(?:tool (?:call|result)|T3 Code:)|(?:tool_call|tool_result|function_call)\b|(?:Chunk identifier|Wall time|Process exited with code|Original token count):)/i;
export function cleanReport(value: string) {
  const lines: string[] = [];
  let skipTrace = false;
  for (const line of value.split(/\r?\n/)) {
    if (trace.test(line)) {
      skipTrace = true;
      continue;
    }
    if (skipTrace && /^(?:\s*[{}[\]"]|(?:analysis|commentary|final|json)\s*$)/i.test(line))
      continue;
    skipTrace = false;
    if (!isReportAcknowledgement(line)) lines.push(line);
  }
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
function compact(content: string, limit: number) {
  const line = cleanReport(content);
  return line.length > limit ? line.slice(0, limit - 1).trimEnd() + "…" : line;
}
function overview(e: Evidence, t?: Todo, report?: FactoryGraphReport): FocusOverview {
  const answer = report?.body || e.answer;
  // Match labels on their own, preserving the Markdown inside each section.
  const labels = {
    changed: /^(?:what changed|changes|result|summary|verdict)\b/i,
    risk: /^(?:(?:sharpest|main|remaining|biggest|known) )?(?:risks?|caveats?|limitations?|blockers?)\b/i,
    verified: /^(?:verified(?: status)?|verification|checks|testing|tests)\b/i,
    close: /^safe to close\b/i,
  };
  const lines = answer.split(/\r?\n/);
  const sections = lines.map((raw) => {
    const line = raw.replace(/^\s*(?:#{1,6}\s+|>\s*|[-+*]\s+|\d+[.)]\s+)*(?:\*\*)?/, "");
    for (const [key, label] of Object.entries(labels)) {
      const match = label.exec(line);
      if (!match) continue;
      const rest = line.slice(match[0].length).replace(/^\*\*/, "").trimStart();
      if (key === "close" && !/^[:–—-]/.test(rest)) continue;
      const text = rest.replace(/^[:–—-](?:\*\*)?\s*/, "");
      return { key, text };
    }
    return null;
  });
  const field = (key: keyof typeof labels) => {
    const i = sections.findIndex((section) => section?.key === key);
    if (i < 0) return "";
    let end = i + 1;
    while (end < lines.length && !sections[end] && !/^\s*#{1,6}\s/.test(lines[end]!)) end++;
    return [sections[i]!.text, ...lines.slice(i + 1, end)].join("\n").trim();
  };
  const changed = field("changed");
  const risk = field("risk");
  const verified = field("verified");
  const close = field("close").replaceAll("**", "");
  const explicitClose = /^yes[.!]?$/i.test(close) ? true : /^no[.!]?$/i.test(close) ? false : null;

  return {
    threadId: ThreadId.make(e.threadId),
    runId: e.runId,
    goal: compact(e.charter || t?.description || t?.title || e.title, 180),
    whatChanged: compact(
      report?.summary ||
        t?.report_summary ||
        changed ||
        (t?.kind === "errand" ? answer : "") ||
        e.artifact ||
        t?.t3_summary ||
        "No change summary recorded.",
      260,
    ),
    verifiedStatus: compact(
      report?.verifiedStatus || verified || "Verification not recorded.",
      160,
    ),
    sharpestRisk: compact(e.risk || risk || "No risk recorded.", 180),
    safeToClose: e.risk ? false : (report?.safeToClose ?? explicitClose),
  };
}

export const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const evidence = Effect.fn("ReviewBriefs.evidence")(function* (
    ids: readonly string[],
    scope: "current" | "history",
  ) {
    if (!ids.length) return [];
    const keys = encodeJson(ids);
    const details = yield* sql<Omit<Evidence, "answer">>`
      SELECT t.thread_id threadId,t.title,
        (SELECT r.run_id FROM orchestration_v2_projection_runs r WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) runId,
        coalesce((SELECT l.text FROM current_thread_ledger l WHERE l.thread_id=t.thread_id AND l.status='active' AND l.kind='charter' ORDER BY seq DESC LIMIT 1),
          (SELECT substr(json_extract(m.payload_json,'$.text'),1,240) FROM orchestration_v2_projection_messages m
            WHERE m.thread_id=t.thread_id AND m.role='user' AND json_extract(m.payload_json,'$.createdBy')='user'
              AND json_extract(m.payload_json,'$.senderThreadId') IS NULL AND json_extract(m.payload_json,'$.linkedSender') IS NULL
              AND json_extract(m.payload_json,'$.notification') IS NULL AND json_extract(m.payload_json,'$.scheduledTaskId') IS NULL
            ORDER BY m.created_at,m.rowid LIMIT 1)) charter,
        (SELECT l.text FROM current_thread_ledger l WHERE l.thread_id=t.thread_id AND l.status='active' AND l.kind='artifact' ORDER BY seq DESC LIMIT 1) artifact,
        (SELECT l.text FROM current_thread_ledger l WHERE l.thread_id=t.thread_id AND l.status='active' AND l.kind IN ('open','want') ORDER BY seq DESC LIMIT 1) risk
      FROM orchestration_v2_projection_threads t
      WHERE t.deleted_at IS NULL AND t.thread_id IN (SELECT value FROM json_each(${keys}))`;
    // Phase and delivery live on turn items. Prefer that evidence over
    // guessing which provider messages are mid-turn narration. Older messages
    // may not have a corresponding turn item at all.
    const targets = encodeJson(details.map(({ threadId, runId }) => [threadId, runId]));
    const currentRun =
      scope === "current" ? sql`AND m.run_id IS json_extract(k.value,'$[1]')` : sql``;
    const messages = yield* sql<{ threadId: string; body: string }>`
      SELECT msg.thread_id threadId,substr(json_extract(msg.payload_json,'$.text'),1,64000) body
      FROM json_each(${targets}) k CROSS JOIN orchestration_v2_projection_messages msg
      ON msg.rowid IN (
        SELECT m.rowid FROM orchestration_v2_projection_messages m
        WHERE m.thread_id=json_extract(k.value,'$[0]') ${currentRun} AND m.streaming=0 AND m.role='assistant'
          AND json_extract(m.payload_json,'$.notification') IS NULL
          AND json_extract(m.payload_json,'$.senderThreadId') IS NULL
          AND json_extract(m.payload_json,'$.linkedSender') IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM orchestration_v2_projection_turn_items item
            WHERE item.thread_id=m.thread_id AND item.type IN ('user_message','assistant_message')
              AND json_valid(item.payload_json) AND json_extract(item.payload_json,'$.messageId')=m.message_id
              AND (json_extract(item.payload_json,'$.phase') IN ('commentary','partial_answer')
                OR json_extract(item.payload_json,'$.delivery')='async')
          )
        ORDER BY m.created_at DESC,m.rowid DESC LIMIT 8
      ) ORDER BY msg.created_at DESC,msg.rowid DESC`;
    const answers = new Map<string, string>();
    for (const message of messages) {
      if (answers.has(message.threadId) || !message.body) continue;
      const body = cleanReport(message.body);
      if (body) answers.set(message.threadId, body);
    }
    return details.map((d) => ({ ...d, answer: answers.get(d.threadId) ?? "" }));
  });

  // A completed run is immutable. Poll only identities, ledger changes and linked
  // task revisions. No transcript is read when opening a cached overview.
  let cache = new Map<string, { key: string; value: FocusOverview }>();
  const summaries = Effect.fn("ReviewBriefs.summaries")(function* (
    linked: ReadonlyMap<string, Todo>,
    reports: ReadonlyMap<string, FactoryGraphReport>,
    stages: readonly FocusStage[],
  ) {
    const requested = [...linked]
      .filter(([, t]) => t.execution?.phase === "ready_for_review" || t.status === "review_pending")
      .map(([id]) => id);
    const packets = stages.flatMap((s): FocusOverview[] =>
      s.stage === "review"
        ? [
            {
              threadId: s.threadId,
              runId: s.runId,
              goal: linked.get(s.threadId)?.title ?? "",
              verdict: s.verdict!,
              whatChanged: s.whatChanged!,
              verifiedStatus: s.verified ?? "",
              sharpestRisk: s.risk ?? "",
              ...(s.decisionNeeded ? { decisionNeeded: s.decisionNeeded } : {}),
              safeToClose: null,
            },
          ]
        : [],
    );
    // Workflow steps also finish with summaries. Only explicit packets or linked review
    // requests make them human review candidates.
    const completed = yield* sql<{
      id: string;
      runId: string | null;
      updatedAt: string;
      ledger: number;
      transitions: number;
    }>`
      SELECT t.thread_id id,r.run_id runId,t.updated_at updatedAt,
        (SELECT max(l.seq) FROM thread_ledger l WHERE l.thread_id=t.thread_id) ledger,
        (SELECT count(*) FROM ledger_transitions l WHERE l.thread_id=t.thread_id) transitions
      FROM orchestration_v2_projection_threads t
      LEFT JOIN thread_checkin_links l ON l.thread_id=t.thread_id
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id=(
        SELECT last.run_id FROM orchestration_v2_projection_runs last WHERE last.thread_id=t.thread_id ORDER BY last.ordinal DESC LIMIT 1)
      WHERE NOT EXISTS (SELECT 1 FROM thread_stages s WHERE s.thread_id=t.thread_id)
        AND t.archived_at IS NULL AND t.deleted_at IS NULL AND json_extract(t.payload_json,'$.settledOverride') IS NOT 'settled'
        AND json_extract(t.payload_json,'$.settledAt') IS NULL AND
        (r.status='completed' OR r.run_id IS NULL) AND
        ((r.status='completed' AND t.interaction_mode<>'plan' AND ${inferredStage(sql)} IS NULL
          AND t.thread_id NOT GLOB 'workflow:*' AND json_extract(t.payload_json,'$.workflowRun') IS NULL)
          OR t.thread_id IN (SELECT value FROM json_each(${encodeJson(requested)})))
      ORDER BY r.completed_at DESC`;
    const next = new Map<string, { key: string; value: FocusOverview }>();
    const needed = new Map<string, string>();
    for (const row of completed) {
      const t = linked.get(row.id);
      const key = encodeJson([
        row.runId,
        row.updatedAt,
        row.ledger,
        row.transitions,
        t?.id,
        t?.revision,
        t?.report_ref,
        t?.report_summary,
        reports.has(t?.report_ref ?? ""),
      ]);
      const prior = cache.get(row.id);
      if (prior?.key === key) next.set(row.id, prior);
      else needed.set(row.id, key);
    }
    for (const e of yield* evidence([...needed.keys()], "current")) {
      const task = linked.get(e.threadId);
      next.set(e.threadId, {
        key: needed.get(e.threadId)!,
        value: overview(e, task, reports.get(task?.report_ref ?? "")),
      });
    }
    cache = next;
    const pending = new Set(requested);
    return [
      ...packets,
      ...[...next.values()]
        .map((c) => c.value)
        .filter((o) => pending.has(o.threadId) || hasChangeSummary(o.whatChanged)),
    ];
  });
  const fallback = Effect.fn("ReviewBriefs.fallback")(function* (
    environmentId: EnvironmentId,
    task: Todo,
    threadId?: string,
  ) {
    const [row] = yield* evidence(threadId ? [threadId] : [], "history");
    const body =
      row?.answer ||
      [task.report_summary || task.completion_note, row?.artifact, row?.risk]
        .filter(Boolean)
        .join("\n\n");
    if (!body)
      return yield* new FactoryError({
        status: 404,
        message: "No report has been recorded for this task.",
      });
    const brief = row ? overview(row, task) : null;
    const tier = /\[(1m|5m|15m)\]/i.exec(body)?.[1]?.toLowerCase();
    return {
      nodeId: task.id,
      environmentId,
      source: "ledger",
      tier: tier === "15m" || tier === "5m" ? tier : "1m",
      body,
      summary: task.report_summary || brief?.whatChanged || compact(body, 240),
      verifiedStatus: brief?.verifiedStatus ?? null,
      safeToClose: brief?.safeToClose ?? null,
    } satisfies FactoryGraphReport;
  });
  return { summaries, fallback };
});
