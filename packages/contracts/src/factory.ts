import { MAX_FACTORY_ROSTER_SIZE, FactoryRosterSettings } from "./settings.ts";
import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  IsoDateTimeWithOffset,
  ProjectId,
  ThreadId,
  TrimmedString,
} from "./baseSchemas.ts";

export const FactoryAgentEntry = Schema.Struct({
  provider: Schema.NonEmptyString,
  model: Schema.NonEmptyString,
  options: Schema.optionalKey(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Boolean])),
  ),
});
export type FactoryAgentEntry = typeof FactoryAgentEntry.Type;

export const FactoryAgentRoleConfig = Schema.Struct({
  label: Schema.String,
  group: Schema.Literals(["factory", "review", "workflow", "specialist"]),
  description: Schema.optionalKey(Schema.String),
  chain: Schema.Array(FactoryAgentEntry),
});
export type FactoryAgentRoleConfig = typeof FactoryAgentRoleConfig.Type;

export const FactoryAgentRetryPolicy = Schema.Struct({
  backoff_seconds: Schema.Array(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  emergency_backoff_seconds: Schema.optionalKey(
    Schema.Array(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))),
  ),
  skip_backoff_on: Schema.Array(Schema.String),
  downgrade_priority_on_speed_unavailable: Schema.Boolean,
  circuit_breaker_threshold: Schema.Int,
  circuit_breaker_cooldown_seconds: Schema.Number,
});
export type FactoryAgentRetryPolicy = typeof FactoryAgentRetryPolicy.Type;

export const FactoryAgentRoutingConfig = Schema.Struct({
  version: Schema.Int,
  retry_policy: FactoryAgentRetryPolicy,
  roles: Schema.Record(Schema.String, FactoryAgentRoleConfig),
});
export type FactoryAgentRoutingConfig = typeof FactoryAgentRoutingConfig.Type;

export const FactoryProviderHealth = Schema.Struct({
  provider_id: Schema.String,
  status: Schema.Literals(["healthy", "throttled", "exhausted", "paused"]),
  consecutive_failures: Schema.optionalKey(Schema.Int),
  resets_at: Schema.NullOr(Schema.String),
  last_error: Schema.NullOr(Schema.String),
  alert_sent_at: Schema.NullOr(Schema.String),
  updated_at: Schema.String,
});
export type FactoryProviderHealth = typeof FactoryProviderHealth.Type;

export const FactoryAgentConfigSnapshot = Schema.Struct({
  config: FactoryAgentRoutingConfig,
  providers: Schema.Array(FactoryProviderHealth),
  updated_at: Schema.NullOr(Schema.String),
});
export type FactoryAgentConfigSnapshot = typeof FactoryAgentConfigSnapshot.Type;

export const FactoryProviderActionInput = Schema.Struct({
  providerId: Schema.NonEmptyString,
  action: Schema.Literals(["pause", "resume", "reset", "report_quota"]),
  resets_at: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type FactoryProviderActionInput = typeof FactoryProviderActionInput.Type;

export class FactoryAgentConfigError extends Schema.TaggedError<FactoryAgentConfigError>()(
  "FactoryAgentConfigError",
  { message: Schema.String },
) {}

export const LedgerKind = Schema.Literals([
  "charter",
  "constraint",
  "decision",
  "rejected",
  "artifact",
  "want",
  "open",
]);
export const LedgerBasis = Schema.Literals(["human_ratified", "measured", "argued"]);
export const LedgerText = Schema.String.check(
  Schema.makeFilter((s) => Array.from(s).length <= 240 || "At most 240 characters."),
);
export const LedgerEntry = Schema.Struct({
  id: Schema.String,
  threadId: Schema.String,
  kind: LedgerKind,
  text: LedgerText,
  evidenceMessageId: Schema.NullOr(Schema.String),
  evidenceTurn: Schema.NullOr(Schema.Int),
  basis: LedgerBasis,
  check: Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
  status: Schema.Literals(["active", "superseded", "retired"]),
  supersedes: Schema.NullOr(Schema.String),
  revisitIf: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type LedgerEntry = typeof LedgerEntry.Type;
export const FactoryCapsule = Schema.Struct({
  charterVersion: Schema.Int,
  latestCharter: Schema.NullOr(Schema.String),
  bindingConstraints: Schema.Array(LedgerEntry),
  advisoryItems: Schema.Array(LedgerEntry),
  artifacts: Schema.Array(LedgerEntry),
  openLoops: Schema.Array(LedgerEntry),
  humanSpineCount: Schema.Int,
});
export type FactoryCapsule = typeof FactoryCapsule.Type;
const relationship = Schema.Literals(["root", "detour", "spinoff", "fork", "subagent"]);
const RecallHit = Schema.Struct({
  threadId: Schema.String,
  threadTitle: Schema.String,
  entryId: Schema.NullOr(Schema.String),
  kind: Schema.String,
  snippet: Schema.String,
  date: Schema.String,
  messageId: Schema.NullOr(Schema.String),
  turn: Schema.NullOr(Schema.Int),
});
export const RecallMatchingNode = Schema.Struct({
  ...RecallHit.fields,
  relationship,
  settled: Schema.Boolean,
});
export type RecallMatchingNode = typeof RecallMatchingNode.Type;
export const RecallLineageGroup = Schema.Struct({
  rootThreadId: Schema.String,
  rootTitle: Schema.String,
  latestStatus: Schema.String,
  authorityScore: Schema.Number,
  topHit: RecallHit,
  matchingNodes: Schema.Array(RecallMatchingNode),
});
export type RecallLineageGroup = typeof RecallLineageGroup.Type;
export const FactoryRecall = Schema.Struct({
  groups: Schema.Array(RecallLineageGroup),
  elapsedMs: Schema.Number,
});
export type FactoryRecall = typeof FactoryRecall.Type;

export const DecisionHits = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    threadId: ThreadId,
    threadTitle: Schema.String,
    text: Schema.String,
    evidenceMessageId: Schema.NullOr(Schema.String),
    createdAt: Schema.String,
  }),
);
export type DecisionHits = typeof DecisionHits.Type;

export const FocusSource = Schema.Literals([
  "pager",
  "checkin",
  "handoffs",
  "outgoing",
  "workflows",
  "threads",
]);
export type FocusSource = typeof FocusSource.Type;
export const FocusFreshness = Schema.Literals(["fresh", "stale", "offline", "unauthorized"]);
export type FocusFreshness = typeof FocusFreshness.Type;
const sourceStatus = Schema.Struct({
  status: FocusFreshness,
  asOf: Schema.NullOr(Schema.String),
  /**
   * Coverage is separate from currency. A source can report current data
   * while one of its detectors is blind.
   */
  detectors: Schema.optionalKey(
    Schema.Struct({ total: Schema.Int, degraded: Schema.Array(Schema.String) }),
  ),
});
const target = { environmentId: EnvironmentId, threadId: ThreadId };
const nullable = Schema.NullOr(Schema.String);
const option = Schema.Struct({
  id: Schema.NonEmptyString,
  label: Schema.NonEmptyString,
  recommended: Schema.Boolean,
  requireReason: Schema.Boolean,
});
export const FocusItem = Schema.Struct({
  ...target,
  source: FocusSource,
  id: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  kind: Schema.Literals([
    "incident",
    "deadline",
    "needs_human",
    "decision",
    "review_budget",
    "send_to_work",
    "handoff",
    "indeterminate",
  ]),
  title: Schema.String,
  recommendation: Schema.String,
  consequenceOfDelay: Schema.String,
  options: Schema.Array(option),
  deadlineAt: nullable,
  incidentId: nullable,
  staleEvidence: Schema.optionalKey(Schema.Literal(true)),
  raisedAt: Schema.optionalKey(Schema.String),
});
export type FocusItem = typeof FocusItem.Type;

const verdict = Schema.Literals([
  "diagnosing",
  "mitigated",
  "false_alarm",
  "needs_human",
  "resolved",
]);
export const IncidentPhase = Schema.Literals(["active_fire", "on_guard", "mitigated", "closed"]);
export type IncidentPhase = typeof IncidentPhase.Type;
export const IncidentCloseOutcome = Schema.Literals([
  "false_alarm",
  "customer_code",
  "fixed",
  "merged",
  "dismissed_by_human",
  "self_recovered",
]);
export type IncidentCloseOutcome = typeof IncidentCloseOutcome.Type;
export const FocusIncident = Schema.Struct({
  customerName: Schema.optionalKey(Schema.String),
  verdict: Schema.optionalKey(verdict),
  /** Present only when the pager reports a phase itself. `incidentPhase` covers the rest. */
  phase: Schema.optionalKey(IncidentPhase),
  /** Why the pager closed the incident. Absent while it is open. */
  closeOutcome: Schema.optionalKey(IncidentCloseOutcome),
  /** The pager's own word that the response waits on a person. Absent from a pager that predates it. */
  waitingForHuman: Schema.optionalKey(Schema.Boolean),
  /** Pager guidance. Only a workflow question supplies executable choices. */
  decision: Schema.optionalKey(
    Schema.Struct({
      note: Schema.NonEmptyString,
      options: Schema.Array(Schema.NonEmptyString),
      deepLink: Schema.optionalKey(Schema.NonEmptyString),
    }),
  ),
  bottomLine: Schema.optionalKey(
    Schema.Struct({
      customers: Schema.Array(Schema.String),
      affectedJobs: Schema.NullOr(Schema.Int),
      startedAt: Schema.String,
      /** Null while the outage is ongoing or its end was never recorded. */
      endedAt: Schema.NullOr(Schema.String),
    }),
  ),
  rootCause: Schema.optionalKey(Schema.String),
  fix: Schema.optionalKey(
    Schema.Struct({
      label: Schema.String,
      url: Schema.optionalKey(Schema.String),
      status: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Duplicates the pager merged into this incident. They are never listed on their own. */
  mergedIncidents: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.NonEmptyString,
        generation: Schema.NonEmptyString,
        title: Schema.String,
        startedAt: Schema.String,
      }),
    ),
  ),
  activeAlarms: Schema.optionalKey(Schema.Int),
  brief: Schema.optionalKey(Schema.String),
  impact: Schema.optionalKey(Schema.String),
  updatedAt: Schema.optionalKey(Schema.String),
  hotpatch: Schema.optionalKey(
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      active: Schema.Boolean,
      summary: Schema.String,
      confidence: Schema.optionalKey(Schema.String),
      expiresAt: Schema.optionalKey(Schema.String),
      wave2TodoId: Schema.optionalKey(Schema.String),
    }),
  ),
  threadId: Schema.optionalKey(ThreadId),
  environmentId: Schema.optionalKey(EnvironmentId),
  nodeId: Schema.optionalKey(Schema.String),
  needsDecision: Schema.optionalKey(Schema.Boolean),
  priority: Schema.optionalKey(Schema.String),
  id: Schema.NonEmptyString,
  generation: Schema.NonEmptyString,
  evidenceRev: Schema.NullOr(Schema.Int),
  state: Schema.NonEmptyString,
  title: Schema.String,
  whatBroke: Schema.String,
  startedAt: Schema.String,
  closedAt: nullable,
  mitigations: Schema.Array(
    Schema.Struct({
      id: Schema.NonEmptyString,
      summary: Schema.String,
      status: Schema.Literals([
        "intent",
        "applied",
        "verified",
        "reverted",
        "expired",
        "failed",
        "unknown",
      ]),
      revertible: Schema.Boolean,
      expiresAt: nullable,
    }),
  ),
});
export type FocusIncident = typeof FocusIncident.Type;

const closedStates = ["CLOSED", "CLEARED", "NOT_OURS"];
// A closure that says the fire was never ours to fight.
const falseAlarms: readonly IncidentCloseOutcome[] = [
  "false_alarm",
  "customer_code",
  "dismissed_by_human",
];
type IncidentStatus = Pick<
  FocusIncident,
  "state" | "closedAt" | "needsDecision" | "hotpatch" | "phase" | "closeOutcome" | "waitingForHuman"
>;

export function isIncidentClosed(incident: Pick<FocusIncident, "state" | "closedAt" | "phase">) {
  return (
    incident.closedAt !== null ||
    incident.phase === "closed" ||
    closedStates.includes(incident.state)
  );
}

export function incidentVerdict(incident: IncidentStatus): typeof verdict.Type {
  if (isIncidentClosed(incident))
    return (
      incident.closeOutcome
        ? falseAlarms.includes(incident.closeOutcome)
        : incident.state === "NOT_OURS"
    )
      ? "false_alarm"
      : "resolved";
  // The pager says when it waits on a person. Only a pager that predates the flag escalates by state.
  if (incident.waitingForHuman ?? incident.state === "ESCALATED") return "needs_human";
  // A request bound to an open incident needs a person, whatever the pager says.
  if (incident.needsDecision) return "needs_human";
  if (
    incident.hotpatch?.active ||
    incident.phase === "on_guard" ||
    incident.phase === "mitigated" ||
    ["CONTAINED", "PROVED", "FIX_OPEN", "FIX_VERIFIED"].includes(incident.state)
  )
    return "mitigated";
  return "diagnosing";
}

const statePhase: Record<string, IncidentPhase> = {
  OPEN: "active_fire",
  OWNED: "active_fire",
  ESCALATED: "active_fire",
  CONTAINED: "on_guard",
  PROVED: "on_guard",
  FIX_OPEN: "mitigated",
  FIX_VERIFIED: "mitigated",
};

/** Where an incident sits in the response. The pager's own phase wins over its legacy state. */
export function incidentPhase(incident: IncidentStatus): IncidentPhase {
  const outcome = incidentVerdict(incident);
  if (outcome === "resolved" || outcome === "false_alarm") return "closed";
  if (incident.phase) return incident.phase;
  const phase = statePhase[incident.state] ?? "active_fire";
  // A running mitigation with nothing waiting on a person is being watched, not fought.
  return phase === "active_fire" && outcome === "mitigated" ? "on_guard" : phase;
}

/** Closing a fire must never strand a live or pending override, even during escalation. */
export function canDismissIncident(
  incident: IncidentStatus & Pick<FocusIncident, "evidenceRev" | "mitigations">,
) {
  const phase = incidentPhase(incident);
  return (
    incident.evidenceRev !== null &&
    (phase === "active_fire" || phase === "on_guard") &&
    // Expiry alone does not reverse a production override.
    incident.mitigations.every((m) => m.status === "failed" || m.status === "reverted")
  );
}
export const FocusSlot = Schema.Struct({
  ...target,
  source: FocusSource,
  id: Schema.NonEmptyString,
  title: Schema.String,
  lane: Schema.Literals(["now", "waiting"]),
  activeSlot: Schema.optionalKey(Schema.Int),
  deadlineAt: nullable,
});
export type FocusSlot = typeof FocusSlot.Type;
const mode = Schema.Literals(["probe", "ship"]);
const executionPhase = Schema.Literals([
  "idle",
  "starting",
  "working",
  "proving",
  "ready_for_review",
  "completed",
]);
export const ThreadStage = Schema.Literals(["plan", "working", "waiting", "review", "shipping"]);
export type ThreadStage = typeof ThreadStage.Type;
export const WaitingOnKind = Schema.Literals(["todo", "delegate", "pr", "ci", "thread"]);
export type WaitingOnKind = typeof WaitingOnKind.Type;
const stageText = Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000)));
export const ThreadStageInput = Schema.Struct({
  stage: ThreadStage,
  checkAfter: Schema.optionalKey(IsoDateTimeWithOffset),
  waitingOn: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(240))),
  waitingOnKind: Schema.optionalKey(WaitingOnKind),
  waitingOnRef: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(240))),
  verdict: stageText,
  whatChanged: stageText,
  verified: stageText,
  risk: stageText,
  decisionNeeded: stageText,
});
export type ThreadStageInput = typeof ThreadStageInput.Type;
export const TaskDomain = Schema.Literals(["factory", "personal"]);
export type TaskDomain = typeof TaskDomain.Type;
export function taskDomain(task: {
  readonly domain?: string | null | undefined;
  readonly kind?: string | null | undefined;
}): TaskDomain {
  if (task.domain === "factory" || task.domain === "personal") return task.domain;
  return task.kind === "incident" ? "factory" : "personal";
}

export const FocusStage = Schema.Struct({
  ...ThreadStageInput.fields,
  threadId: ThreadId,
  isFactory: Schema.optionalKey(Schema.Boolean),
  runId: nullable,
  updatedAt: Schema.String,
});
export type FocusStage = typeof FocusStage.Type;

const acknowledgement =
  /^\s*(?:copy(?: that)?|ack(?:nowledged)?|got it|understood|roger(?: that)?|sounds good|thanks|done|ok(?:ay)?)[.! ,—-]*$/i;

export function isReportAcknowledgement(line: string) {
  return acknowledgement.test(line);
}

export function hasChangeSummary(text: string, source: "legacy" | "packet" = "legacy") {
  const summary = text.trim();
  return (
    (source === "packet" || summary.length > 12) &&
    !/^no change summary recorded[.]?$/i.test(summary) &&
    !isReportAcknowledgement(summary) &&
    /\p{L}/u.test(summary)
  );
}

export const FocusOverview = Schema.Struct({
  threadId: ThreadId,
  runId: nullable,
  goal: Schema.String,
  verdict: Schema.optionalKey(Schema.String),
  decisionNeeded: Schema.optionalKey(Schema.String),
  whatChanged: Schema.String,
  verifiedStatus: Schema.String,
  sharpestRisk: Schema.String,
  safeToClose: Schema.NullOr(Schema.Boolean),
});
export type FocusOverview = typeof FocusOverview.Type;
const slotUsage = {
  used: Schema.NullOr(Schema.Int),
  cap: Schema.NullOr(Schema.Int),
  incidentBorrowed: Schema.optionalKey(Schema.Int),
};
const focusPlacement = {
  queueTopAt: Schema.optionalKey(Schema.String),
  crammedAt: Schema.optionalKey(Schema.String),
};
const mainSlot = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 }));
const kind = Schema.Literals(["goal", "lever", "task", "incident", "errand"]);
export const FocusTask = Schema.Struct({
  environmentId: EnvironmentId,
  nodeId: Schema.NonEmptyString,
  title: Schema.String,
  landmark: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(kind),
  domain: Schema.optionalKey(TaskDomain),
  autonomy: Schema.optionalKey(Schema.Literals(["auto", "human", "unclassified"])),
  lane: Schema.optionalKey(Schema.NullOr(Schema.Literals(["repair", "product", "hardening"]))),
  starterPrompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  runnable: Schema.optionalKey(Schema.Boolean),
  parked: Schema.optionalKey(Schema.Boolean),
  priority: Schema.String,
  unlocksCount: Schema.Int,
  coreLever: Schema.optionalKey(Schema.Boolean),
  ...focusPlacement,
  mode,
  starterReady: Schema.Boolean,
  project: nullable,
  deadlineAt: nullable,
  updatedAt: Schema.String,
  revision: Schema.NullOr(Schema.Union([Schema.Int, Schema.String])),
});
export type FocusTask = typeof FocusTask.Type;
/** The task state owned by the v3 Factory server. */
export const FactoryTaskState = Schema.Literals([
  "unstarted",
  "ready",
  "running",
  "sleeping",
  "waiting_release",
  "waiting_human",
  "done",
  "parked",
  "trashed",
]);
export type FactoryTaskState = typeof FactoryTaskState.Type;
export const FactoryTurnRole = Schema.Literals([
  "execute",
  "plan",
  "emergency",
  "review",
  "rollout",
  "repair",
  "custom",
]);
export type FactoryTurnRole = typeof FactoryTurnRole.Type;
export const FactoryTurnState = Schema.Literals(["queued", "active", "ended"]);
export type FactoryTurnState = typeof FactoryTurnState.Type;
export const FactoryTurnEnding = Schema.Literals([
  "done",
  "ship",
  "wait",
  "handoff",
  "sleep",
  "needs_human",
  "approve",
  "repair",
  "redesign",
  "escalate_human",
  "superseded",
]);
export type FactoryTurnEnding = typeof FactoryTurnEnding.Type;
export const FactoryEmergencyPhase = Schema.Literals([
  "none",
  "active_fire",
  "contained",
  "non_fire",
  "resolved",
]);
export type FactoryEmergencyPhase = typeof FactoryEmergencyPhase.Type;
export const FactoryAlarmState = Schema.Literals(["none", "armed", "firing", "cancelled", "acked"]);
export type FactoryAlarmState = typeof FactoryAlarmState.Type;

export const FactoryExecutionGrant = Schema.Literals(["none", "autonomous_to_done"]);
export type FactoryExecutionGrant = typeof FactoryExecutionGrant.Type;
/** Why a turn may ask for a person. */
export const FactoryRequestedPauseKind = Schema.Literals([
  "mess_report",
  "requested_checkin",
  "plan_approval",
  "customer_cost",
  "founder_gate",
  "blocked_external",
]);
export type FactoryRequestedPauseKind = typeof FactoryRequestedPauseKind.Type;
/** Every stored pause. Older workers pause without a kind, which reads as `untyped_legacy`. */
export const FactoryPauseKind = Schema.Literals([
  ...FactoryRequestedPauseKind.literals,
  "untyped_legacy",
]);
export type FactoryPauseKind = typeof FactoryPauseKind.Type;

export const FactoryWaitFor = Schema.Struct({
  target: Schema.Literals(["merged", "dev_live", "prod_live"]),
  deadlineHours: Schema.optionalKey(Schema.Number),
  afterWaitItems: Schema.optionalKey(Schema.Array(Schema.String)),
  afterWaitRole: Schema.optionalKey(FactoryTurnRole),
});
export type FactoryWaitFor = typeof FactoryWaitFor.Type;

export const FactoryTurn = Schema.Struct({
  id: Schema.String,
  taskId: Schema.String,
  turnSeq: Schema.Int,
  role: FactoryTurnRole,
  brief: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  environmentId: Schema.NullOr(EnvironmentId),
  threadBookmarkMsgId: Schema.NullOr(Schema.String),
  reuseThread: Schema.Boolean,
  reuseThreadRole: Schema.optionalKey(Schema.NullOr(Schema.String)),
  state: FactoryTurnState,
  ending: Schema.NullOr(FactoryTurnEnding),
  triggeredBy: Schema.NullOr(Schema.String),
  startedAt: Schema.NullOr(IsoDateTimeWithOffset),
  endedAt: Schema.NullOr(IsoDateTimeWithOffset),
});
export type FactoryTurn = typeof FactoryTurn.Type;

export const FactoryActiveAgent = Schema.Struct({
  threadBookmarkMsgId: Schema.optionalKey(nullable),
  threadId: Schema.NullOr(ThreadId),
  environmentId: Schema.NullOr(EnvironmentId),
  turnId: Schema.String,
  turnSeq: Schema.Int,
  role: FactoryTurnRole,
});
export type FactoryActiveAgent = typeof FactoryActiveAgent.Type;

export const FactoryBoardProviderHealth = Schema.Struct({
  providerId: Schema.String,
  status: Schema.Literals(["healthy", "throttled", "exhausted", "paused"]),
  resetsAt: Schema.NullOr(IsoDateTimeWithOffset),
  lastError: Schema.NullOr(Schema.String),
});
export type FactoryBoardProviderHealth = typeof FactoryBoardProviderHealth.Type;

export const FactoryFounderOverride = Schema.Struct({
  requestedByTaskId: Schema.optionalKey(nullable),
  requestedByThreadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  id: Schema.NullOr(Schema.String),
  reason: Schema.String,
  actions: Schema.Array(Schema.Record(Schema.String, Schema.Json)),
  status: Schema.optionalKey(Schema.Literals(["pending", "approved", "rejected", "executed"])),
  approved: Schema.optionalKey(Schema.Boolean),
});
export type FactoryFounderOverride = typeof FactoryFounderOverride.Type;

const doneOutcome = Schema.optionalKey(
  Schema.Literals([
    "merged",
    "closed",
    "superseded",
    "waived",
    "completed",
    "no_change",
    "false_positive",
    "duplicate_of",
    "already_fixed",
    "error",
    "cancelled",
  ]),
);
export const FactoryDeliveryPhase = Schema.Literals([
  "review",
  "ci_checks",
  "queueing",
  "merge_queue",
  "rolling_dev",
  "rolling_prod",
  "release_paused",
]);
export type FactoryDeliveryPhase = typeof FactoryDeliveryPhase.Type;

export const FactoryFailedCheck = Schema.Struct({
  name: Schema.String,
  conclusion: Schema.String,
  detailsUrl: Schema.optionalKey(Schema.String),
});
export type FactoryFailedCheck = typeof FactoryFailedCheck.Type;

export const FactoryDeliveryProjection = Schema.Struct({
  phase: FactoryDeliveryPhase,
  prNumber: Schema.optionalKey(Schema.Int),
  prUrl: Schema.optionalKey(Schema.String),
  stageEnteredAt: Schema.optionalKey(Schema.NullOr(IsoDateTimeWithOffset)),
  devLiveAt: Schema.optionalKey(Schema.NullOr(IsoDateTimeWithOffset)),
  releasePauseReason: Schema.optionalKey(Schema.String),
  failedChecks: Schema.optionalKey(Schema.Array(FactoryFailedCheck)),
});
export type FactoryDeliveryProjection = typeof FactoryDeliveryProjection.Type;

const turnFields = {
  delivery: Schema.optionalKey(Schema.NullOr(FactoryDeliveryProjection)),
  deliveryStage: Schema.optionalKey(
    Schema.NullOr(
      Schema.Literals([
        "intent",
        "pr_verified",
        "awaiting_review",
        "enqueue_pending",
        "enqueued",
        "merged",
        "evicted",
        "superseded",
      ]),
    ),
  ),
  doneOutcome,
  mergedSha: Schema.optionalKey(Schema.String),
  deliveryIntentId: Schema.optionalKey(Schema.String),
  autoStart: Schema.Boolean,
  starterTurn: Schema.NullOr(Schema.Literals(["execute", "plan", "emergency", "review"])),
  turns: Schema.optionalKey(Schema.Array(FactoryTurn)),
  activeAgent: Schema.optionalKey(Schema.NullOr(FactoryActiveAgent)),
  inactiveReason: Schema.optionalKey(Schema.String),
  waitFor: Schema.NullOr(FactoryWaitFor),
  waitOnTasks: Schema.optionalKey(Schema.Array(Schema.String)),
  waitDeadlineAt: nullable,
  sleepUntil: Schema.NullOr(IsoDateTimeWithOffset),
  sleepReason: Schema.NullOr(Schema.String),
  humanQuestion: Schema.NullOr(Schema.String),
  humanOptions: Schema.optionalKey(Schema.Array(Schema.String)),
  humanRecommended: Schema.NullOr(Schema.String),
  executionGrant: Schema.optionalKey(FactoryExecutionGrant),
  pauseKind: Schema.optionalKey(Schema.NullOr(FactoryPauseKind)),
  messSummary: Schema.optionalKey(nullable),
  whatBroke: Schema.optionalKey(nullable),
  blastRadius: Schema.optionalKey(nullable),
  turnsTotal: Schema.Int,
  turnsWarning: Schema.Boolean,
  nonMergeStreak: Schema.Int,
  hardStopLimit: Schema.optionalKey(Schema.Int),
  isEmergency: Schema.Boolean,
  incidentKey: Schema.NullOr(Schema.String),
  emergencyPhase: Schema.optionalKey(FactoryEmergencyPhase),
  emergencyDismissedAt: Schema.NullOr(IsoDateTimeWithOffset),
  alarmState: FactoryAlarmState,
  alarmFireAt: Schema.NullOr(IsoDateTimeWithOffset),
};
export const FactoryTaskSnapshot = Schema.Struct({
  autonomy: Schema.optionalKey(Schema.Literals(["auto", "human", "unclassified"])),
  prUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  prNumber: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  blockingDownstreamCount: Schema.optionalKey(Schema.Int),
  id: Schema.String,
  title: Schema.String,
  brief: nullable,
  acceptance: nullable,
  state: FactoryTaskState,
  repo: nullable,
  priority: Schema.optionalKey(Schema.Literals(["p0", "p1", "p2", "p3"])),
  revision: Schema.optionalKey(Schema.Int),
  ...turnFields,
});
export type FactoryTaskSnapshot = typeof FactoryTaskSnapshot.Type;

export const FactoryBoard = Schema.Struct({
  emergencies: Schema.Array(FactoryTaskSnapshot),
  needsYou: Schema.Array(FactoryTaskSnapshot),
  running: Schema.Array(FactoryTaskSnapshot),
  sleeping: Schema.Array(FactoryTaskSnapshot),
  waitingRelease: Schema.Array(FactoryTaskSnapshot),
  ready: Schema.Array(FactoryTaskSnapshot),
  providers: Schema.Array(FactoryBoardProviderHealth),
  founderOverrides: Schema.Array(FactoryFounderOverride),
  turnsWarnings: Schema.Array(FactoryTaskSnapshot),
  /** The `needsYou` tasks that stopped on a mess report. */
  messReports: Schema.optionalKey(Schema.Array(FactoryTaskSnapshot)),
  updatedAt: Schema.optionalKey(IsoDateTimeWithOffset),
});
export type FactoryBoard = typeof FactoryBoard.Type;

export const FactoryDigestMessKind = Schema.Literals([
  "mess_report",
  "release_rollback",
  "evict_main",
  "emergency",
]);
export type FactoryDigestMessKind = typeof FactoryDigestMessKind.Type;
export const FactoryDigestMess = Schema.Struct({
  kind: FactoryDigestMessKind,
  /** Null for a rollback that matches no Factory task. */
  taskId: nullable,
  title: Schema.String,
  repo: nullable,
  pauseKind: Schema.NullOr(FactoryPauseKind),
  whatBroke: nullable,
  messSummary: nullable,
  blastRadius: nullable,
  threadId: Schema.NullOr(ThreadId),
  prNumber: Schema.NullOr(Schema.Int),
  prUrl: nullable,
  occurredAt: IsoDateTimeWithOffset,
});
export type FactoryDigestMess = typeof FactoryDigestMess.Type;
const digestTask = {
  taskId: Schema.String,
  title: Schema.String,
  repo: nullable,
  lane: nullable,
  priority: Schema.Literals(["p0", "p1", "p2", "p3"]),
  doneOutcome: Schema.String,
  threadId: Schema.NullOr(ThreadId),
  doneAt: IsoDateTimeWithOffset,
  turnsTotal: Schema.Int,
};
export const FactoryDigestShipped = Schema.Struct({
  ...digestTask,
  mergedSha: nullable,
  prNumber: Schema.NullOr(Schema.Int),
  prUrl: nullable,
  reviewRounds: Schema.Int,
});
export type FactoryDigestShipped = typeof FactoryDigestShipped.Type;
export const FactoryDigestOp = Schema.Struct({ ...digestTask, doneReason: nullable });
export type FactoryDigestOp = typeof FactoryDigestOp.Type;
/** Where tracked time went. The four buckets never overlap and add up to `totalTrackedSeconds`. */
export const FactoryDigestFlow = Schema.Struct({
  activeSeconds: Schema.Number,
  necessaryHumanWaitSeconds: Schema.Number,
  avoidableHumanWaitSeconds: Schema.Number,
  otherWaitSeconds: Schema.Number,
  totalTrackedSeconds: Schema.Number,
  activePct: Schema.Number,
  necessaryHumanWaitPct: Schema.Number,
  avoidableHumanWaitPct: Schema.Number,
  otherWaitPct: Schema.Number,
  humanPauses: Schema.Struct({
    necessary: Schema.Int,
    avoidable: Schema.Int,
    byKind: Schema.Record(FactoryPauseKind, Schema.Int),
  }),
});
export type FactoryDigestFlow = typeof FactoryDigestFlow.Type;
export const FactoryDigestGlanceTelemetry = Schema.Struct({
  count: Schema.Int,
  p50Seconds: Schema.NullOr(Schema.Number),
  escalatedCount: Schema.Int,
});
export type FactoryDigestGlanceTelemetry = typeof FactoryDigestGlanceTelemetry.Type;
export const FactoryDigest = Schema.Struct({
  environmentId: EnvironmentId,
  generatedAt: IsoDateTimeWithOffset,
  windowHours: Schema.Int,
  windowStart: IsoDateTimeWithOffset,
  windowEnd: IsoDateTimeWithOffset,
  messesAndAlerts: Schema.Array(FactoryDigestMess),
  shipped: Schema.Array(FactoryDigestShipped),
  completedOps: Schema.Array(FactoryDigestOp),
  flowEfficiency: FactoryDigestFlow,
  glanceTelemetry: FactoryDigestGlanceTelemetry,
  plainText: Schema.String,
});
export type FactoryDigest = typeof FactoryDigest.Type;

export const FactoryLineupHistoryReason = Schema.Literals([
  "added",
  "removed",
  "done",
  "parked",
  "trashed",
]);
export type FactoryLineupHistoryReason = typeof FactoryLineupHistoryReason.Type;
export const FactoryLineupHistoryItem = Schema.Struct({
  nodeId: Schema.NonEmptyString,
  title: Schema.String,
  landmark: Schema.optionalKey(Schema.String),
  state: FactoryTaskState,
  doneOutcome,
  autonomy: Schema.optionalKey(Schema.Literals(["auto", "human", "unclassified"])),
  lane: Schema.optionalKey(Schema.NullOr(Schema.Literals(["repair", "product", "hardening"]))),
  priority: Schema.optionalKey(Schema.String),
  project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  starterPrompt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  threadId: Schema.optionalKey(Schema.NullOr(ThreadId)),
  environmentId: Schema.optionalKey(Schema.NullOr(EnvironmentId)),
  firstAddedAt: Schema.String,
  lastAddedAt: Schema.String,
  lastRemovedAt: Schema.NullOr(Schema.String),
  lastReason: FactoryLineupHistoryReason,
  lastActivityAt: Schema.String,
  updatedAt: Schema.String,
  revision: Schema.NullOr(Schema.Union([Schema.Int, Schema.String])),
});
export type FactoryLineupHistoryItem = typeof FactoryLineupHistoryItem.Type;
export const PipelineHealthItem = Schema.Struct({
  key: Schema.NonEmptyString,
  title: Schema.String,
  severity: Schema.Literals(["warn", "critical"]),
  summary: Schema.String,
  detail: Schema.String,
  /** An http(s) link to the evidence, or null. */
  actionUrl: nullable,
  /** `updatedAt` of the first report that showed this problem at this severity. */
  since: Schema.String,
});
export type PipelineHealthItem = typeof PipelineHealthItem.Type;
/**
 * The delivery pipeline between a merged change and production: merge queue,
 * post-merge review, Dev replay and nightly CI. Never a customer incident.
 */
export const PipelineHealth = Schema.Struct({
  ok: Schema.Boolean,
  /** The checker stopped reporting, so `items` are its last known findings. */
  stale: Schema.Boolean,
  degradedCount: Schema.Int,
  updatedAt: nullable,
  items: Schema.Array(PipelineHealthItem),
});
export type PipelineHealth = typeof PipelineHealth.Type;
export const FactoryHealth = Schema.Struct({
  connected: Schema.Boolean,
  unlaunchableCount: Schema.Int,
  runningCount: Schema.Int,
  queuedCount: Schema.Int,
  escalatedCount: Schema.Int,
  shippedCount: Schema.Int,
  doomLoopWarnings: Schema.Int,
  longAutoWarnings: Schema.Int,
  lanes: Schema.Array(
    Schema.Struct({
      lane: Schema.String,
      active: Schema.Int,
      cap: Schema.Int,
      queued: Schema.Int,
    }),
  ),
  items: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      severity: Schema.Literals(["info", "warn", "critical"]),
      title: Schema.String,
      summary: Schema.String,
      taskId: Schema.optionalKey(Schema.String),
    }),
  ),
});
export type FactoryHealth = typeof FactoryHealth.Type;

export const FactoryCustomerStatus = Schema.Literals(["stalled", "recovering", "green"]);
export type FactoryCustomerStatus = typeof FactoryCustomerStatus.Type;

export const FactoryProductionStatus = Schema.Literals([
  "healthy",
  "degraded",
  "stalled",
  "unknown",
]);
export type FactoryProductionStatus = typeof FactoryProductionStatus.Type;

export const FactoryIncidentStatus = Schema.Literals([
  "stalled",
  "degraded",
  "contained",
  "recovered",
]);
export type FactoryIncidentStatus = typeof FactoryIncidentStatus.Type;

export const FactoryIncidentStage = Schema.Literals([
  "diagnosing",
  "contained",
  "patching",
  "deploying",
  "converging",
  "verifying",
  "recovered",
]);
export type FactoryIncidentStage = typeof FactoryIncidentStage.Type;

export const FactoryIncidentFixStage = Schema.Literals([
  "queued",
  "patching",
  "reviewing",
  "deploying",
  "converging",
  "live",
  "merged",
  "blocked",
  "closed",
]);
export type FactoryIncidentFixStage = typeof FactoryIncidentFixStage.Type;

export const FactoryIncidentFixReview = Schema.Literals([
  "none",
  "blocking",
  "approved",
  "post_hoc",
]);
export type FactoryIncidentFixReview = typeof FactoryIncidentFixReview.Type;

export const FactoryProductionHealth = Schema.Struct({
  status: FactoryProductionStatus,
  observedAt: Schema.NullOr(IsoDateTimeWithOffset),
  source: Schema.optionalKey(Schema.String),
  runningVms: Schema.NullOr(Schema.Int),
  queuedJobs: Schema.NullOr(Schema.Int),
  oldestQueueWaitSeconds: Schema.NullOr(Schema.Number),
  stalledRegions: Schema.Array(Schema.String),
  slowQueries: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      region: Schema.optionalKey(Schema.String),
      durationSeconds: Schema.Number,
      count: Schema.optionalKey(Schema.Int),
    }),
  ),
  replicas: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      role: Schema.Literals(["leader", "standby"]),
      version: Schema.String,
      ready: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  stale: Schema.Boolean,
  converged: Schema.NullOr(Schema.Boolean),
});
export type FactoryProductionHealth = typeof FactoryProductionHealth.Type;

export const FactoryIncidentModel = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  serviceTier: Schema.optionalKey(Schema.String),
});
export type FactoryIncidentModel = typeof FactoryIncidentModel.Type;

export const FactoryIncidentChat = Schema.Struct({
  taskId: Schema.String,
  title: Schema.String,
  state: FactoryTaskState,
  active: Schema.Boolean,
  role: Schema.optionalKey(FactoryTurnRole),
  turnId: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(ThreadId),
  environmentId: Schema.optionalKey(EnvironmentId),
  threadBookmarkMsgId: Schema.optionalKey(Schema.String),
  model: Schema.NullOr(FactoryIncidentModel),
  startedAt: Schema.NullOr(IsoDateTimeWithOffset),
  endedAt: Schema.NullOr(IsoDateTimeWithOffset),
});
export type FactoryIncidentChat = typeof FactoryIncidentChat.Type;

export const FactoryIncidentFix = Schema.Struct({
  ...FactoryIncidentChat.fields,
  repo: Schema.optionalKey(Schema.String),
  stage: FactoryIncidentFixStage,
  sev1FastPath: Schema.Boolean,
  review: FactoryIncidentFixReview,
  delivery: Schema.NullOr(FactoryDeliveryProjection),
  audit: Schema.NullOr(FactoryIncidentChat),
});
export type FactoryIncidentFix = typeof FactoryIncidentFix.Type;

export const FactoryIncidentEdge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: Schema.Literals(["absorbed_into", "repaired_by", "audited_by"]),
});
export type FactoryIncidentEdge = typeof FactoryIncidentEdge.Type;

export const FactoryIncidentDetector = Schema.Struct({
  detector: Schema.String,
  region: Schema.optionalKey(Schema.String),
  status: FactoryCustomerStatus,
  alertCount: Schema.Int,
  firstSeenAt: IsoDateTimeWithOffset,
  lastSeenAt: IsoDateTimeWithOffset,
});
export type FactoryIncidentDetector = typeof FactoryIncidentDetector.Type;

export const FactoryAffectedCustomer = Schema.Struct({
  customer: Schema.String,
  status: FactoryCustomerStatus,
  alertCount: Schema.Int,
  firstSeenAt: IsoDateTimeWithOffset,
  lastSeenAt: IsoDateTimeWithOffset,
  detectors: Schema.Array(FactoryIncidentDetector),
});
export type FactoryAffectedCustomer = typeof FactoryAffectedCustomer.Type;

export const FactoryIncident = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  incidentKey: Schema.String,
  generation: Schema.Int,
  platform: Schema.Boolean,
  status: FactoryIncidentStatus,
  stage: FactoryIncidentStage,
  openedAt: IsoDateTimeWithOffset,
  startedAt: IsoDateTimeWithOffset,
  containedAt: Schema.NullOr(IsoDateTimeWithOffset),
  recoveredAt: Schema.NullOr(IsoDateTimeWithOffset),
  downtimeSeconds: Schema.Number,
  alarmState: FactoryAlarmState,
  ringAt: Schema.NullOr(IsoDateTimeWithOffset),
  emergencyDismissedAt: Schema.NullOr(IsoDateTimeWithOffset),
  regions: Schema.Array(Schema.String),
  alertCount: Schema.Int,
  affectedCustomers: Schema.Array(FactoryAffectedCustomer),
  coordination: Schema.Struct({
    commander: FactoryIncidentChat,
    supporting: Schema.Array(FactoryIncidentChat),
    fixes: Schema.Array(FactoryIncidentFix),
    activeFixTaskId: nullable,
    edges: Schema.Array(FactoryIncidentEdge),
  }),
});
export type FactoryIncident = typeof FactoryIncident.Type;

export const FactoryIncidentFeed = Schema.Struct({
  serverTime: IsoDateTimeWithOffset,
  production: FactoryProductionHealth,
  incidents: Schema.Array(FactoryIncident),
});
export type FactoryIncidentFeed = typeof FactoryIncidentFeed.Type;

export const FactoryOpsStrip = Schema.Struct({
  board: Schema.optionalKey(FactoryBoard),
  incidentFeed: Schema.optionalKey(FactoryIncidentFeed),
  providers: Schema.optionalKey(Schema.Array(FactoryBoardProviderHealth)),
  founderOverrides: Schema.optionalKey(Schema.Array(FactoryFounderOverride)),
  factoryHealth: Schema.optionalKey(FactoryHealth),
  // A gate can precede the first worker thread. Keep those tasks addressable too.
  factoryBoard: Schema.optionalKey(
    Schema.Struct({
      needsYou: Schema.Array(Schema.String),
      running: Schema.Array(Schema.String),
      lineup: Schema.Array(Schema.String),
      queuePinned: Schema.optionalKey(Schema.Array(Schema.String)),
      lineupSize: Schema.optionalKey(FactoryRosterSettings.fields.size),
    }),
  ),
  lineupHistory: Schema.optionalKey(Schema.Array(FactoryLineupHistoryItem)),
  stages: Schema.optionalKey(Schema.Array(FocusStage)),
  factoryThreadIds: Schema.optionalKey(Schema.Array(ThreadId)),
  planActions: Schema.optionalKey(Schema.Array(FocusItem)),
  reviews: Schema.optionalKey(Schema.Array(FocusOverview)),
  planning: Schema.optionalKey(Schema.Array(ThreadId)),
  shipping: Schema.optionalKey(Schema.Array(ThreadId)),
  reviewActions: Schema.optionalKey(Schema.Array(FocusItem)),
  readyTotalCount: Schema.optionalKey(Schema.Int),
  gatedTasks: Schema.optionalKey(Schema.Array(FocusTask)),
  readyTasks: Schema.optionalKey(Schema.Array(FocusTask)),
  personalTasks: Schema.optionalKey(Schema.Array(FocusTask)),
  taskLinks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        environmentId: Schema.optionalKey(EnvironmentId),
        threadId: ThreadId,
        nodeId: Schema.String,
        domain: Schema.optionalKey(TaskDomain),
        errand: Schema.optionalKey(Schema.Boolean),
        priority: Schema.optionalKey(Schema.String),
        unlocksCount: Schema.optional(Schema.Int),
        coreLever: Schema.optional(Schema.Boolean),
        ...focusPlacement,
        planReady: Schema.optionalKey(Schema.Boolean),
        /** False when a different chat is the active task thread. */
        primary: Schema.optionalKey(Schema.Boolean),
        settlement: Schema.optionalKey(
          Schema.Struct({ landmark: Schema.String, revision: Schema.Int }),
        ),
        mode,
        phase: Schema.NullOr(executionPhase),
      }),
    ),
  ),
  environmentId: EnvironmentId,
  incidents: Schema.Array(FocusIncident),
  customerWatchHistory: Schema.optionalKey(Schema.Array(FocusIncident)),
  /** Sent only while the pipeline is degraded or its checker is stale. */
  pipelineHealth: Schema.optionalKey(PipelineHealth),
  intakeCount: Schema.optionalKey(Schema.Int),
  needsYou: Schema.Array(FocusItem),
  activeSlots: Schema.Struct({
    ...slotUsage,
    items: Schema.Array(FocusSlot),
  }),
  sources: Schema.Record(FocusSource, sourceStatus),
  updatedAt: Schema.String,
});
export type FactoryOpsStrip = typeof FactoryOpsStrip.Type;

const taskFields = {
  id: Schema.NonEmptyString,
  title: Schema.String,
  landmark: Schema.optionalKey(nullable),
  kind,
  icon: nullable,
  priority: Schema.String,
  description: Schema.String,
  starterPrompt: nullable,
};
export const FactoryGate = Schema.Struct({
  kind: Schema.Literals(["plan_approval", "review", "triage", "retry_limit", "andon"]),
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      effect: Schema.Literals(["approve", "reject", "park", "resume"]),
      recommended: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  raisedAt: Schema.String,
});
export type FactoryGate = typeof FactoryGate.Type;
export const FactoryTaskOrigin = Schema.Struct({
  kind: Schema.Literals(["chat", "incident", "system", "legacy"]),
  threadId: Schema.optionalKey(Schema.String),
  environmentId: Schema.optionalKey(Schema.String),
  incidentKey: Schema.optionalKey(Schema.String),
  prUrl: Schema.optionalKey(Schema.String),
});
export type FactoryTaskOrigin = typeof FactoryTaskOrigin.Type;

export const FactoryGraphNode = Schema.Struct({
  doneOutcome,
  state: Schema.optionalKey(FactoryTaskState),
  factoryTask: Schema.optionalKey(FactoryTaskSnapshot),
  mergedSha: turnFields.mergedSha,
  deliveryIntentId: turnFields.deliveryIntentId,
  turns: turnFields.turns,
  activeAgent: turnFields.activeAgent,
  inactiveReason: turnFields.inactiveReason,
  humanOptions: turnFields.humanOptions,
  hardStopLimit: turnFields.hardStopLimit,
  autoStart: Schema.optionalKey(turnFields.autoStart),
  starterTurn: Schema.optionalKey(turnFields.starterTurn),
  waitFor: Schema.optionalKey(turnFields.waitFor),
  waitOnTasks: turnFields.waitOnTasks,
  waitDeadlineAt: Schema.optionalKey(turnFields.waitDeadlineAt),
  sleepUntil: Schema.optionalKey(turnFields.sleepUntil),
  sleepReason: Schema.optionalKey(turnFields.sleepReason),
  humanQuestion: Schema.optionalKey(turnFields.humanQuestion),
  humanRecommended: Schema.optionalKey(turnFields.humanRecommended),
  executionGrant: turnFields.executionGrant,
  pauseKind: turnFields.pauseKind,
  messSummary: turnFields.messSummary,
  whatBroke: turnFields.whatBroke,
  blastRadius: turnFields.blastRadius,
  turnsTotal: Schema.optionalKey(turnFields.turnsTotal),
  turnsWarning: Schema.optionalKey(turnFields.turnsWarning),
  nonMergeStreak: Schema.optionalKey(turnFields.nonMergeStreak),
  isEmergency: Schema.optionalKey(turnFields.isEmergency),
  incidentKey: Schema.optionalKey(turnFields.incidentKey),
  emergencyPhase: turnFields.emergencyPhase,
  emergencyDismissedAt: Schema.optionalKey(turnFields.emergencyDismissedAt),
  alarmState: Schema.optionalKey(turnFields.alarmState),
  alarmFireAt: Schema.optionalKey(turnFields.alarmFireAt),
  origin: Schema.optionalKey(Schema.NullOr(FactoryTaskOrigin)),
  autonomy: Schema.optionalKey(Schema.Literals(["auto", "human", "unclassified"])),
  escalated: Schema.optionalKey(Schema.Boolean),
  gate: Schema.optionalKey(Schema.NullOr(FactoryGate)),
  lane: Schema.optionalKey(Schema.NullOr(Schema.Literals(["repair", "product", "hardening"]))),
  attemptNum: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  delivery: turnFields.delivery,
  deliveryStage: turnFields.deliveryStage,
  threadTitle: Schema.optionalKey(nullable),
  detailLoaded: Schema.optionalKey(Schema.Boolean),
  hasStarterPrompt: Schema.optionalKey(Schema.Boolean),
  owner: Schema.optionalKey(Schema.String),
  domain: Schema.optionalKey(TaskDomain),
  ...taskFields,
  status: Schema.String,
  triageState: Schema.Literals(["intake", "placed", "parked"]),
  mode,
  effectivePriority: Schema.String,
  activeSlot: Schema.NullOr(mainSlot),
  ...focusPlacement,
  unlocksCount: Schema.Int,
  unlocksIds: Schema.Array(Schema.String),
  blockedBy: Schema.Array(Schema.String),
  parentId: nullable,
  project: nullable,
  acceptance: nullable,
  contextPacket: nullable,
  reportSummary: nullable,
  reportRef: nullable,
  proposedPrereqs: Schema.Array(Schema.Struct(taskFields)),
  execution: Schema.NullOr(
    Schema.Struct({
      attemptId: nullable,
      environmentId: Schema.NullOr(EnvironmentId),
      threadId: Schema.NullOr(ThreadId),
      phase: executionPhase,
    }),
  ),
  deadlineAt: nullable,
  threadId: Schema.NullOr(ThreadId),
  environmentId: Schema.NullOr(EnvironmentId),
  threadStatus: nullable,
  threadStage: Schema.optionalKey(ThreadStage),
  doneAt: nullable,
  updatedAt: Schema.String,
  revision: Schema.NullOr(Schema.Union([Schema.Int, Schema.String])),
});
export type FactoryGraphNode = typeof FactoryGraphNode.Type;
export const FactoryGraphEdge = Schema.Struct({
  from: Schema.NonEmptyString,
  to: Schema.NonEmptyString,
  kind: Schema.Literals(["blocks", "parent", "retires"]),
});
export type FactoryGraphEdge = typeof FactoryGraphEdge.Type;
export const FactoryClusterCounts = Schema.Record(
  Schema.String,
  Schema.Struct({
    open: Schema.Int,
    done: Schema.Int,
    p0: Schema.Int,
    p1: Schema.Int,
  }),
);
export const FactoryGraphResponse = Schema.Struct({
  board: Schema.optionalKey(FactoryBoard),
  factoryHealth: Schema.optionalKey(FactoryHealth),
  openTotal: Schema.optionalKey(Schema.Int),
  openCursor: Schema.optionalKey(nullable),
  completedTotal: Schema.optionalKey(Schema.Int),
  completedCursor: Schema.optionalKey(nullable),
  clusterCounts: Schema.optionalKey(FactoryClusterCounts),
  primaryOwner: Schema.optionalKey(Schema.String),
  environmentId: EnvironmentId,
  updatedAt: Schema.String,
  nodes: Schema.Array(FactoryGraphNode),
  completedNodes: Schema.Array(FactoryGraphNode),
  trashedNodes: Schema.optionalKey(Schema.Array(FactoryGraphNode)),
  edges: Schema.Array(FactoryGraphEdge),
  leverageRanking: Schema.Array(Schema.String),
  intakeCount: Schema.Int,
  activeSlots: Schema.Struct(slotUsage),
  sources: FactoryOpsStrip.fields.sources,
});
export type FactoryGraphResponse = typeof FactoryGraphResponse.Type;

export const FactorySearchTasksInput = Schema.Struct({
  environmentId: EnvironmentId,
  q: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.Literals(["open", "done", "parked", "all"])),
  domain: Schema.optionalKey(Schema.Literals(["factory", "personal", "all"])),
  cluster: Schema.optionalKey(Schema.String),
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  cursor: Schema.optionalKey(Schema.String),
  /** Also list Stage-1 Glances, which are hidden by default. */
  includeTelemetry: Schema.optionalKey(Schema.Boolean),
});
export type FactorySearchTasksInput = typeof FactorySearchTasksInput.Type;
export const FactoryTaskSearchMatch = Schema.Struct({
  source: Schema.Literals(["user", "assistant", "ledger", "field"]),
  field: Schema.optionalKey(Schema.String),
  label: Schema.optionalKey(Schema.String),
  snippet: Schema.String,
  threadId: Schema.optionalKey(ThreadId),
  environmentId: Schema.optionalKey(EnvironmentId),
  messageId: Schema.optionalKey(Schema.String),
  messageCreatedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  quality: Schema.optionalKey(Schema.Number),
  hits: Schema.optionalKey(Schema.Int),
});
export type FactoryTaskSearchMatch = typeof FactoryTaskSearchMatch.Type;
export const FactorySearchTasksResult = Schema.Struct({
  matches: Schema.optionalKey(Schema.Record(Schema.String, FactoryTaskSearchMatch)),
  environmentId: EnvironmentId,
  items: Schema.Array(FactoryGraphNode),
  total: Schema.Int,
  nextCursor: nullable,
  query: Schema.String,
});
export type FactorySearchTasksResult = typeof FactorySearchTasksResult.Type;
export const FactoryGetTaskInput = Schema.Struct({
  environmentId: EnvironmentId,
  nodeId: Schema.NonEmptyString,
});
export type FactoryGetTaskInput = typeof FactoryGetTaskInput.Type;
export const FactoryGetTaskResult = Schema.Struct({
  environmentId: EnvironmentId,
  node: FactoryGraphNode,
  edges: Schema.Array(FactoryGraphEdge),
});
export type FactoryGetTaskResult = typeof FactoryGetTaskResult.Type;

const tier = Schema.Literals(["1m", "5m", "15m"]);
export const FactoryGraphReport = Schema.Struct({
  environmentId: EnvironmentId,
  nodeId: Schema.NonEmptyString,
  source: Schema.Literals(["checkin", "ledger"]),
  tier,
  summary: Schema.String,
  body: Schema.String,
  verifiedStatus: nullable,
  safeToClose: Schema.NullOr(Schema.Boolean),
});
export type FactoryGraphReport = typeof FactoryGraphReport.Type;
const nodeId = Schema.NonEmptyString.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/));
const requestId = Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(128)));
const subject = {
  environmentId: EnvironmentId,
  nodeId,
  expectedRevision: Schema.optionalKey(Schema.Int),
};
const priority = Schema.Literals(["p0", "p1", "p2", "p3"]);
const newTask = {
  autoStart: Schema.optionalKey(turnFields.autoStart),
  starterTurn: Schema.optionalKey(turnFields.starterTurn),
  waitFor: Schema.optionalKey(turnFields.waitFor),
  repo: Schema.optionalKey(Schema.NonEmptyString),
  provenance: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  title: Schema.NonEmptyString.check(Schema.isMaxLength(300)),
  description: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(kind),
  domain: Schema.optionalKey(TaskDomain),
  priority: Schema.optionalKey(priority),
  mode: Schema.optionalKey(mode),
  icon: Schema.optionalKey(nullable),
  starterPrompt: Schema.optionalKey(nullable),
  project: Schema.optionalKey(nullable),
  acceptance: Schema.optionalKey(nullable),
  contextPacket: Schema.optionalKey(nullable),
  requestId,
};
const factorySubject = {
  environmentId: EnvironmentId,
  taskId: nodeId,
  expectedRevision: subject.expectedRevision,
};
export const FactoryGraphAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("set_lineup"),
    environmentId: EnvironmentId,
    size: Schema.optionalKey(FactoryRosterSettings.fields.size),
    before: Schema.Array(nodeId),
    after: Schema.Array(nodeId).check(Schema.isMaxLength(MAX_FACTORY_ROSTER_SIZE)),
    queuePinnedBefore: Schema.optionalKey(Schema.Array(nodeId)),
    queuePinnedAfter: Schema.optionalKey(Schema.Array(nodeId)),
  }),
  Schema.Struct({
    ...factorySubject,
    action: Schema.Literal("set_autonomy"),
    autonomy: Schema.Literals(["auto", "human"]),
  }),
  Schema.Struct({
    ...factorySubject,
    action: Schema.Literal("resolve_gate"),
    optionId: Schema.NonEmptyString,
    note: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literals(["incident_chat", "dismiss_incident", "silence_incident"]),
    generation: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
    evidenceRev: Schema.NullOr(Schema.Int),
  }),
  Schema.Struct({ environmentId: EnvironmentId, action: Schema.Literal("triage"), requestId }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("create"),
    ...newTask,
    dependsOn: Schema.optionalKey(Schema.Array(nodeId)),
    blocks: Schema.optionalKey(Schema.Array(nodeId)),
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literals(["add_followup", "attach_child"]),
    ...newTask,
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literal("promote"),
    slot: Schema.optionalKey(mainSlot),
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literals(["park", "unpark", "accept_prereqs", "cram", "uncram", "clear_queue"]),
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literals(["trash", "restore"]),
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literal("done"),
    settlement: Schema.optionalKey(Schema.Struct({ threadId: ThreadId, errand: Schema.Boolean })),
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literal("regenerate"),
    threadId: Schema.optionalKey(ThreadId),
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literal("start"),
    /** Opening an existing chat must not launch a new agent if the link was removed. */
    resumeThreadId: Schema.optionalKey(ThreadId),
    projectId: Schema.optionalKey(ProjectId),
    starterPrompt: Schema.optionalKey(nullable),
    /** The parent task's chat, when the client already knows it. The server looks it up otherwise. */
    parentThreadId: Schema.optionalKey(ThreadId),
  }),
  // Hands a subtask to the chat already working on its parent instead of opening another thread.
  Schema.Struct({ ...subject, action: Schema.Literal("send_to_parent") }),
  Schema.Struct({ ...subject, action: Schema.Literal("priority"), priority }),
  Schema.Struct({ ...subject, action: Schema.Literal("set_domain"), domain: TaskDomain }),
  Schema.Struct({ ...subject, action: Schema.Literal("bump") }),
  Schema.Struct({
    ...subject,
    action: Schema.Literal("rename"),
    landmark: Schema.NonEmptyString.check(Schema.isMaxLength(32)),
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literal("discuss"),
    projectId: Schema.optionalKey(ProjectId),
    requestId: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  }),
  Schema.Struct({ ...subject, action: Schema.Literal("save_prompt"), starterPrompt: nullable }),
  Schema.Struct({
    ...subject,
    action: Schema.Literals(["link", "unlink"]),
    targetNodeId: nodeId,
    edgeKind: FactoryGraphEdge.fields.kind,
  }),
  Schema.Struct({
    ...subject,
    action: Schema.Literal("submit_report"),
    tier,
    summary: Schema.NonEmptyString,
    body: Schema.NonEmptyString,
    verifiedStatus: Schema.NonEmptyString,
    safeToClose: Schema.Boolean,
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("reply_task"),
    taskId: nodeId,
    message: Schema.NonEmptyString,
    options: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("dismiss_emergency"),
    dismissed: Schema.optionalKey(Schema.Boolean),
    taskId: nodeId,
    expectedGeneration: Schema.optionalKey(Schema.Int),
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("alarm_action"),
    taskId: nodeId,
    alarmAction: Schema.Literals(["snooze", "cancel", "ring_now"]),
    minutes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 15 }))),
    reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
    expectedGeneration: Schema.optionalKey(Schema.Int),
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("resolve_override"),
    overrideId: Schema.NonEmptyString,
    decision: Schema.Literals(["approve", "reject"]),
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("provider_action"),
    providerId: Schema.NonEmptyString,
    providerAction: Schema.Literals(["pause", "resume", "reset"]),
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("wake_task"),
    taskId: nodeId,
    message: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("reopen_in_lineup"),
    reuse_thread: Schema.optionalKey(Schema.Boolean),
    taskId: nodeId,
  }),
  Schema.Struct({
    environmentId: EnvironmentId,
    action: Schema.Literal("intervene_task"),
    reuse_thread: Schema.optionalKey(Schema.Boolean),
    taskId: nodeId,
    interveneAction: Schema.Literals(["evict_mq", "evict_main", "reopen_turn", "unpause"]),
    reason: Schema.NonEmptyString,
    brief: Schema.optionalKey(Schema.String),
  }),
]);
export type FactoryGraphAction = typeof FactoryGraphAction.Type;
export const FactoryLineupReceipt = Schema.Struct({
  lineup: Schema.Array(Schema.String),
  queuePinned: Schema.Array(Schema.String),
  lineupSize: FactoryRosterSettings.fields.size,
});
export type FactoryLineupReceipt = typeof FactoryLineupReceipt.Type;

export const FactoryGraphActionResult = Schema.Struct({
  queued: Schema.optionalKey(Schema.Boolean),
  environmentId: EnvironmentId,
  nodeId: nullable,
  threadId: Schema.optionalKey(ThreadId),
  draft: Schema.optionalKey(Schema.String),
  runId: Schema.optionalKey(Schema.String),
  lineup: Schema.optionalKey(FactoryLineupReceipt),
});
export type FactoryGraphActionResult = typeof FactoryGraphActionResult.Type;

export const DECISION_NOTE_MAX_LENGTH = 12_000;
export const FactoryOpsAction = Schema.Struct({
  ...target,
  id: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  optionId: Schema.NonEmptyString,
  note: Schema.optionalKey(TrimmedString.check(Schema.isMaxLength(DECISION_NOTE_MAX_LENGTH))),
  reason: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2000))),
});
export type FactoryOpsAction = typeof FactoryOpsAction.Type;
export const FactoryOpsActionResult = Schema.Struct(target);

export const LedgerNoteInput = Schema.Struct({
  kind: Schema.Literals(["charter", "constraint", "decision", "rejected", "open"]),
  text: LedgerText,
  evidenceMessageId: Schema.optional(Schema.String),
  basis: Schema.optional(LedgerBasis),
  supersedes: Schema.optional(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  revisitIf: Schema.optional(LedgerText),
  check: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
});
export type LedgerNoteInput = typeof LedgerNoteInput.Type;
export const ArtifactPublishInput = Schema.Struct({
  name: LedgerText,
  ref: LedgerText,
  fields: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
});
export type ArtifactPublishInput = typeof ArtifactPublishInput.Type;
export const ArtifactAwaitInput = Schema.Struct({
  producerThreadId: Schema.String,
  name: LedgerText,
  deadline: Schema.String,
  predicate: Schema.optional(Schema.Record(Schema.String, Schema.Json)),
  pinWant: Schema.optional(Schema.Boolean),
});
export type ArtifactAwaitInput = typeof ArtifactAwaitInput.Type;
export const SpinoffInput = Schema.Struct({
  title: LedgerText,
  task: Schema.String.check(Schema.isMinLength(1)),
  clientRequestId: Schema.optional(Schema.String),
});
export const DetourInput = Schema.Struct({
  ...SpinoffInput.fields,
  name: LedgerText,
  deadline: Schema.String,
  predicate: ArtifactAwaitInput.fields.predicate,
});
export const FactorySplitResult = Schema.Struct({
  threadId: Schema.String,
  link: Schema.optional(Schema.String),
  relationship: Schema.Literals(["detour", "spinoff"]),
  depth: Schema.Int,
  breadcrumb: Schema.String,
  parked: Schema.Boolean,
  yakShaveCheckRequired: Schema.Boolean,
  next: Schema.String,
});

export const ProductionHealthStatus = Schema.Literals([
  "healthy",
  "degraded",
  "stalled",
  "unknown",
]);
export type ProductionHealthStatus = typeof ProductionHealthStatus.Type;

export const ProductionReplica = Schema.Struct({
  name: Schema.String,
  role: Schema.String,
  version: Schema.String,
  ready: Schema.optionalKey(Schema.Boolean),
});
export type ProductionReplica = typeof ProductionReplica.Type;

export const ProductionSlowQuery = Schema.Struct({
  name: Schema.String,
  region: Schema.optionalKey(Schema.String),
  durationSeconds: Schema.Number,
  count: Schema.optionalKey(Schema.Int),
});
export type ProductionSlowQuery = typeof ProductionSlowQuery.Type;

export const ProductionHealthSnapshot = Schema.Struct({
  status: ProductionHealthStatus,
  observedAt: Schema.NullOr(Schema.String),
  source: Schema.optionalKey(Schema.String),
  runningVms: Schema.NullOr(Schema.Int),
  queuedJobs: Schema.NullOr(Schema.Int),
  oldestQueueWaitSeconds: Schema.NullOr(Schema.Number),
  stalledRegions: Schema.Array(Schema.String),
  slowQueries: Schema.Array(ProductionSlowQuery),
  replicas: Schema.Array(ProductionReplica),
  stale: Schema.Boolean,
  converged: Schema.NullOr(Schema.Boolean),
});
export type ProductionHealthSnapshot = typeof ProductionHealthSnapshot.Type;

export const UnifiedIncidentStatus = Schema.Literals([
  "stalled",
  "degraded",
  "contained",
  "recovered",
]);
export type UnifiedIncidentStatus = typeof UnifiedIncidentStatus.Type;

export const UnifiedIncidentStage = Schema.Literals([
  "diagnosing",
  "contained",
  "patching",
  "deploying",
  "converging",
  "verifying",
  "recovered",
]);
export type UnifiedIncidentStage = typeof UnifiedIncidentStage.Type;

export const UnifiedIncidentDetector = Schema.Struct({
  detector: Schema.String,
  region: Schema.optionalKey(Schema.String),
  status: Schema.String,
  alertCount: Schema.Int,
  firstSeenAt: Schema.String,
  lastSeenAt: Schema.String,
});
export type UnifiedIncidentDetector = typeof UnifiedIncidentDetector.Type;

export const UnifiedAffectedCustomer = Schema.Struct({
  customer: Schema.String,
  status: Schema.String,
  alertCount: Schema.Int,
  firstSeenAt: Schema.String,
  lastSeenAt: Schema.String,
  detectors: Schema.Array(UnifiedIncidentDetector),
});
export type UnifiedAffectedCustomer = typeof UnifiedAffectedCustomer.Type;

export const UnifiedIncidentModel = Schema.Struct({
  provider: Schema.String,
  model: Schema.String,
  serviceTier: Schema.optionalKey(Schema.String),
});
export type UnifiedIncidentModel = typeof UnifiedIncidentModel.Type;

export const UnifiedIncidentChat = Schema.Struct({
  taskId: Schema.String,
  title: Schema.String,
  state: FactoryTaskState,
  active: Schema.Boolean,
  role: Schema.optionalKey(FactoryTurnRole),
  turnId: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(ThreadId),
  environmentId: Schema.optionalKey(EnvironmentId),
  threadBookmarkMsgId: Schema.optionalKey(Schema.String),
  model: Schema.NullOr(UnifiedIncidentModel),
  startedAt: Schema.NullOr(Schema.String),
  endedAt: Schema.NullOr(Schema.String),
});
export type UnifiedIncidentChat = typeof UnifiedIncidentChat.Type;

export const UnifiedIncidentFixStage = Schema.Literals([
  "queued",
  "patching",
  "reviewing",
  "deploying",
  "converging",
  "live",
  "merged",
  "blocked",
  "closed",
]);
export type UnifiedIncidentFixStage = typeof UnifiedIncidentFixStage.Type;

export const UnifiedIncidentFixReview = Schema.Literals([
  "none",
  "blocking",
  "approved",
  "post_hoc",
]);
export type UnifiedIncidentFixReview = typeof UnifiedIncidentFixReview.Type;

export const UnifiedIncidentFix = Schema.Struct({
  ...UnifiedIncidentChat.fields,
  repo: Schema.optionalKey(Schema.String),
  stage: UnifiedIncidentFixStage,
  sev1FastPath: Schema.Boolean,
  review: UnifiedIncidentFixReview,
  delivery: Schema.NullOr(FactoryDeliveryProjection),
  audit: Schema.NullOr(UnifiedIncidentChat),
});
export type UnifiedIncidentFix = typeof UnifiedIncidentFix.Type;

export const UnifiedIncidentEdgeKind = Schema.Literals([
  "absorbed_into",
  "repaired_by",
  "audited_by",
]);
export type UnifiedIncidentEdgeKind = typeof UnifiedIncidentEdgeKind.Type;

export const UnifiedIncidentEdge = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  kind: UnifiedIncidentEdgeKind,
});
export type UnifiedIncidentEdge = typeof UnifiedIncidentEdge.Type;

export const UnifiedIncidentGraph = Schema.Struct({
  commander: UnifiedIncidentChat,
  supporting: Schema.Array(UnifiedIncidentChat),
  fixes: Schema.Array(UnifiedIncidentFix),
  activeFixTaskId: Schema.NullOr(Schema.String),
  edges: Schema.Array(UnifiedIncidentEdge),
});
export type UnifiedIncidentGraph = typeof UnifiedIncidentGraph.Type;

export const UnifiedIncident = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  incidentKey: Schema.String,
  generation: Schema.Int,
  platform: Schema.Boolean,
  status: UnifiedIncidentStatus,
  stage: UnifiedIncidentStage,
  openedAt: Schema.String,
  startedAt: Schema.String,
  containedAt: Schema.NullOr(Schema.String),
  recoveredAt: Schema.NullOr(Schema.String),
  downtimeSeconds: Schema.Number,
  alarmState: FactoryAlarmState,
  ringAt: Schema.NullOr(Schema.String),
  emergencyDismissedAt: Schema.NullOr(Schema.String),
  regions: Schema.Array(Schema.String),
  alertCount: Schema.Int,
  affectedCustomers: Schema.Array(UnifiedAffectedCustomer),
  coordination: UnifiedIncidentGraph,
});
export type UnifiedIncident = typeof UnifiedIncident.Type;

export const UnifiedIncidentFeed = Schema.Struct({
  environmentId: EnvironmentId,
  serverTime: Schema.String,
  production: ProductionHealthSnapshot,
  incidents: Schema.Array(UnifiedIncident),
});
export type UnifiedIncidentFeed = typeof UnifiedIncidentFeed.Type;
