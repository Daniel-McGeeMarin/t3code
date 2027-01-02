import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  legacyThreadPullRequestKey,
  threadPullRequestKeysEqual,
  threadPullRequestsOf,
  visibleThreadPullRequests,
} from "../sourceControl/threadPullRequests.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type {
  ArchiveStaleThreadsInput,
  StaleThreadArchivalReport,
  StaleThreadCategory,
  StaleThreadPreservation,
  StaleThreadThresholds,
} from "./staleThreadArchivalSchema.ts";

const DAY_MS = 24 * 60 * 60 * 1_000;
const SAMPLE_SIZE = 20;
/** Each archive is a write transaction; a small batch keeps live commands from queueing behind many. */
const ARCHIVE_CONCURRENCY = 4;
const UNFINISHED_STATUSES: ReadonlySet<OrchestrationV2ThreadShell["status"]> = new Set([
  "queued",
  "preparing",
  "starting",
  "running",
  "waiting",
]);

export class StaleThreadArchivalError extends Schema.TaggedError<StaleThreadArchivalError>()(
  "StaleThreadArchivalError",
  {
    stage: Schema.Literals(["threads", "settings", "scheduledTasks", "factory"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Could not read ${this.stage === "scheduledTasks" ? "scheduled tasks" : this.stage}, so no thread was archived.`;
  }
}

/** What Factory says it still needs, read again while threads are being archived. */
export interface FactoryProtection<E> {
  /** `complete` is false when `threadIds` may miss some. */
  readonly read: Effect.Effect<
    { readonly threadIds: ReadonlySet<ThreadId>; readonly complete: boolean },
    E
  >;
  /** Whether the thread is working for Factory right now. Cheap enough to ask under its lock. */
  readonly hasLiveLease: (threadId: ThreadId) => Effect.Effect<boolean, E>;
}

/** What outside the thread list still needs a thread. */
interface StaleThreadProtection {
  /** Threads of open Factory tasks, decisions, reviews and incidents. */
  readonly factoryThreadIds: ReadonlySet<ThreadId>;
  /**
   * False when `factoryThreadIds` may miss some. That keeps every thread, since an ordinary chat
   * can belong to an incident that only Factory knows about.
   */
  readonly factoryComplete: boolean;
  /** High Priority threads, the Factory Manager chat, and threads a scheduled task posts to. */
  readonly keptThreadIds: ReadonlySet<ThreadId>;
}

interface SelectionContext {
  readonly nowMs: number;
  readonly thresholds: StaleThreadThresholds;
  readonly protection: StaleThreadProtection;
}

interface EligibleThread {
  readonly thread: OrchestrationV2ThreadShell;
  readonly category: StaleThreadCategory;
}

const isFactoryThread = (thread: OrchestrationV2ThreadShell) =>
  thread.isFactory === true ||
  thread.lineage.factoryEnrollmentMessageId !== undefined ||
  thread.id.startsWith("factory-turn-");

const isSettled = (thread: OrchestrationV2ThreadShell) =>
  thread.settledOverride === "settled" || thread.settledAt !== null;

function categoryOf(thread: OrchestrationV2ThreadShell): StaleThreadCategory {
  if (isFactoryThread(thread)) return "factoryTurn";
  if (!isSettled(thread)) return "activeIdle";
  return thread.lineage.relationshipToParent === "subagent" || thread.delegatedFrom !== undefined
    ? "settledChild"
    : "settledNormal";
}

function thresholdDays(category: StaleThreadCategory, thresholds: StaleThreadThresholds) {
  switch (category) {
    case "factoryTurn":
      return thresholds.factoryTurnOlderThanDays;
    case "activeIdle":
      return thresholds.activeOlderThanDays;
    case "settledNormal":
    case "settledChild":
      return thresholds.settledOlderThanDays;
  }
}

const latestActivityMs = (thread: OrchestrationV2ThreadShell) =>
  Math.max(
    ...[
      thread.createdAt,
      thread.updatedAt,
      thread.latestUserMessageAt,
      thread.latestRunStartedAt,
      thread.latestRunCompletedAt,
    ].map((at) => (at == null ? -Infinity : DateTime.toEpochMillis(at))),
  );

/**
 * The thread's own links carry a state, but its branch and legacy references do not. One of those
 * counts as finished only when a link to the same pull request says so.
 */
function mayHaveOpenPullRequest(thread: OrchestrationV2ThreadShell) {
  const links = threadPullRequestsOf(thread);
  const isFinished = ({ snapshot }: (typeof links)[number]) =>
    snapshot !== null && snapshot.state !== "open";
  if (!visibleThreadPullRequests(links).every(isFinished)) return true;
  return [thread.linkedPullRequest, thread.branchPullRequest].some((reference) => {
    if (reference == null) return false;
    const key = legacyThreadPullRequestKey(reference);
    return !links.some((link) => isFinished(link) && threadPullRequestKeysEqual(link, key));
  });
}

/**
 * The closest listed thread above this one. The family's root stands in for a parent that is
 * already archived, so an open thread under it still counts.
 */
function listedAncestorId(
  { id, lineage }: OrchestrationV2ThreadShell,
  listed: ReadonlyMap<ThreadId, unknown>,
) {
  const { parentThreadId, rootThreadId } = lineage;
  if (parentThreadId === null) return null;
  if (listed.has(parentThreadId)) return parentThreadId;
  return rootThreadId !== id && listed.has(rootThreadId) ? rootThreadId : null;
}

/** Why the thread stays, judged without its relatives; null when it may be archived. */
function preservationOf(
  thread: OrchestrationV2ThreadShell,
  category: StaleThreadCategory,
  { nowMs, thresholds, protection }: SelectionContext,
): StaleThreadPreservation | null {
  const days = thresholdDays(category, thresholds);
  if (days === null) return "categoryOff";
  if (latestActivityMs(thread) > nowMs - days * DAY_MS) return "recent";
  if (
    thread.activityRunStatus != null ||
    thread.activeRunId !== null ||
    UNFINISHED_STATUSES.has(thread.status) ||
    (thread.runningSubagentCount ?? 0) > 0 ||
    // The only trace a shell keeps of a queued run held behind a stopped or failed one.
    thread.handoffBlocked === true
  )
    return "running";
  if (
    thread.pendingRuntimeRequest !== null ||
    (thread.pendingGuestMessageCount ?? 0) > 0 ||
    (thread.pendingBackgroundTasks ?? []).length > 0 ||
    thread.limitRecovery?.autoResume === true ||
    thread.handoff?.state === "pending" ||
    thread.handoff?.state === "departing"
  )
    return "waiting";
  if (
    thread.pinnedAt != null ||
    thread.ring != null ||
    thread.autoSettleDisabledAt != null ||
    (thread.tags ?? []).length > 0 ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs) ||
    protection.keptThreadIds.has(thread.id)
  )
    return "marked";
  if (protection.factoryThreadIds.has(thread.id) || !protection.factoryComplete) return "factory";
  if (mayHaveOpenPullRequest(thread)) return "openPullRequest";
  return null;
}

/**
 * Splits threads into those safe to archive and those to keep. A kept thread keeps its ancestors,
 * and a kept open chat keeps its unsettled subagents, so no family is cut in half.
 */
export function selectStaleThreadsToArchive(
  input: SelectionContext & { readonly threads: ReadonlyArray<OrchestrationV2ThreadShell> },
) {
  const threads = new Map(
    input.threads
      .filter((thread) => thread.archivedAt === null && thread.deletedAt === null)
      .map((thread) => [thread.id, { thread, category: categoryOf(thread) }]),
  );
  const subagents = Map.groupBy(
    [...threads.values()].filter(
      ({ thread }) => thread.lineage.relationshipToParent === "subagent",
    ),
    ({ thread }) => thread.lineage.parentThreadId,
  );
  const preserved = new Map<ThreadId, StaleThreadPreservation>();
  for (const { thread, category } of threads.values()) {
    const reason = preservationOf(thread, category, input);
    if (reason !== null) preserved.set(thread.id, reason);
  }
  // Map iteration also visits the entries added here, so each keep reaches the whole family.
  for (const id of preserved.keys()) {
    const { thread, category } = threads.get(id)!;
    const ancestorId = listedAncestorId(thread, threads);
    if (ancestorId !== null && !preserved.has(ancestorId)) preserved.set(ancestorId, "lineage");
    if (category !== "activeIdle") continue;
    for (const child of subagents.get(id) ?? [])
      if (child.category === "activeIdle" && !preserved.has(child.thread.id))
        preserved.set(child.thread.id, "lineage");
  }

  const eligible = [...threads.values()]
    .filter(({ thread }) => !preserved.has(thread.id))
    .toSorted((a, b) => latestActivityMs(a.thread) - latestActivityMs(b.thread));
  const breakdownByCategory: Record<StaleThreadCategory, number> = {
    settledNormal: 0,
    settledChild: 0,
    factoryTurn: 0,
    activeIdle: 0,
  };
  for (const { category } of eligible) breakdownByCategory[category] += 1;
  const preservedByReason: Record<StaleThreadPreservation, number> = {
    recent: 0,
    categoryOff: 0,
    running: 0,
    waiting: 0,
    marked: 0,
    factory: 0,
    openPullRequest: 0,
    lineage: 0,
  };
  for (const reason of preserved.values()) preservedByReason[reason] += 1;
  return {
    scannedCount: threads.size,
    eligible,
    breakdownByCategory,
    preservedByReason,
    skippedProtectedCount:
      preserved.size - preservedByReason.recent - preservedByReason.categoryOff,
  };
}

/** Eligible threads grouped so that every descendant comes in an earlier group than its parent. */
function childrenFirst(
  eligible: ReadonlyArray<EligibleThread>,
): ReadonlyArray<ReadonlyArray<EligibleThread>> {
  const byId = new Map(eligible.map((entry) => [entry.thread.id, entry.thread]));
  const depthOf = (thread: OrchestrationV2ThreadShell) => {
    const seen = new Set([thread.id]);
    let ancestorId = listedAncestorId(thread, byId);
    while (ancestorId !== null && !seen.has(ancestorId)) {
      seen.add(ancestorId);
      ancestorId = listedAncestorId(byId.get(ancestorId)!, byId);
    }
    return seen.size;
  };
  return [...Map.groupBy(eligible, ({ thread }) => depthOf(thread))]
    .toSorted(([a], [b]) => b - a)
    .map(([, group]) => group);
}

/**
 * Archives threads nobody is using, or reports which ones it would. Every archive is the same
 * reversible `thread.archive` command the app sends, rechecked under the thread's lock.
 */
export const archiveStaleThreads = Effect.fn("StaleThreadArchival.archiveStaleThreads")(function* <
  E,
>(input: ArchiveStaleThreadsInput, factory: FactoryProtection<E>) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const scheduledTasks = yield* ScheduledTaskService.ScheduledTaskService;
  const random = yield* SecureRandom.SecureRandom;

  const readContext = Effect.gen(function* () {
    const [{ threadIds, complete }, settings, schedules] = yield* Effect.all(
      [
        factory.read.pipe(
          Effect.mapError((cause) => new StaleThreadArchivalError({ stage: "factory", cause })),
        ),
        settingsService.getSettings.pipe(
          Effect.mapError((cause) => new StaleThreadArchivalError({ stage: "settings", cause })),
        ),
        scheduledTasks
          .list()
          .pipe(
            Effect.mapError(
              (cause) => new StaleThreadArchivalError({ stage: "scheduledTasks", cause }),
            ),
          ),
      ],
      { concurrency: 3 },
    );
    const manager = settings.factoryManagerThread;
    return {
      nowMs: yield* Clock.currentTimeMillis,
      thresholds: input,
      protection: {
        factoryThreadIds: threadIds,
        factoryComplete: complete,
        keptThreadIds: new Set([
          ...Object.entries(settings.highPriorityThreads).flatMap(([id, high]) =>
            high ? [ThreadId.make(id)] : [],
          ),
          // Thread ids are unique across environments, so another one's manager matches nothing.
          ...(manager === null ? [] : [manager.threadId]),
          ...schedules.tasks.flatMap((task) =>
            task.enabled && task.threadId !== null ? [task.threadId] : [],
          ),
        ]),
      },
    } satisfies SelectionContext;
  });

  const snapshot = yield* projections
    .getShellSnapshot({ location: "active" })
    .pipe(Effect.mapError((cause) => new StaleThreadArchivalError({ stage: "threads", cause })));
  let context: SelectionContext = yield* readContext;
  const selection = selectStaleThreadsToArchive({ ...context, threads: snapshot.threads });

  let archivedCount = 0;
  let failedCount = 0;
  if (!input.dryRun) {
    const listed = new Map(snapshot.threads.map((thread) => [thread.id, thread]));
    const held = new Set<ThreadId>();
    const keepWithAncestors = (thread: OrchestrationV2ThreadShell) => {
      let id: ThreadId | null = thread.id;
      while (id !== null && !held.has(id)) {
        held.add(id);
        id = listedAncestorId(listed.get(id)!, listed);
      }
    };
    const archive = Effect.fnUntraced(function* ({ thread: { id }, category }: EligibleThread) {
      if (held.has(id)) return false;
      const outcome = yield* orchestrator.archiveThreadIf({
        commandId: CommandId.make(`stale-thread-archive:${yield* random.uuidV4()}`),
        threadId: id,
        canArchive: (thread) =>
          // Joining Factory or unsettling changes the category without counting as activity.
          categoryOf(thread) !== category || preservationOf(thread, category, context) !== null
            ? Effect.succeed(false)
            : factory.hasLiveLease(id).pipe(
                Effect.map((leased) => !leased),
                Effect.catch((cause) =>
                  Effect.logWarning("Could not check a stale thread's Factory lease", {
                    threadId: id,
                    cause,
                  }).pipe(Effect.as(false)),
                ),
              ),
      });
      return outcome === "archived";
    });
    let remaining = input.limit ?? Infinity;
    for (const group of childrenFirst(selection.eligible)) {
      for (let start = 0; start < group.length && remaining > 0;) {
        const previous: SelectionContext = context;
        context = yield* readContext.pipe(
          Effect.catch((error) =>
            Effect.logWarning("Stopped archiving stale threads", { error }).pipe(
              Effect.as({
                ...previous,
                protection: { ...previous.protection, factoryComplete: false },
              }),
            ),
          ),
        );
        // Without a full answer nothing more can be archived, so stop asking.
        if (!context.protection.factoryComplete) {
          remaining = 0;
          failedCount = selection.eligible.length - archivedCount;
          break;
        }
        const batch = group.slice(start, start + Math.min(ARCHIVE_CONCURRENCY, remaining));
        start += batch.length;
        const archivedBefore = archivedCount;
        yield* Effect.forEach(
          batch,
          (entry) =>
            archive(entry).pipe(
              Effect.catch((cause) =>
                Effect.logWarning("Could not archive a stale thread", {
                  threadId: entry.thread.id,
                  cause,
                }).pipe(Effect.as(false)),
              ),
              Effect.map((archived) => {
                if (archived) archivedCount += 1;
                else {
                  failedCount += 1;
                  keepWithAncestors(entry.thread);
                }
              }),
            ),
          { concurrency: ARCHIVE_CONCURRENCY, discard: true },
        );
        remaining -= archivedCount - archivedBefore;
        yield* Effect.yieldNow;
      }
    }
    yield* Effect.logInfo("Archived stale threads", {
      archivedCount,
      failedCount,
      eligibleCount: selection.eligible.length,
    });
  }

  return {
    dryRun: input.dryRun,
    scannedCount: selection.scannedCount,
    eligibleCount: selection.eligible.length,
    archivedCount,
    failedCount,
    skippedProtectedCount: selection.skippedProtectedCount,
    breakdownByCategory: selection.breakdownByCategory,
    preservedByReason: selection.preservedByReason,
    factoryProtectionComplete: context.protection.factoryComplete,
    sampleEligible: selection.eligible.slice(0, SAMPLE_SIZE).map(({ thread, category }) => ({
      threadId: thread.id,
      title: thread.title,
      category,
      updatedAt: DateTime.formatIso(thread.updatedAt),
    })),
  } satisfies StaleThreadArchivalReport;
});
