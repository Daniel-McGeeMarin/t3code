import {
  canDismissIncident,
  IncidentCloseOutcome,
  IncidentPhase,
  type FocusIncident,
} from "@t3tools/contracts/factory";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { hookId, hookRunKey } from "../workflows/Workflows.ts";
import { compact } from "./ThreadLedger.ts";
import { digest, type Candidate, type Feed } from "./BoardProjection.ts";
import { decode, isCurrent, type SourceIO } from "./SourceIO.ts";

const optionalText = Schema.optional(Schema.NullOr(Schema.String));
const time = Schema.Union([Schema.Number, Schema.String]);
const id = Schema.Union([Schema.NonEmptyString, Schema.Int]);
// Response-detail fields are read one at a time below. A malformed detail
// costs that detail, never the whole incident feed.
const detail = Schema.optional(Schema.Unknown);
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
  created_at: detail,
  wave2_change_ref: detail,
  confidence: optionalText,
  wave2_todo_id: optionalText,
});
const observation = Schema.Struct({
  alarm_id: Schema.optional(Schema.NullOr(id)),
  customer: detail,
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
const decisionFields = Schema.Struct({ note: detail, options: detail, deep_link: detail });
const readDecision = Schema.decodeUnknownOption(
  Schema.Union([decisionFields, Schema.fromJsonString(decisionFields)]),
);
const readChat = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ thread_id: Schema.NonEmptyString })),
);
const confirmed = decode("Pager", Schema.Struct({ ok: Schema.Literal(true) }));
const response = decode(
  "Pager",
  Schema.Struct({
    ok: Schema.Literal(true),
    alarms: Schema.Array(
      Schema.Struct({
        incident_id: Schema.optional(id),
        key: Schema.optional(id),
        who: optionalText,
        line: optionalText,
      }),
    ),
    incidents: Schema.Array(
      Schema.Struct({
        id,
        incident_key: Schema.NonEmptyString,
        // A read-only projection of the phase, kept for older readers. It may be gone.
        state: optionalText,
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
        phase: detail,
        close_outcome: detail,
        waiting_for_human: detail,
        decision: detail,
        fire_at: detail,
        bottom_line: detail,
        root_cause: detail,
        pr_url: detail,
        pr_status: detail,
        wave2_change_ref: detail,
        merged_into: detail,
        alarms: Schema.Array(
          Schema.Struct({
            alarm_id: id,
            job: detail,
            ack_json: optionalText,
            cleared_at: Schema.optional(Schema.NullOr(time)),
          }),
        ),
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
    detectors: detail,
  }),
);
const iso = (v: number | string) =>
  typeof v === "number" ? DateTime.formatIso(DateTime.makeUnsafe(v * 1000)) : v;
const readPhase = Schema.decodeUnknownOption(IncidentPhase);
const readOutcome = Schema.decodeUnknownOption(IncidentCloseOutcome);
// Only a pager that predates phases is read by these.
const legacyClosed = ["CLOSED", "CLEARED", "NOT_OURS"];
type Draft = { -readonly [K in keyof FocusIncident]: FocusIncident[K] };
const maxNamedCustomers = 12;

/** An epoch in seconds or an ISO timestamp, or nothing when it is neither. */
function instant(value: unknown) {
  if (typeof value === "number") return Number.isFinite(value) ? iso(value) : undefined;
  return typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : undefined;
}

function detectorHealthy(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") return /^(?:ok|healthy|fresh)$/i.test(value);
  if (!Predicate.isObject(value)) return undefined;
  if ("ok" in value) return detectorHealthy(value.ok);
  return "status" in value ? detectorHealthy(value.status) : undefined;
}

/**
 * A blind detector narrows what the pager can see. It never ages the
 * incidents the pager already reports, so it is coverage, not staleness.
 */
function detectorCoverage(health: { detectors_ok?: boolean | undefined; detectors?: unknown }) {
  const degraded: string[] = [];
  let total = 0;
  if (Predicate.isObject(health.detectors))
    for (const [name, value] of Object.entries(health.detectors)) {
      const healthy = detectorHealthy(value);
      if (healthy === undefined) continue;
      total++;
      if (!healthy) degraded.push(label(name, 48));
    }
  if (health.detectors_ok === false && !degraded.length) degraded.push("unreported");
  return { total: Math.max(total, degraded.length), degraded };
}
const mitigationPrefix = "mitigation:";
// Signals the pager watches without ever waking anyone for them.
const observedFaults = new Set(["PROACTIVE", "left"]);

/**
 * An observation never fired, so it is not an incident under any phase.
 * A payload that predates `fire_at` omits the field and is read as before.
 */
function isObservation(row: { phase?: unknown; fire_at?: unknown; fault_class: string }) {
  return (
    (typeof row.phase === "string" && row.phase.toLowerCase() === "observation") ||
    row.fire_at === null ||
    observedFaults.has(row.fault_class.split("/").at(-1) ?? row.fault_class)
  );
}

/** Quiets the outage siren for one incident generation. The response box makes it idempotent. */
const silence = (io: SourceIO, incidentKey: string, generation?: string | number) =>
  io
    .pager("incidents/" + encodeURIComponent(incidentKey) + "/silence", {
      reason: "silenced_in_t3_war_room",
      ...(generation === undefined ? {} : { generation }),
    })
    .pipe(Effect.flatMap(confirmed), Effect.asVoid);
export const isPagerAction = (id: string) => id.startsWith(mitigationPrefix);

export const generationOf = (key: string, generation: string | number) =>
  digest(key, String(generation));

const label = (value: unknown, length = 72) =>
  typeof value === "string" ? compact(value, length) : "";

function prose(value: unknown, limit = 1000) {
  const text = label(value, limit + 1);
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const boundary = chars.lastIndexOf(" ", limit - 1);
  return chars.slice(0, Math.max(0, boundary)).join("") + "…";
}

const impactText = (value: unknown) => prose(value, 600);

function detectorLine(value: unknown) {
  if (typeof value !== "string") return "";
  const line = value.trim();
  // Everything before the separator is a repo and job name, even if it looks like a code.
  const separator = line.lastIndexOf(" · ");
  const start = separator < 0 ? 0 : separator + 3;
  const context = line.slice(0, start);
  const message = line.slice(start);
  const cache = /^(?:block layers \([^)]+\)|track3_block_layers|depdisk_block)(?::\s*|$)/;
  if (!cache.test(message))
    return context + message.replace(/^job_envelope(?=:|$)/, "Job took longer than expected");
  const reason = message.replace(cache, "").replace(/^depdisk_block:\s*/, "");
  const description = reason
    .replace(
      /^attach_skipped \(no_segments\)/,
      "was not attached because no usable cache segments were found.",
    )
    .replace(/^attach_skipped\b/, "was not attached")
    .replace(/^upload_failed\b/, "upload failed")
    .replace(/^pack_failed\b/, "packaging failed");
  const prefix = description === reason && reason ? "Dependency cache: " : "Dependency cache ";
  return context + prefix + description;
}

function pagerDecision(value: unknown): FocusIncident["decision"] {
  const data = Option.getOrUndefined(readDecision(value));
  const note = label(data?.note, 4000);
  if (!note) return undefined;
  const options = Array.isArray(data?.options)
    ? data.options.map((option) => label(option, 480)).filter(Boolean)
    : [];
  const deepLink = label(data?.deep_link, 1024);
  return { note, options, ...(deepLink ? { deepLink } : {}) };
}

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
  const alarms = new Map(
    pager.alarms
      .map((alarm) => [String(alarm.incident_id ?? alarm.key ?? ""), alarm] as const)
      .filter(([k]) => Boolean(k)),
  );
  const rows: Candidate[] = [];
  const incidents: FocusIncident[] = [];
  const dismissals = new Map<
    string,
    Effect.Effect<void, import("./ThreadLedger.ts").FactoryError>
  >();
  const silences = new Map<string, Effect.Effect<void, import("./ThreadLedger.ts").FactoryError>>();
  const generationBySource = new Map<string, string>();
  const incidentRunKeys = new Map<string, string>();
  const incidentThreadIds = new Map<string, string[]>();
  const asOf = health.last_completed_sweep === null ? null : iso(health.last_completed_sweep);
  const fresh =
    health.ok &&
    isCurrent(now, asOf) &&
    (health.db_at === undefined || (health.db_at !== null && isCurrent(now, iso(health.db_at))));
  const parents = new Map<string, string>();
  const byGeneration = new Map<string, Draft>();
  const generationByRef = new Map<string, string>();
  for (const i of pager.incidents) {
    if (isObservation(i)) continue;
    const key = i.incident_key;
    // Check-In keys are always derived from the ownership token. A pager
    // generation can have a separate id. Neither lookup exposes the token.
    const sourceKey = generationOf(key, i.fencing_token);
    const generation = i.generation === undefined ? sourceKey : generationOf(key, i.generation);
    generationBySource.set(sourceKey, generation);
    // The incident webhook deduplicates by ownership token, even when the pager
    // reports a separate generation number. Keep this key off the public incident.
    if (!i.thread_id)
      incidentRunKeys.set(
        generation,
        hookRunKey(hookId("incident", "incident"), key + ":" + i.fencing_token),
      );
    // Alarm receipts carry unscoped ids. ThreadLinks verifies them against local threads.
    const chats = i.alarms.flatMap((a) => {
      const ack = readChat(a.ack_json);
      return Option.isSome(ack) ? [ack.value.thread_id] : [];
    });
    const environment = i.environment_id?.trim();
    const environmentId =
      environment && environment !== "local" ? EnvironmentId.make(environment) : undefined;
    if (i.thread_id && !environmentId) chats.unshift(i.thread_id);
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
    // The response box owns the lifecycle: its phase, close outcome and waiting
    // flag are read as given. Nothing here second-guesses an open fire.
    const phase = Option.getOrUndefined(
      readPhase((typeof i.phase === "string" ? i.phase : (i.state ?? "")).toLowerCase()),
    );
    const closed = phase
      ? phase === "closed"
      : i.closed_at !== null || legacyClosed.includes(i.state ?? "");
    const open =
      !closed &&
      (phase
        ? phase === "active_fire" || phase === "on_guard"
        : i.state === "OPEN" || i.state === "ESCALATED");
    const closeOutcome = closed ? Option.getOrUndefined(readOutcome(i.close_outcome)) : undefined;
    const waitingForHuman =
      typeof i.waiting_for_human === "boolean" ? !closed && i.waiting_for_human : undefined;
    // Older clients still read a legacy state. Without one, project it as the response box does.
    const state =
      i.state ||
      (phase === "closed"
        ? closeOutcome === "false_alarm" || closeOutcome === "customer_code"
          ? "NOT_OURS"
          : "CLOSED"
        : phase === "mitigated"
          ? "PROVED"
          : phase === "on_guard"
            ? "CONTAINED"
            : waitingForHuman
              ? "ESCALATED"
              : "OPEN");
    const decision =
      !closed && (waitingForHuman ?? state === "ESCALATED") ? pagerDecision(i.decision) : undefined;
    const mitigations = i.ledger.map((m) => {
      const ledgerId = String(m.id);
      const pending = pendingUndos.has(ledgerId) && m.status !== "reverted";
      const summary = m.action_kind.replaceAll("_", " ") + " · " + m.target;
      const drain = m.action_kind === "host_drain" && /^hst_[a-zA-Z0-9_-]+$/.test(m.target);
      const killFeature = m.action_kind === "flag_revert" && /^kill:\S+$/.test(m.target);
      const revertible =
        open &&
        !pending &&
        i.evidence_rev !== undefined &&
        i.fencing_token === m.fencing_token &&
        (m.status === "applied" || m.status === "verified") &&
        (drain || killFeature) &&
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
          consequenceOfDelay: drain
            ? "This host remains out of rotation."
            : "This feature stays disabled.",
          options: [
            {
              id: "undo",
              label: drain ? "Undo drain" : "Restore feature",
              recommended: false,
              requireReason: true,
            },
          ],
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
      closed && i.closed_at !== null
        ? iso(i.closed_at)
        : [i.state_at, i.last_seen, i.opened_at]
            .filter((v) => v != null)
            .map(iso)
            .sort()
            .at(-1)!;
    const lastClear = i.alarms
      .flatMap((a) => (a.cleared_at == null ? [] : [iso(a.cleared_at)]))
      .sort()
      .at(-1);
    // Only the pager closes an incident. A fire whose alarms all cleared is still a fire.
    const closedAt = closed ? updatedAt : null;
    const line = Predicate.isObject(i.bottom_line) ? i.bottom_line : {};
    const read = (name: string) => (name in line ? line[name as keyof typeof line] : undefined);
    const startedAt = instant(read("outage_started_at")) ?? iso(i.opened_at);
    const span = read("duration_s");
    const ongoing =
      !closed &&
      (phase
        ? phase === "active_fire"
        : !live.length && ["OPEN", "OWNED", "ESCALATED"].includes(state));
    // The end of an outage is evidence, never the poll time: the recorded
    // mitigation, then the last alarm to clear, then the first containment.
    const endedAt = ongoing
      ? undefined
      : (instant(read("mitigated_at")) ??
        (typeof span === "number" && Number.isFinite(span) && span >= 0
          ? DateTime.formatIso(DateTime.makeUnsafe(Date.parse(startedAt) + span * 1000))
          : undefined) ??
        (i.alarms.length > 0 && !active.size ? lastClear : undefined) ??
        i.ledger
          .flatMap((m) =>
            m.fencing_token === i.fencing_token &&
            (m.status === "applied" || m.status === "verified")
              ? [instant(m.created_at)]
              : [],
          )
          .filter((at) => at !== undefined)
          .sort()[0] ??
        closedAt ??
        undefined);
    const named = read("affected_customers");
    const customers = new Map<string, string>();
    for (const name of Array.isArray(named)
      ? named.map(customer)
      : observations.map((o) => customer(o.payload?.who) || customer(o.customer)))
      if (name && !customers.has(name.toLowerCase())) customers.set(name.toLowerCase(), name);
    if (!customers.size && customerName !== "Customer")
      customers.set(customerName.toLowerCase(), customerName);
    const jobs = read("affected_jobs");
    const affectedJobs = Array.isArray(jobs)
      ? jobs.length
      : typeof jobs === "number" && Number.isInteger(jobs) && jobs >= 0
        ? jobs
        : new Set(i.alarms.map((a) => label(a.job)).filter(Boolean)).size || null;
    const impact =
      impactText(i.impact) ||
      impactText(payload?.impact) ||
      impactText(payload?.sees) ||
      impactText(detectorLine(payload?.line)) ||
      impactText(detectorLine(alarm?.line)) ||
      impactText(i.note);
    // Until mitigation or closure the note is a status update, not a diagnosis.
    const resolved = phase
      ? phase === "closed" || phase === "mitigated"
      : closed || ["PROVED", "FIX_OPEN", "FIX_VERIFIED"].includes(state);
    const rootCause =
      prose(read("root_cause")) || prose(i.root_cause) || (resolved ? prose(i.note) : "");
    const change =
      [read("pr_url"), i.pr_url, record?.wave2_change_ref, i.wave2_change_ref]
        .map((v) => label(v, 200))
        .find(Boolean) ?? "";
    // Only a pull request address becomes a link. Any other reference is shown as text.
    const pull = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)(?:[/?#].*)?$/.exec(change);
    const fixStatus =
      label(read("pr_status"), 40) ||
      label(i.pr_status, 40) ||
      (i.state === "FIX_VERIFIED" ? "verified" : i.state === "FIX_OPEN" ? "open" : "");
    const lead =
      typeof i.merged_into === "number" ? String(i.merged_into) : label(i.merged_into, 200);
    if (lead && lead !== key && lead !== String(i.id)) parents.set(generation, lead);
    generationByRef.set(String(i.id), generation);
    generationByRef.set(key, generation);
    const incident: Draft = {
      id: key,
      activeAlarms: active.size,
      generation,
      title,
      ...(i.thread_id && environmentId
        ? { threadId: ThreadId.make(i.thread_id), environmentId }
        : {}),
      ...(decision ? { decision } : {}),
      customerName,
      updatedAt,
      // An unreported impact is omitted, so a client never shows a placeholder for it.
      ...(impact ? { impact } : {}),
      whatBroke: impact || "Impact not yet reported.",
      ...(patch
        ? {
            hotpatch: {
              id: patch.id,
              active: live.length > 0,
              summary: patch.summary + (live.length > 1 ? " +" + (live.length - 1) : ""),
              ...(confidence ? { confidence: label(confidence) } : {}),
              ...(patch.expiresAt ? { expiresAt: patch.expiresAt } : {}),
              ...(wave2TodoId ? { wave2TodoId } : {}),
            },
          }
        : {}),
      state,
      ...(closeOutcome === "self_recovered" ? { verdict: "resolved" as const } : {}),
      ...(phase ? { phase } : {}),
      ...(closeOutcome ? { closeOutcome } : {}),
      ...(waitingForHuman === undefined ? {} : { waitingForHuman }),
      bottomLine: {
        customers: [...customers.values()].slice(0, maxNamedCustomers),
        affectedJobs,
        startedAt,
        endedAt: endedAt !== undefined && endedAt >= startedAt ? endedAt : null,
      },
      ...(rootCause ? { rootCause } : {}),
      ...(change
        ? {
            fix: {
              label: pull ? "PR #" + pull[1] : change,
              ...(pull ? { url: change } : {}),
              ...(fixStatus ? { status: fixStatus } : {}),
            },
          }
        : {}),
      ...(i.priority ? { priority: i.priority } : {}),
      startedAt: iso(i.opened_at),
      closedAt,
      evidenceRev: i.evidence_rev ?? null,
      mitigations,
    };
    // A person overrules the response box through its close route. The legacy
    // acknowledgement route refuses a promoted incident.
    if (i.evidence_rev !== undefined && canDismissIncident(incident))
      dismissals.set(
        generation,
        io
          .pager("incidents/" + encodeURIComponent(key) + "/close", {
            outcome: "dismissed_by_human",
            human_override: true,
            reviewed_rev: i.evidence_rev,
            note: "Dismissed as false alarm in T3 War Room.",
          })
          .pipe(Effect.flatMap(confirmed), Effect.asVoid),
      );
    if (!closed) silences.set(generation, silence(io, key, i.generation ?? i.fencing_token));
    byGeneration.set(generation, incident);
    incidents.push(incident);
  }
  // A merged duplicate lives on its lead. A duplicate whose lead is missing stays visible.
  const hidden = new Set<string>();
  for (const [generation, parent] of parents) {
    let lead = generationByRef.get(parent);
    for (let hops = 0; lead && parents.has(lead) && hops < 8; hops++)
      lead = generationByRef.get(parents.get(lead)!);
    const target = lead && lead !== generation && !parents.has(lead) && byGeneration.get(lead);
    const child = byGeneration.get(generation);
    if (!target || !child) continue;
    hidden.add(generation);
    target.mergedIncidents = [
      ...(target.mergedIncidents ?? []),
      { id: child.id, generation, title: child.title, startedAt: child.startedAt },
    ];
    dismissals.delete(generation);
    silences.delete(generation);
    incidentRunKeys.delete(generation);
    incidentThreadIds.delete(generation);
  }
  return {
    rows: hidden.size ? rows.filter((row) => !hidden.has(row.generation ?? "")) : rows,
    incidents: hidden.size ? incidents.filter((i) => !hidden.has(i.generation)) : incidents,
    generationBySource,
    incidentRunKeys,
    incidentThreadIds,
    dismissals,
    silences,
    status: fresh ? "fresh" : "stale",
    asOf,
    detectors: detectorCoverage(health),
  } satisfies Feed;
});
