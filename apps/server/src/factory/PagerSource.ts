import type { FocusIncident } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { digest, type Candidate, type Feed } from "./BoardProjection.ts";
import { decode, isCurrent, type SourceIO } from "./SourceIO.ts";

const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const time = Schema.Union([Schema.Number, Schema.String]);
const id = Schema.Union([Schema.NonEmptyString, Schema.Int]);
const mitigation = Schema.Struct({
  id,
  action_kind: Schema.NonEmptyString,
  target: Schema.NonEmptyString,
  status: Schema.Literals([
    "intent",
    "applied",
    "verified",
    "unknown",
    "expired",
    "failed",
    "reverted",
  ]),
  fencing_token: Schema.NonEmptyString,
  expires_at: Schema.optional(Schema.NullOr(time)),
});
const response = decode(
  "Pager",
  Schema.Struct({
    ok: Schema.Literal(true),
    alarms: Schema.Array(Schema.Struct({ incident_id: id, who: optionalText, line: optionalText })),
    incidents: Schema.Array(
      Schema.Struct({
        id,
        incident_key: Schema.NonEmptyString,
        state: Schema.NonEmptyString,
        fencing_token: Schema.NonEmptyString,
        evidence_rev: Schema.optional(Schema.Int),
        generation: Schema.optional(id),
        fault_class: Schema.NonEmptyString,
        blast_scope: optionalText,
        opened_at: time,
        closed_at: Schema.NullOr(time),
        note: optionalText,
        alarms: Schema.Array(Schema.Struct({ alarm_id: id })),
        ledger: Schema.Array(mitigation),
      }),
    ),
  }),
);
const freshness = decode(
  "Pager",
  Schema.Struct({
    ok: Schema.Boolean,
    last_completed_sweep: Schema.NullOr(time),
    db_at: Schema.optional(Schema.NullOr(time)),
    detectors_ok: Schema.optional(Schema.Boolean),
  }),
);
const iso = (v: number | string) =>
  typeof v === "number" ? DateTime.formatIso(DateTime.makeUnsafe(v * 1000)) : v;
export const generationOf = (key: string, generation: string | number) =>
  digest(key, String(generation));

export const read = Effect.fn("PagerSource.read")(function* (
  io: SourceIO,
  pendingUndos: ReadonlySet<string>,
  now: string,
) {
  const [pager, health] = yield* Effect.all(
    [
      io.pager("incidents").pipe(Effect.flatMap(response)),
      io.pager("health/freshness").pipe(Effect.flatMap(freshness)),
    ],
    { concurrency: 2 },
  );
  const alarms = new Map(pager.alarms.map((alarm) => [String(alarm.incident_id), alarm]));
  const rows: Candidate[] = [];
  const incidents: FocusIncident[] = [];
  const generationBySource = new Map<string, string>();
  const asOf = health.last_completed_sweep === null ? null : iso(health.last_completed_sweep);
  let fresh =
    health.ok &&
    health.detectors_ok !== false &&
    isCurrent(now, asOf) &&
    (health.db_at === undefined || (health.db_at !== null && isCurrent(now, iso(health.db_at))));
  for (const i of pager.incidents) {
    const key = i.incident_key;
    // Check-In keys are always derived from the ownership token. A pager
    // generation can have a separate id. Neither lookup exposes the token.
    const sourceKey = generationOf(key, i.fencing_token);
    const generation = i.generation === undefined ? sourceKey : generationOf(key, i.generation);
    generationBySource.set(sourceKey, generation);
    const alarm = i.alarms.map((a) => alarms.get(String(a.alarm_id))).find((a) => a !== undefined);
    const title = [alarm?.who, i.fault_class].filter(Boolean).join(" · ");
    const whatBroke = alarm?.line || i.note || i.blast_scope || title;
    const closed = i.closed_at !== null || ["CLOSED", "CLEARED", "NOT_OURS"].includes(i.state);
    if (!closed && i.evidence_rev === undefined) fresh = false;
    const mitigations = i.ledger.map((m) => {
      const ledgerId = String(m.id);
      const pending = pendingUndos.has(ledgerId) && m.status !== "reverted";
      const summary = m.action_kind.replaceAll("_", " ") + " · " + m.target;
      const revertible =
        !closed &&
        !pending &&
        i.evidence_rev !== undefined &&
        i.fencing_token === m.fencing_token &&
        (m.status === "applied" || m.status === "verified") &&
        m.action_kind === "host_drain" &&
        /^hst_[a-zA-Z0-9_-]+$/.test(m.target) &&
        /^\d+$/.test(ledgerId);
      if (revertible || pending)
        rows.push({
          id: "mitigation:" + ledgerId,
          incidentKey: key,
          generation,
          kind: "decision",
          title: summary,
          recommendation: pending
            ? "Verify the outcome of the previous undo."
            : "Keep this change in place until recovery is verified.",
          consequenceOfDelay: pending
            ? "The outcome is still unknown."
            : "This host remains out of rotation.",
          ...(revertible && i.evidence_rev !== undefined
            ? {
                options: [
                  { id: "undo", label: "Undo drain", recommended: false, requireReason: true },
                ],
                target: {
                  type: "undo",
                  ledgerId,
                  token: i.fencing_token,
                  incidentKey: key,
                  evidenceRev: i.evidence_rev,
                },
                version: digest(m.status, m.target, i.fencing_token),
              }
            : {}),
        });
      return {
        id: ledgerId,
        summary,
        status: pending ? ("unknown" as const) : m.status,
        expiresAt: m.expires_at == null ? null : iso(m.expires_at),
        revertible,
      };
    });
    incidents.push({
      id: key,
      generation,
      title,
      whatBroke,
      state: i.state,
      startedAt: iso(i.opened_at),
      closedAt: i.closed_at === null ? null : iso(i.closed_at),
      evidenceRev: i.evidence_rev ?? null,
      mitigations,
    });
    if (!closed)
      rows.push({
        id: "incident:" + generation,
        title,
        incidentKey: key,
        generation,
        kind: "incident",
        raisedAt: iso(i.opened_at),
        recommendation: whatBroke,
        consequenceOfDelay:
          i.state === "FIX_VERIFIED"
            ? "The fix is verified. Closure is still pending."
            : "The incident remains open.",
      });
  }
  return {
    rows,
    incidents,
    generationBySource,
    status: fresh ? "fresh" : "stale",
    asOf,
  } satisfies Feed;
});
