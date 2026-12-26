import { taskDomain } from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Candidate, Feed } from "./BoardProjection.ts";
import { decode, isCurrent, type SourceIO } from "./SourceIO.ts";

const text = Schema.optional(Schema.NullOr(Schema.String));
export const record = Schema.Struct({
  id: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  owner: text,
  status: Schema.String,
  kind: text,
  domain: text,
  priority: text,
  triage_state: text,
  active_slot: Schema.optional(Schema.NullOr(Schema.Union([Schema.Int, Schema.String]))),
  queue_top_at: text,
  crammed_at: text,
  incident_capacity: text,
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
  mode: text,
  execution: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        attempt_id: text,
        environment_id: text,
        thread_id: text,
        phase: Schema.Literals([
          "idle",
          "starting",
          "working",
          "proving",
          "ready_for_review",
          "completed",
        ]),
      }),
    ),
  ),
  t3_threads: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          thread_id: Schema.String,
          environment_id: text,
          role: text,
          thread_title: text,
          url: text,
        }),
      ),
    ),
  ),
  attention_reasons: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
  blocking_contract: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        deadline: text,
        continuation_ref: Schema.optional(Schema.NullOr(Schema.Struct({ t3_thread_id: text }))),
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
    intake_count: Schema.optional(Schema.Int),
    slot_cap: Schema.Struct({
      main_used: Schema.Int,
      main_cap: Schema.Int,
      incident_borrowed: Schema.optionalKey(Schema.Int),
    }),
  }),
);
const incoming = decode("Handoffs", Schema.Struct({ ok: Schema.Literal(true), handoffs: records }));
const outgoing = decode("Handoffs", Schema.Struct({ ok: Schema.Literal(true), todos: records }));

function candidate(row: typeof record.Type, prefix: string) {
  const primary =
    row.execution?.thread_id ||
    row.t3_thread_id ||
    row.blocking_contract?.continuation_ref?.t3_thread_id;
  const links = [
    ...(primary
      ? [
          {
            threadId: primary,
            environmentId: row.execution?.thread_id
              ? row.execution.environment_id
              : row.t3_environment_id,
          },
        ]
      : []),
    ...(row.t3_threads ?? []).map((link) => ({
      threadId: link.thread_id,
      environmentId: link.environment_id,
    })),
  ];
  return {
    id: prefix + ":" + row.id,
    nodeId: row.id,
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

export const read = Effect.fn("CheckInSource.read")(function* (
  io: SourceIO,
  now: string,
  factoryEnabled = false,
) {
  const data = yield* io.board.pipe(Effect.flatMap(board));
  const rows = new Map<string, Candidate>();
  const slots = new Map<number, string>();
  const countdowns = new Set(data.blocked_countdowns.map((row) => row.id));
  for (const row of [...data.now_slots, ...data.blocked_countdowns, ...data.needs_you]) {
    if (
      row.triage_state === "parked" ||
      row.status === "done" ||
      row.status === "snoozed" ||
      row.status === "trashed"
    )
      continue;
    const entry = candidate(row, "todo");
    if (row.kind === "incident") {
      // Preserve diagnosis links even for overflow. Only the pager or a bound workflow
      // can supply the actual decision and its current evidence.
      if (entry.generation)
        rows.set(row.id, {
          ...entry,
          ...(row.priority ? { priority: row.priority } : {}),
        });
      continue;
    }
    const domain = taskDomain(row);
    if (factoryEnabled || domain !== "factory") continue;
    const slot = Number(row.active_slot);
    const active =
      row.kind !== "errand" &&
      Number.isInteger(slot) &&
      slot >= 1 &&
      slot <= 4 &&
      (!slots.has(slot) || slots.get(slot) === row.id);
    if (active) slots.set(slot, row.id);
    const reasons = row.attention_reasons ?? [];
    const late =
      reasons.includes("deadline_breached") ||
      (entry.deadlineAt !== null && Date.parse(entry.deadlineAt) <= Date.parse(now));
    const blocked = row.status === "blocked" || reasons.includes("blocked");
    if (!active && !countdowns.has(row.id)) continue;
    rows.set(row.id, {
      ...entry,
      ...(active ? { lane: "now" as const, activeSlot: slot } : { lane: "waiting" as const }),
      ...(active && (late || blocked)
        ? {
            kind: late ? ("deadline" as const) : ("decision" as const),
            recommendation: late
              ? "Complete or reschedule this commitment."
              : "Resolve the blocker on this commitment.",
          }
        : {}),
    });
  }
  return {
    rows: [...rows.values()],
    intakeCount: data.intake_count ?? 0,
    asOf: data.generated_at,
    status: isCurrent(now, data.generated_at) ? "fresh" : "stale",
    capacity: {
      used: data.slot_cap.main_used,
      cap: data.slot_cap.main_cap,
      ...(data.slot_cap.incident_borrowed !== undefined
        ? { incidentBorrowed: data.slot_cap.incident_borrowed }
        : {}),
    },
  } satisfies Feed;
});

export const handoffs = Effect.fn("CheckInSource.handoffs")(function* (io: SourceIO) {
  const { handoffs } = yield* io
    .hub("handoffs", "list", "--status", "open")
    .pipe(Effect.flatMap(incoming));
  return {
    rows: [],
    intakeCount: handoffs.filter((h) => h.status === "queued" && h.triage_state !== "parked")
      .length,
  } satisfies Feed;
});

export const waiting = Effect.fn("CheckInSource.waiting")(function* (io: SourceIO) {
  const primaryOwner = yield* io.primaryOwner;
  const { todos } = yield* io
    .hub("todos", "list", "--owner", "all", "--from", primaryOwner, "--status", "open")
    .pipe(Effect.flatMap(outgoing));
  return {
    rows: todos
      .filter((row) => row.owner && row.owner !== primaryOwner && row.status !== "done")
      .map((row): Candidate => ({
        ...candidate(row, "outgoing"),
        lane: "waiting",
      })),
  } satisfies Feed;
});
