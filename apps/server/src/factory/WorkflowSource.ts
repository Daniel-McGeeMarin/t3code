import type { WorkflowQuestion } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { digest, type Candidate, type Feed } from "./BoardProjection.ts";
import { generationOf } from "./PagerSource.ts";
import { reviewChoices } from "./ReviewBudgetService.ts";
import { nowIso } from "./ThreadLedger.ts";

const text = Schema.optional(Schema.NullOr(Schema.String));
const details = Schema.Struct({
  value: Schema.NonEmptyString,
  description: text,
  requireReason: Schema.optional(Schema.Boolean),
  recommended: Schema.optional(Schema.Boolean),
});
const instruction = {
  recommendation: text,
  recommendedChoice: text,
  consequenceOfDelay: text,
  deadline: text,
};
const request = Schema.Struct({
  title: text,
  kind: text,
  choices: Schema.optional(Schema.Array(Schema.Union([Schema.NonEmptyString, details]))),
  choiceDetails: Schema.optional(Schema.Array(details)),
  ...instruction,
  data: Schema.optional(Schema.Unknown),
});
const info = Schema.Struct({
  ...instruction,
  diagnosis: text,
  top_4_slots: Schema.optional(
    Schema.Array(Schema.Struct({ title: Schema.String, window_pt: text })),
  ),
});
// Display fields are optional. Invalid incident evidence must never turn
// a guarded question into an ordinary response.
const evidence = Schema.Struct({
  priority: text,
  incident_key: Schema.optional(Schema.NonEmptyString),
  incident_generation: Schema.optional(Schema.Union([Schema.NonEmptyString, Schema.Int])),
  reviewed_rev: Schema.optional(Schema.Int),
  evidence_rev: Schema.optional(Schema.Int),
});
const readEvidence = Schema.decodeUnknownOption(evidence);
const readRequest = Schema.decodeUnknownOption(request);
const readData = Schema.decodeUnknownOption(info);

export function question(q: WorkflowQuestion): Candidate {
  const body: typeof request.Type = Option.getOrElse(readRequest(q.request), () => ({}));
  const data: typeof info.Type = Option.getOrElse(readData(body.data), () => ({}));
  const preferred = body.recommendedChoice ?? data.recommendedChoice;
  const options = (body.choices ?? []).map((choice) => {
    const id = typeof choice === "string" ? choice : choice.value;
    const detail =
      typeof choice === "string" ? body.choiceDetails?.find((d) => d.value === id) : choice;
    return {
      id,
      label: detail?.description || id,
      requireReason: detail?.requireReason === true,
      recommended: preferred ? id === preferred : detail?.recommended === true,
    };
  });
  const decoded = readEvidence(Predicate.isObject(body.data) ? body.data : {});
  const binding: typeof evidence.Type = Option.getOrElse(decoded, () => ({}));
  const evidenceRev = binding.reviewed_rev ?? binding.evidence_rev;
  const key = binding.incident_key;
  const generation = binding.incident_generation;
  return {
    id: "workflow:" + digest(q.runId, q.name),
    ref: "workflow:" + q.runId,
    title: body.title || q.name,
    kind: "decision",
    links: q.thread ? [q.thread] : [],
    requiresIncident: (q.kind ?? body.kind) === "mitigation" || !!key || evidenceRev !== undefined,
    staleEvidence: Option.isNone(decoded) || (generation !== undefined && !key),
    recommendation:
      body.recommendation ||
      data.recommendation ||
      data.diagnosis ||
      data.top_4_slots
        ?.map((slot) => [slot.window_pt, slot.title].filter(Boolean).join(" · "))
        .join("\n") ||
      options.find((o) => o.recommended)?.label ||
      "",
    consequenceOfDelay:
      body.consequenceOfDelay ||
      data.consequenceOfDelay ||
      "The workflow stays paused until you answer.",
    deadlineAt: body.deadline || data.deadline || null,
    options,
    target: { type: "workflow", runId: q.runId, name: q.name },
    version: digest(q.askedAt, q.request),
    ...(evidenceRev !== undefined ? { evidenceRev } : {}),
    ...(key ? { incidentKey: key } : {}),
    ...(binding.priority ? { priority: binding.priority } : {}),
    ...(key && generation !== undefined ? { generation: generationOf(key, generation) } : {}),
  };
}

export const local = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const alerts = yield* sql<{
    threadId: string;
    title: string;
    reason: string | null;
    triggeredAt: string;
    source: string;
  }>`
    SELECT t.thread_id AS threadId, t.title, a.reason, a.triggered_at AS triggeredAt, a.source
      FROM thread_alerts a JOIN orchestration_v2_projection_threads t ON t.thread_id=a.thread_id
      WHERE t.deleted_at IS NULL AND t.archived_at IS NULL ORDER BY a.triggered_at`;
  const decisions = yield* sql<{
    threadId: string;
    title: string;
    token: string;
    retry: number;
  }>`
    SELECT t.thread_id AS threadId, t.title, d.token, d.choice IS 'finish' retry
      FROM review_decisions d JOIN orchestration_v2_projection_threads t ON d.thread_id=t.thread_id
      LEFT JOIN thread_stages s ON s.thread_id=d.thread_id
      WHERE (s.stage IS NULL OR s.stage NOT IN ('working','waiting'))
        AND t.is_factory=1
        AND (d.choice IS NULL OR (d.choice='finish' AND EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages m JOIN orchestration_v2_projection_runs r ON r.run_id=m.run_id
          WHERE m.message_id=d.token AND m.thread_id=t.thread_id AND r.completed_at IS NOT NULL
            AND r.ordinal=(SELECT max(ordinal) FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id))))
        AND t.deleted_at IS NULL AND t.archived_at IS NULL AND json_extract(t.payload_json,'$.settledAt') IS NULL
      AND json_extract(t.payload_json,'$.settledOverride') IS NOT 'settled'
      AND coalesce(json_extract(t.payload_json,'$.snoozedUntil'),'')<=${yield* nowIso} ORDER BY d.updated_at`;
  const waits = yield* sql<{
    threadId: string;
    title: string;
    deadlineAt: string;
    breached: number;
  }>`
    SELECT t.thread_id AS threadId, t.title, min(w.deadline) AS deadlineAt, max(w.breached_at IS NOT NULL OR w.deadline<=${yield* nowIso}) AS breached
      FROM factory_awaits w JOIN orchestration_v2_projection_threads t ON t.thread_id=w.consumer
      WHERE w.done_at IS NULL AND w.artifact_id IS NULL AND t.is_factory=1 AND t.deleted_at IS NULL AND t.archived_at IS NULL
      GROUP BY t.thread_id ORDER BY deadlineAt`;
  const rows: Candidate[] = [];
  for (const a of alerts) {
    const agent = a.source === "agent";
    rows.push({
      id: a.source + ":" + digest(a.threadId, a.triggeredAt),
      title: a.title,
      links: [{ threadId: a.threadId }],
      raisedAt: a.triggeredAt,
      kind: agent ? "needs_human" : "indeterminate",
      recommendation: a.reason || "This thread needs your attention.",
      ...(agent
        ? {
            target: { type: "clear", triggeredAt: a.triggeredAt },
            options: [
              { id: "clear", label: "Clear request", recommended: false, requireReason: false },
            ],
          }
        : {}),
    });
  }
  for (const d of decisions) {
    rows.push({
      id: "review:" + d.threadId,
      title: d.title,
      links: [{ threadId: d.threadId }],
      kind: "review_budget",
      target: { type: "review", token: d.token, retry: !!d.retry },
      version: d.token,
      options: reviewChoices,
    });
  }
  for (const w of waits)
    rows.push({
      id: "await:" + w.threadId,
      links: [{ threadId: w.threadId }],
      title: w.title,
      lane: "waiting",
      deadlineAt: w.deadlineAt,
      ...(w.breached ? { kind: "deadline", recommendation: "The artifact has not arrived." } : {}),
    });
  return { rows } satisfies Feed;
});
