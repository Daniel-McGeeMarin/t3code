import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Candidate, Feed } from "./BoardProjection.ts";
import { decode, isCurrent, type SourceIO } from "./SourceIO.ts";

const text = Schema.optional(Schema.NullOr(Schema.String));
const record = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  status: Schema.String,
  kind: text,
  source_key: text,
  source: text,
  handoff_id: text,
  handoff_deadline: text,
  updated_at: text,
  due_at: text,
  deadline: text,
  countdown_deadline: text,
  t3_thread_id: text,
  t3_environment_id: text,
  detail: text,
  t3_threads: Schema.optional(
    Schema.Array(Schema.Struct({ thread_id: Schema.String, environment_id: text })),
  ),
  attention_reasons: Schema.optional(Schema.Array(Schema.String)),
  blocking_contract: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        deadline: text,
        continuation_ref: Schema.optional(Schema.Struct({ t3_thread_id: text })),
      }),
    ),
  ),
});
const records = Schema.Array(record);
const board = decode(
  "Check-In",
  Schema.Struct({
    ok: Schema.Literal(true),
    generated_at: Schema.String,
    now_slots: records,
    blocked_countdowns: records,
    needs_you: records,
    slot_cap: Schema.Struct({ main_used: Schema.Int, main_cap: Schema.Int }),
  }),
);
const incoming = decode("Handoffs", Schema.Struct({ ok: Schema.Literal(true), handoffs: records }));
const outgoing = decode("Handoffs", Schema.Struct({ ok: Schema.Literal(true), todos: records }));

function candidate(row: typeof record.Type, prefix: string) {
  const primary = row.t3_thread_id || row.blocking_contract?.continuation_ref?.t3_thread_id;
  const links = [
    ...(primary ? [{ threadId: primary, environmentId: row.t3_environment_id }] : []),
    ...(row.t3_threads ?? []).map((link) => ({
      threadId: link.thread_id,
      environmentId: link.environment_id,
    })),
  ];
  return {
    id: prefix + ":" + row.id,
    links,
    title: row.title,
    ...(row.handoff_id || row.source === "handoff"
      ? { ref: "handoff:" + (row.handoff_id || row.id) }
      : {}),
    deadlineAt:
      row.handoff_deadline ||
      row.countdown_deadline ||
      row.blocking_contract?.deadline ||
      row.due_at ||
      row.deadline ||
      null,
    version: row.updated_at ?? "",
    ...(row.kind === "incident" && row.source_key?.startsWith("pager:")
      ? { generation: row.source_key.slice(6) }
      : {}),
  };
}

export const read = Effect.fn("CheckInSource.read")(function* (io: SourceIO, now: string) {
  const data = yield* io.hub("todos", "board", "--owner", "dan").pipe(Effect.flatMap(board));
  const rows = new Map<string, Candidate>();
  for (const row of data.now_slots) {
    rows.set(row.id, { ...candidate(row, "todo"), lane: "now" });
  }
  for (const row of data.blocked_countdowns) {
    rows.set(row.id, { ...candidate(row, "todo"), lane: "waiting" });
  }
  for (const row of data.needs_you) {
    const reasons = row.attention_reasons ?? [];
    const late = reasons.includes("deadline_breached");
    const incident = reasons.includes("inactive_incident") || reasons.includes("incident_overflow");
    if (!late && !incident && !reasons.includes("newly_unblocked")) continue;
    rows.set(row.id, {
      ...rows.get(row.id),
      ...candidate(row, "todo"),
      kind: late ? "deadline" : "decision",
      recommendation: late
        ? "Complete or reschedule this commitment."
        : incident
          ? "Assign a responder."
          : "Resume the unblocked work.",
    });
  }
  return {
    rows: [...rows.values()],
    asOf: data.generated_at,
    status: isCurrent(now, data.generated_at) ? "fresh" : "stale",
    capacity: { used: data.slot_cap.main_used, cap: data.slot_cap.main_cap },
  } satisfies Feed;
});

export const handoffs = Effect.fn("CheckInSource.handoffs")(function* (io: SourceIO) {
  const { handoffs } = yield* io
    .hub("handoffs", "list", "--from", "ben", "--status", "open")
    .pipe(Effect.flatMap(incoming));
  return {
    rows: handoffs
      .filter((h) => h.status === "queued")
      .map((row): Candidate => ({
        ...candidate(row, "handoff"),
        kind: "handoff",
        recommendation: row.detail || "Acknowledge this handoff.",
        consequenceOfDelay: "The sender is waiting for confirmation.",
        target: { type: "handoff", handoffId: row.id },
        options: [{ id: "ack", label: "Acknowledge", recommended: true, requireReason: false }],
      })),
  } satisfies Feed;
});

export const waiting = Effect.fn("CheckInSource.waiting")(function* (io: SourceIO) {
  const { todos } = yield* io
    .hub("ben", "list", "--from", "dan", "--status", "open")
    .pipe(Effect.flatMap(outgoing));
  return {
    rows: todos
      .filter((row) => row.status !== "done")
      .map((row): Candidate => ({
        ...candidate(row, "outgoing"),
        lane: "waiting",
      })),
  } satisfies Feed;
});
