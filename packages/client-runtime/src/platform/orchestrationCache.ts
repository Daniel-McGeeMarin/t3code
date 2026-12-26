import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OrchestrationV2ShellSnapshotJson,
  OrchestrationV2ThreadDetailSnapshot,
  OrchestrationV2ThreadProjectionJson,
} from "@t3tools/contracts/orchestrationV2";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// 3 can hold rows whose thread `group` an older decoder dropped; replay never resends it.
export const ORCHESTRATION_CACHE_SCHEMA_VERSION = 4 as const;
// Older caches may contain human turns that bypassed server history budgets.
// 7 can hold deferred-turn folds, which a client that reads only 5 would open as work-only folds.
export const ORCHESTRATION_THREAD_CACHE_SCHEMA_VERSION = 7 as const;

/**
 * The server snapshot the cached rows descend from. Written only for rows that have one, so a
 * cache from before it existed decodes and never resumes.
 */
export const ThreadCacheOrigin = Schema.Struct({
  serverVersion: Schema.String,
  databaseMigration: Schema.NullOr(Schema.Int),
  databaseForkMigration: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  /** Epoch milliseconds of that snapshot; replay does not renew it. */
  snapshotAt: Schema.Number,
});
export type ThreadCacheOrigin = typeof ThreadCacheOrigin.Type;

export const ShellCacheOrigin = Schema.Struct({
  ...ThreadCacheOrigin.fields,
  omitIdleSubagents: Schema.Boolean,
  omitOlderSettled: Schema.Boolean,
});
export type ShellCacheOrigin = typeof ShellCacheOrigin.Type;

type CacheIdentity = Omit<ThreadCacheOrigin, "snapshotAt">;

export function cacheIdentity(
  environment: Pick<ExecutionEnvironmentDescriptor, keyof CacheIdentity>,
) {
  return {
    serverVersion: environment.serverVersion,
    databaseMigration: environment.databaseMigration ?? null,
    databaseForkMigration: environment.databaseForkMigration ?? null,
  };
}

export function sameCacheIdentity(left: CacheIdentity, right: CacheIdentity): boolean {
  return (
    left.serverVersion === right.serverVersion &&
    left.databaseMigration === right.databaseMigration &&
    (left.databaseForkMigration ?? null) === (right.databaseForkMigration ?? null)
  );
}

// Replay cannot refresh projections rebuilt without events.
const CACHE_RESUME_MAX_AGE_MILLIS = 12 * 60 * 60 * 1000;

export function isRecentSnapshot(origin: ThreadCacheOrigin, now: number): boolean {
  const age = now - origin.snapshotAt;
  return age >= 0 && age < CACHE_RESUME_MAX_AGE_MILLIS;
}

export const StoredOrchestrationShellSnapshot = Schema.Struct({
  schemaVersion: Schema.Literal(ORCHESTRATION_CACHE_SCHEMA_VERSION),
  environmentId: EnvironmentId,
  snapshot: OrchestrationV2ShellSnapshotJson,
  origin: Schema.optionalKey(ShellCacheOrigin),
});

export const StoredOrchestrationThreadSnapshot = Schema.Struct({
  // 5 predates deferred-turn folds, so it still reads.
  schemaVersion: Schema.Literals([5, ORCHESTRATION_THREAD_CACHE_SCHEMA_VERSION]),
  environmentId: EnvironmentId,
  threadId: ThreadId,
  origin: Schema.optionalKey(ThreadCacheOrigin),
  snapshot: OrchestrationV2ThreadDetailSnapshot.mapFields((fields) => ({
    ...fields,
    projection: OrchestrationV2ThreadProjectionJson,
  })),
});

export function decodeOrDiscardOrchestrationCache<A, E, R, E2, R2>(
  decode: Effect.Effect<Option.Option<A>, E, R>,
  discard: Effect.Effect<void, E2, R2>,
) {
  return decode.pipe(Effect.catch(() => discard.pipe(Effect.as(Option.none<A>()))));
}
