import * as Schema from "effect/Schema";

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
const nullable = Schema.NullOr(Schema.String);
const needsYou = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["decision", "review_budget"]),
  title: Schema.String,
  recommendation: Schema.String,
  consequenceOfDelay: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      recommended: Schema.Boolean,
      requireReason: Schema.optionalKey(Schema.Boolean),
    }),
  ),
  evidence: Schema.Array(
    Schema.Struct({ label: Schema.String, url: nullable, threadId: nullable }),
  ),
  threadId: nullable,
  deadlineAt: nullable,
});
export const FactoryOpsStrip = Schema.Struct({
  incidents: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      whatBroke: Schema.String,
      status: Schema.Literals(["uncontained", "contained", "resolved"]),
      startedAt: Schema.String,
      wave1Summary: nullable,
      wave2ThreadId: nullable,
    }),
  ),
  mitigationLedger: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      incidentId: nullable,
      summary: Schema.String,
      status: Schema.Literals(["active", "reverted", "expired", "superseded"]),
      appliedAt: Schema.String,
      expiresAt: nullable,
      revertible: Schema.Boolean,
      wave2ThreadId: nullable,
    }),
  ),
  handoffs: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      direction: Schema.Literals(["from_ben", "waiting_on_ben"]),
      status: Schema.Literals(["open", "acked", "delegated", "done"]),
      deadlineAt: nullable,
      unblocks: Schema.Int,
      threadId: nullable,
    }),
  ),
  vipSignons: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      customer: Schema.String,
      stage: Schema.String,
      detail: nullable,
      needsAttention: Schema.Boolean,
      at: Schema.String,
    }),
  ),
  customerHealth: Schema.Struct({
    alerts: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        customer: Schema.String,
        summary: Schema.String,
        severity: Schema.Literals(["warning", "critical"]),
        at: Schema.String,
      }),
    ),
    healthyCustomers: Schema.Int,
    totalCustomers: Schema.Int,
    dailySpendUsd: Schema.NullOr(Schema.Number),
    dailySpendBudgetUsd: Schema.NullOr(Schema.Number),
  }),
  needsYou: Schema.Array(needsYou),
  activeSlots: Schema.Struct({
    used: Schema.Int,
    cap: Schema.Int,
    incidentUsed: Schema.Int,
    incidentCap: Schema.Int,
    incidentBorrowed: Schema.Int,
    incidentOverflow: Schema.Int,
    items: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        threadId: nullable,
        title: Schema.String,
        lane: Schema.Literals(["now", "waiting", "next"]),
        isIncident: Schema.Boolean,
        owner: nullable,
        deadlineAt: nullable,
        unblocks: Schema.Int,
      }),
    ),
  }),
  degradedSources: Schema.Array(Schema.String),
  updatedAt: Schema.String,
});
export type FactoryOpsStrip = typeof FactoryOpsStrip.Type;
const choice = Schema.Struct({ id: Schema.String, optionId: Schema.String });
export const FactoryOpsAction = Schema.Union([
  Schema.Struct({
    action: Schema.Literal("ledger_revert"),
    payload: Schema.Struct({ ledgerId: Schema.String }),
  }),
  Schema.Struct({
    action: Schema.Literal("open_wave2_neon_thread"),
    payload: Schema.Struct({ incidentId: nullable, ledgerId: nullable }),
  }),
  Schema.Struct({
    action: Schema.Literals(["handoff_ack", "handoff_delegate"]),
    payload: Schema.Struct({ handoffId: Schema.String }),
  }),
  Schema.Struct({
    action: Schema.Literal("review_budget_decide"),
    payload: choice,
  }),
  Schema.Struct({
    action: Schema.Literal("workflow_answer"),
    payload: Schema.Struct({ ...choice.fields, reason: Schema.optionalKey(Schema.String) }),
  }),
]);
export type FactoryOpsAction = typeof FactoryOpsAction.Type;
export const FactoryOpsActionResult = Schema.Struct({ threadId: nullable });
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
