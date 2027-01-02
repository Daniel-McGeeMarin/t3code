import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";

// The CLI decodes these without loading the orchestrator, so they stay out of StaleThreadArchival.ts.

export const ARCHIVE_STALE_THREADS_PATH = "/api/maintenance/archive-stale-threads";

/** One request archives at most this many, so it answers before HTTP clients give up waiting. */
export const STALE_ARCHIVE_REQUEST_LIMIT = 500;

/** Whole days without activity; `null` leaves the category alone. */
const OlderThanDays = Schema.NullOr(
  Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3650 })),
);

export const StaleThreadThresholds = Schema.Struct({
  settledOlderThanDays: OlderThanDays,
  factoryTurnOlderThanDays: OlderThanDays,
  activeOlderThanDays: OlderThanDays,
});
export type StaleThreadThresholds = typeof StaleThreadThresholds.Type;

export const DEFAULT_STALE_THREAD_THRESHOLDS: StaleThreadThresholds = {
  settledOlderThanDays: 3,
  factoryTurnOlderThanDays: 2,
  activeOlderThanDays: 14,
};

export const ArchiveStaleThreadsInput = Schema.Struct({
  ...StaleThreadThresholds.fields,
  /** Required, so no caller archives by leaving it out. */
  dryRun: Schema.Boolean,
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: STALE_ARCHIVE_REQUEST_LIMIT })),
  ),
});
export type ArchiveStaleThreadsInput = typeof ArchiveStaleThreadsInput.Type;

export const StaleThreadCategory = Schema.Literals([
  "settledNormal",
  "settledChild",
  "factoryTurn",
  "activeIdle",
]);
export type StaleThreadCategory = typeof StaleThreadCategory.Type;

const PRESERVATION_REASONS = [
  "recent",
  "categoryOff",
  "running",
  "waiting",
  "marked",
  "factory",
  "openPullRequest",
  "lineage",
] as const;
export type StaleThreadPreservation = (typeof PRESERVATION_REASONS)[number];

const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const StaleThreadArchivalReport = Schema.Struct({
  dryRun: Schema.Boolean,
  scannedCount: Count,
  eligibleCount: Count,
  archivedCount: Count,
  /** Eligible threads left alone because they changed, or a thread under them did. */
  failedCount: Count,
  /** Old enough to archive, but kept by something other than age. */
  skippedProtectedCount: Count,
  breakdownByCategory: Schema.Record(StaleThreadCategory, Count),
  preservedByReason: Schema.Record(Schema.Literals(PRESERVATION_REASONS), Count),
  /** False when Factory did not answer in full, which keeps every thread. */
  factoryProtectionComplete: Schema.Boolean,
  sampleEligible: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      title: Schema.String,
      category: StaleThreadCategory,
      updatedAt: Schema.String,
    }),
  ),
});
export type StaleThreadArchivalReport = typeof StaleThreadArchivalReport.Type;
