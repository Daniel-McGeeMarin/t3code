import * as Schema from "effect/Schema";
import { EnvironmentId, ThreadId } from "./baseSchemas.ts";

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
const LineageNode = Schema.Struct({
  threadId: Schema.String,
  title: Schema.String,
  relationship: Schema.Literals(["root", "detour", "spinoff", "fork", "subagent"]),
  depth: Schema.Int,
  status: Schema.String,
  settled: Schema.Boolean,
  latestCharter: Schema.NullOr(Schema.String),
  activeArtifactCount: Schema.Int,
  openBlockers: Schema.Int,
  updatedAt: Schema.String,
});
export type LineageTreeNode = typeof LineageNode.Type & {
  readonly children: ReadonlyArray<LineageTreeNode>;
};
export const LineageTreeNode: Schema.Codec<LineageTreeNode> = Schema.Struct({
  ...LineageNode.fields,
  children: Schema.Array(Schema.suspend(() => LineageTreeNode)),
});
export const FactoryLineage = Schema.Struct({
  roots: Schema.Array(LineageTreeNode),
  totalThreads: Schema.Int,
});
export type FactoryLineage = typeof FactoryLineage.Type;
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
  relationship: LineageNode.fields.relationship,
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

export const FocusIncident = Schema.Struct({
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
export const FocusSlot = Schema.Struct({
  ...target,
  source: FocusSource,
  id: Schema.NonEmptyString,
  title: Schema.String,
  lane: Schema.Literals(["now", "waiting"]),
  deadlineAt: nullable,
});
export type FocusSlot = typeof FocusSlot.Type;
export const FactoryOpsStrip = Schema.Struct({
  environmentId: EnvironmentId,
  incidents: Schema.Array(FocusIncident),
  needsYou: Schema.Array(FocusItem),
  activeSlots: Schema.Struct({
    used: Schema.NullOr(Schema.Int),
    cap: Schema.NullOr(Schema.Int),
    items: Schema.Array(FocusSlot),
  }),
  sources: Schema.Record(FocusSource, sourceStatus),
  updatedAt: Schema.String,
});
export type FactoryOpsStrip = typeof FactoryOpsStrip.Type;

export const FactoryOpsAction = Schema.Struct({
  ...target,
  id: Schema.NonEmptyString,
  revision: Schema.NonEmptyString,
  optionId: Schema.NonEmptyString,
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
