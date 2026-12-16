import { EnvironmentId, ThreadId, type FocusIncident } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { compact } from "./ThreadLedger.ts";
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
  confidence: optionalText,
  wave2_todo_id: optionalText,
});
const observation = Schema.Struct({
  alarm_id: Schema.optional(Schema.NullOr(id)),
  payload: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        who: Schema.optional(Schema.Unknown),
        line: Schema.optional(Schema.Unknown),
        sees: Schema.optional(Schema.Unknown),
        impact: Schema.optional(Schema.Unknown),
        case: Schema.optional(
          Schema.NullOr(
            Schema.Struct({
              repo: Schema.optional(Schema.Unknown),
              workflow: Schema.optional(Schema.Unknown),
            }),
          ),
        ),
      }),
    ),
  ),
});
const readChat = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ thread_id: Schema.NonEmptyString })),
);
const confirmed = decode("Pager", Schema.Struct({ ok: Schema.Literal(true) }));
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
        priority: optionalText,
        blast_scope: optionalText,
        opened_at: time,
        closed_at: Schema.NullOr(time),
        note: optionalText,
        observations: Schema.optional(Schema.Array(observation)),
        last_seen: Schema.optional(Schema.NullOr(time)),
        state_at: Schema.optional(Schema.NullOr(time)),
        proof_tier: optionalText,
        wave2_todo_id: optionalText,
        thread_id: optionalText,
        environment_id: optionalText,
        impact: optionalText,
        alarms: Schema.Array(
          Schema.Struct({
            alarm_id: id,
            ack_json: optionalText,
            cleared_at: Schema.optional(Schema.NullOr(time)),
          }),
        ),
        ledger: Schema.Array(mitigation),
      }),
    ),
  }),
);
const detectorHealth = Schema.Struct({
  ok: Schema.Boolean,
  attempted_at: Schema.optional(Schema.NullOr(time)),
  succeeded_at: Schema.optional(Schema.NullOr(time)),
  detail: optionalText,
});
const freshness = decode(
  "Pager",
  Schema.Struct({
    ok: Schema.Boolean,
    last_completed_sweep: Schema.NullOr(time),
    db_at: Schema.optional(Schema.NullOr(time)),
    detectors_ok: Schema.optional(Schema.Boolean),
    detectors: Schema.optional(Schema.Record(Schema.String, detectorHealth)),
  }),
);
const iso = (v: number | string) =>
  typeof v === "number" ? DateTime.formatIso(DateTime.makeUnsafe(v * 1000)) : v;
const mitigationPrefix = "mitigation:";
export const isPagerAction = (id: string) => id.startsWith(mitigationPrefix);

export const generationOf = (key: string, generation: string | number) =>
  digest(key, String(generation));

const label = (value: unknown, length = 72) =>
  typeof value === "string" ? compact(value, length) : "";

function customer(value: unknown) {
  const name = label(value).replace(/^(?:customer|host|service|installation|tenant)[:\s]+/i, "");
  return /^(?:\d+|ten_[\da-f]+|[\da-f]{12,}|run_anomaly)$/i.test(name) ? "" : name;
}

function faultLabel(value: string) {
  const fault = value.split("/").at(-1) || value;
  if (fault === "run_anomaly") return "Workflow anomaly";
  const text = label(fault).replaceAll("_", " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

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
  const dismissals = new Map<
    string,
    Effect.Effect<void, import("./ThreadLedger.ts").FactoryError>
  >();
  const generationBySource = new Map<string, string>();
  const incidentThreadIds = new Map<string, string[]>();
  const asOf = health.last_completed_sweep === null ? null : iso(health.last_completed_sweep);
  const detectorEntries = health.detectors ? Object.entries(health.detectors) : [];
  const degradedDetectors = detectorEntries
    .filter(([, d]) => !d.ok)
    .map(([name, d]) => ({
      name,
      ...(d.detail ? { detail: compact(d.detail, 240) } : {}),
    }));
  // A single degraded detector leaves live alarms and clears from healthy detectors
  // authoritative. Only treat the whole pager feed as stale when the sweep/DB is
  // stale, every reported detector failed, or detectors_ok is false with no
  // per-detector breakdown proving any healthy detector succeeded.
  const allDetectorsFailed =
    detectorEntries.length > 0 && degradedDetectors.length === detectorEntries.length;
  const detectorsFresh =
    health.detectors_ok !== false || (detectorEntries.length > 0 && !allDetectorsFailed);
  let fresh =
    health.ok &&
    detectorsFresh &&
    isCurrent(now, asOf) &&
    (health.db_at === undefined || (health.db_at !== null && isCurrent(now, iso(health.db_at))));
  for (const i of pager.incidents) {
    const key = i.incident_key;
    // Check-In keys are always derived from the ownership token. A pager
    // generation can have a separate id. Neither lookup exposes the token.
    const sourceKey = generationOf(key, i.fencing_token);
    const generation = i.generation === undefined ? sourceKey : generationOf(key, i.generation);
    generationBySource.set(sourceKey, generation);
    // Alarm receipts carry unscoped ids. ThreadLinks verifies them against local threads.
    const chats = i.alarms.flatMap((a) => {
      const ack = readChat(a.ack_json);
      return Option.isSome(ack) ? [ack.value.thread_id] : [];
    });
    if (i.thread_id && !i.environment_id) chats.unshift(i.thread_id);
    if (chats.length) incidentThreadIds.set(generation, chats);
    const alarm = i.alarms.map((a) => alarms.get(String(a.alarm_id))).find((a) => a !== undefined);
    const active = new Set(i.alarms.filter((a) => a.cleared_at == null).map((a) => a.alarm_id));
    const observations = i.observations ?? [];
    const payload = (
      observations.find((o) => o.alarm_id != null && active.has(o.alarm_id)) ?? observations[0]
    )?.payload;
    const repo = label(payload?.case?.repo);
    const customerName =
      customer(payload?.who) ||
      customer(alarm?.who) ||
      customer(repo.split("/")[0]) ||
      customer(i.blast_scope) ||
      "Customer";
    const workflow = label(payload?.case?.workflow).split("/").at(-1);
    const title = customerName + " · " + (workflow || faultLabel(i.fault_class));
    const impact =
      [i.impact, payload?.impact, payload?.sees, payload?.line, alarm?.line, i.note]
        .map((v) => label(v, 240))
        .find(Boolean) || "Impact not yet reported.";
    const closed = i.closed_at !== null || ["CLOSED", "CLEARED", "NOT_OURS"].includes(i.state);
    const open = !closed && (i.state === "OPEN" || i.state === "ESCALATED");
    if (
      open &&
      i.state === "ESCALATED" &&
      active.size > 0 &&
      i.evidence_rev !== undefined &&
      i.ledger.every((m) => m.status === "failed" || m.status === "reverted")
    ) {
      dismissals.set(
        generation,
        io
          .pager("incidents/" + encodeURIComponent(key) + "/ack", {
            fencing_token: i.fencing_token,
            reviewed_rev: i.evidence_rev,
            state: "NOT_OURS",
            outcome: "false_alarm",
            note: "Marked as a false alarm in Customer Watch.",
          })
          .pipe(Effect.flatMap(confirmed), Effect.asVoid),
      );
    }
    const mitigations = i.ledger.map((m) => {
      const ledgerId = String(m.id);
      const pending = pendingUndos.has(ledgerId) && m.status !== "reverted";
      const summary = m.action_kind.replaceAll("_", " ") + " · " + m.target;
      const revertible =
        open &&
        !pending &&
        i.evidence_rev !== undefined &&
        i.fencing_token === m.fencing_token &&
        (m.status === "applied" || m.status === "verified") &&
        m.action_kind === "host_drain" &&
        /^hst_[a-zA-Z0-9_-]+$/.test(m.target) &&
        /^\d+$/.test(ledgerId);
      if (revertible && i.evidence_rev !== undefined)
        rows.push({
          id: mitigationPrefix + ledgerId,
          incidentKey: key,
          generation,
          kind: "incident",
          raisedAt: iso(i.opened_at),
          title: summary,
          recommendation: "Keep this change in place until recovery is verified.",
          consequenceOfDelay: "This host remains out of rotation.",
          options: [{ id: "undo", label: "Undo drain", recommended: false, requireReason: true }],
          target: {
            type: "undo",
            ledgerId,
            token: i.fencing_token,
            incidentKey: key,
            evidenceRev: i.evidence_rev,
          },
          version: digest(m.status, m.target, i.fencing_token),
        });
      return {
        id: ledgerId,
        summary,
        status: pending ? ("unknown" as const) : m.status,
        expiresAt: m.expires_at == null ? null : iso(m.expires_at),
        revertible,
      };
    });
    const patches = mitigations.filter(
      (m, index) =>
        i.ledger[index]?.fencing_token === i.fencing_token &&
        (m.status === "applied" ||
          m.status === "verified" ||
          m.status === "reverted" ||
          m.status === "expired"),
    );
    const live = patches.filter(
      (m) =>
        !closed &&
        (m.status === "applied" || m.status === "verified") &&
        (!m.expiresAt || Date.parse(m.expiresAt) > Date.parse(now)),
    );
    const patch =
      live.toSorted((a, b) => (a.expiresAt ?? "~").localeCompare(b.expiresAt ?? "~"))[0] ??
      patches.at(-1);
    const record = patch && i.ledger.find((entry) => String(entry.id) === patch.id);
    const confidence =
      record?.confidence || i.proof_tier || (patch?.status === "verified" ? "Verified" : null);
    const wave2TodoId = record?.wave2_todo_id || i.wave2_todo_id;
    const updatedAt =
      i.closed_at != null
        ? iso(i.closed_at)
        : [i.state_at, i.last_seen, i.opened_at]
            .filter((v) => v != null)
            .map(iso)
            .sort()
            .at(-1)!;
    // An escalation can outlive its last alarm. Preserve a running mitigation
    // until expiry, then date history from the evidence, never the poll time.
    const cleared = !closed && i.state === "ESCALATED" && !active.size && !live.length;
    const closedAt = cleared
      ? (i.alarms
          .flatMap((a) => (a.cleared_at == null ? [] : [iso(a.cleared_at)]))
          .sort()
          .at(-1) ?? updatedAt)
      : i.closed_at === null
        ? null
        : iso(i.closed_at);
    if (!closed && !cleared && i.evidence_rev === undefined) fresh = false;
    incidents.push({
      id: key,
      activeAlarms: active.size,
      generation,
      title,
      ...(i.thread_id && i.environment_id
        ? {
            threadId: ThreadId.make(i.thread_id),
            environmentId: EnvironmentId.make(i.environment_id),
          }
        : {}),
      customerName,
      updatedAt,
      impact,
      whatBroke: impact,
      ...(patch
        ? {
            hotpatch: {
              active: live.length > 0,
              summary: patch.summary + (live.length > 1 ? " +" + (live.length - 1) : ""),
              ...(confidence ? { confidence: label(confidence) } : {}),
              ...(patch.expiresAt ? { expiresAt: patch.expiresAt } : {}),
              ...(wave2TodoId ? { wave2TodoId } : {}),
            },
          }
        : {}),
      state: cleared ? "CLEARED" : i.state,
      ...(i.priority ? { priority: i.priority } : {}),
      startedAt: iso(i.opened_at),
      closedAt,
      evidenceRev: i.evidence_rev ?? null,
      mitigations,
    });
  }
  return {
    rows,
    incidents,
    generationBySource,
    incidentThreadIds,
    dismissals,
    status: fresh ? "fresh" : "stale",
    asOf,
    ...(degradedDetectors.length ? { degradedDetectors } : {}),
  } satisfies Feed;
});
