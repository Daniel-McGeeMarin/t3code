import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import {
  archiveStaleThreads,
  type FactoryProtection,
  selectStaleThreadsToArchive,
} from "./StaleThreadArchival.ts";
import { DEFAULT_STALE_THREAD_THRESHOLDS } from "./staleThreadArchivalSchema.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;
const daysAgo = (days: number) => DateTime.makeUnsafe(NOW_MS - days * DAY_MS);

type Shell = OrchestrationV2ThreadShell;

/** A settled thread idle for 30 days, which every default threshold would archive. */
const shell = (id: string, overrides: Partial<Shell> = {}): Shell => ({
  ...liveThreadShell(ThreadId.make(id), { activeRunId: null }),
  status: "completed",
  createdAt: daysAgo(40),
  updatedAt: daysAgo(30),
  settledOverride: "settled",
  settledAt: daysAgo(30),
  ...overrides,
});
const open = { settledOverride: null, settledAt: null } as const;
const childOf = (parent: string, relationshipToParent: "subagent" | "fork" = "subagent") => ({
  lineage: {
    rootThreadId: ThreadId.make(parent),
    parentThreadId: ThreadId.make(parent),
    relationshipToParent,
  },
});
const pullRequest = (
  state: "open" | "merged" | null,
): NonNullable<Shell["pullRequests"]>[number] => ({
  host: "example.test",
  repository: "owner/repository",
  number: 42,
  url: "https://example.test/owner/repository/pull/42",
  source: "manual",
  linkedAt: "2026-04-01T00:00:00.000Z",
  snapshot:
    state === null
      ? null
      : {
          state,
          title: "Pull request",
          headBranch: "feature",
          baseBranch: "main",
          isDraft: false,
          updatedAt: "2026-04-01T00:00:00.000Z",
          syncedAt: "2026-04-01T00:00:00.000Z",
        },
  stack: null,
});

const select = (
  threads: ReadonlyArray<Shell>,
  options: {
    readonly factory?: ReadonlyArray<string>;
    readonly factoryComplete?: boolean;
    readonly kept?: ReadonlyArray<string>;
    readonly thresholds?: Partial<typeof DEFAULT_STALE_THREAD_THRESHOLDS>;
  } = {},
) => {
  const ids = (values: ReadonlyArray<string> = []) =>
    new Set(values.map((id) => ThreadId.make(id)));
  const selection = selectStaleThreadsToArchive({
    threads,
    nowMs: NOW_MS,
    thresholds: { ...DEFAULT_STALE_THREAD_THRESHOLDS, ...options.thresholds },
    protection: {
      factoryThreadIds: ids(options.factory),
      factoryComplete: options.factoryComplete ?? true,
      keptThreadIds: ids(options.kept),
    },
  });
  return { ...selection, ids: selection.eligible.map(({ thread }) => thread.id as string) };
};

describe("selectStaleThreadsToArchive", () => {
  it("selects each category once it is past its own threshold", () => {
    const selection = select([
      shell("settled"),
      shell("settled-child", childOf("settled")),
      shell("factory-turn-1", open),
      shell("promoted", { ...open, isFactory: true }),
      shell("idle", open),
      shell("merged", { pullRequests: [pullRequest("merged")] }),
      shell("snooze-over", { snoozedUntil: daysAgo(20) }),
    ]);
    expect(selection.eligible).toHaveLength(7);
    expect(selection.breakdownByCategory).toEqual({
      settledNormal: 3,
      settledChild: 1,
      factoryTurn: 2,
      activeIdle: 1,
    });
    expect(selection.skippedProtectedCount).toBe(0);
  });

  it.each<[string, Partial<Shell>, string]>([
    ["a working run", { activityRunStatus: "waiting" }, "running"],
    ["a running status", { status: "running" }, "running"],
    ["a queued run", { status: "queued" }, "running"],
    ["an active run", { activeRunId: RunId.make("run") }, "running"],
    ["a queued run held behind a stopped one", { handoffBlocked: true }, "running"],
    ["a running subagent", { runningSubagentCount: 1 }, "running"],
    [
      "a pending approval",
      {
        pendingRuntimeRequest: {
          id: "request" as NonNullable<Shell["pendingRuntimeRequest"]>["id"],
          kind: "command",
          createdAt: daysAgo(30),
        },
      },
      "waiting",
    ],
    ["a guest message", { pendingGuestMessageCount: 1 }, "waiting"],
    [
      "a pull request watch",
      { pendingBackgroundTasks: [{ taskId: "pull-request-watch:x", kind: "monitor" }] },
      "waiting",
    ],
    [
      "a usage limit resume",
      {
        limitRecovery: {
          runId: RunId.make("run"),
          resetAt: "2026-07-01T00:00:00.000Z",
          autoResume: true,
        },
      },
      "waiting",
    ],
    ["a pin", { pinnedAt: daysAgo(30) }, "marked"],
    ["a ring", { ring: { triggeredAt: "2026-05-01T00:00:00.000Z", reason: null } }, "marked"],
    ["a future snooze", { snoozedUntil: daysAgo(-1) }, "marked"],
    ["auto-settle turned off", { autoSettleDisabledAt: daysAgo(30) }, "marked"],
    ["a tag", { tags: ["keep"] }, "marked"],
    ["an open pull request", { pullRequests: [pullRequest("open")] }, "openPullRequest"],
    ["a never-synced pull request", { pullRequests: [pullRequest(null)] }, "openPullRequest"],
  ])("keeps an old thread with %s", (_name, overrides, reason) => {
    for (const thread of [
      shell("thread", overrides),
      shell("thread", { ...open, ...overrides }),
      shell("factory-turn-1", { ...open, ...overrides }),
    ]) {
      const selection = select([thread]);
      expect(selection.ids).toEqual([]);
      expect(selection.preservedByReason).toMatchObject({ [reason]: 1 });
      expect(selection.skippedProtectedCount).toBe(1);
    }
  });

  it.each(["branchPullRequest", "linkedPullRequest"] as const)(
    "keeps a %s until a link to it is closed or merged",
    (field) => {
      const reference = {
        projectId: ProjectId.make("project"),
        repository: "Owner/Repository",
        number: 42,
        url: "https://example.test/owner/repository/pull/42",
      };
      const other = { ...pullRequest("merged"), number: 41, url: `${reference.url}1` };
      for (const pullRequests of [
        undefined,
        [],
        [other],
        [pullRequest(null)],
        [pullRequest("open")],
      ])
        expect(
          select([shell("thread", { [field]: reference, ...(pullRequests && { pullRequests }) })]),
        ).toMatchObject({ ids: [], preservedByReason: { openPullRequest: 1 } });
      expect(
        select([shell("thread", { [field]: reference, pullRequests: [pullRequest("merged")] })])
          .ids,
      ).toEqual(["thread"]);
    },
  );

  it("ignores threads already archived or deleted", () => {
    const selection = select([
      shell("archived", { archivedAt: daysAgo(20) }),
      shell("deleted", { deletedAt: daysAgo(20) }),
    ]);
    expect(selection).toMatchObject({ scannedCount: 0, ids: [] });
  });

  it("keeps protected threads, and every thread while Factory's answer is incomplete", () => {
    const threads = [
      shell("factory-turn-lineup", open),
      shell("factory-turn-done", open),
      shell("promoted", { ...open, isFactory: true }),
      shell("incident-chat"),
      shell("high-priority"),
      shell("plain"),
    ];
    const options = {
      factory: ["factory-turn-lineup", "incident-chat"],
      kept: ["high-priority"],
    };
    expect(select(threads, options).ids.toSorted()).toEqual([
      "factory-turn-done",
      "plain",
      "promoted",
    ]);
    expect(select(threads, { ...options, factoryComplete: false })).toMatchObject({
      ids: [],
      preservedByReason: { factory: 5, marked: 1 },
    });
  });

  it.each([
    "updatedAt",
    "latestUserMessageAt",
    "latestRunStartedAt",
    "latestRunCompletedAt",
  ] as const)("counts a recent %s as activity", (field) => {
    expect(
      select([
        shell("settled", { [field]: daysAgo(2.9) }),
        shell("factory-turn-1", { ...open, [field]: daysAgo(1.9) }),
        shell("idle", { ...open, [field]: daysAgo(13.9) }),
      ]),
    ).toMatchObject({ ids: [], skippedProtectedCount: 0, preservedByReason: { recent: 3 } });
  });

  it("leaves a category alone when its threshold is null", () => {
    const threads = [shell("settled"), shell("factory-turn-1", open), shell("idle", open)];
    expect(select(threads, { thresholds: { activeOlderThanDays: null } }).ids).toEqual([
      "settled",
      "factory-turn-1",
    ]);
    expect(
      select(threads, {
        thresholds: { settledOlderThanDays: null, factoryTurnOlderThanDays: null },
      }).ids,
    ).toEqual(["idle"]);
  });

  it("keeps every ancestor of a kept thread but not its finished siblings", () => {
    const selection = select([
      shell("root"),
      shell("middle", childOf("root")),
      shell("leaf", { ...childOf("middle"), status: "running" }),
      shell("sibling", childOf("root")),
    ]);
    expect(selection.ids).toEqual(["sibling"]);
    expect(selection.preservedByReason).toMatchObject({ running: 1, lineage: 2 });
  });

  it("keeps the root of a kept thread whose own parent is already archived", () => {
    const leaf = shell("leaf", { ...childOf("middle"), pinnedAt: daysAgo(30) });
    const lineage = { ...leaf.lineage, rootThreadId: ThreadId.make("root") };
    expect(
      select([
        shell("root"),
        shell("middle", { ...childOf("root"), archivedAt: daysAgo(20) }),
        { ...leaf, lineage },
      ]),
    ).toMatchObject({ ids: [], preservedByReason: { marked: 1, lineage: 1 } });
  });

  it("keeps the unsettled subagents of a kept open thread", () => {
    expect(
      select([
        shell("parent", { ...open, pinnedAt: daysAgo(30) }),
        shell("open-child", { ...open, ...childOf("parent") }),
        shell("settled-child", childOf("parent")),
        shell("open-fork", { ...open, ...childOf("parent", "fork") }),
      ]).ids.toSorted(),
    ).toEqual(["open-fork", "settled-child"]);
  });
});

const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
const everythingStale = {
  settledOlderThanDays: 1,
  factoryTurnOlderThanDays: 1,
  activeOlderThanDays: 1,
  dryRun: false,
};
const nothingProtected = { threadIds: new Set<ThreadId>(), complete: true };
const factoryWith = (
  read: FactoryProtection<Orchestrator.OrchestratorV2Error>["read"],
  leased: ReadonlySet<string> = new Set(),
): FactoryProtection<Orchestrator.OrchestratorV2Error> => ({
  read,
  hasLiveLease: (threadId) => Effect.sync(() => leased.has(threadId)),
});
/** Runs `change` between the scan's read of Factory and the refresh before the first batch. */
const afterScan = <E>(change: Effect.Effect<unknown, E>, next = nothingProtected) => {
  let reads = 0;
  return Effect.suspend(() => {
    reads += 1;
    if (reads === 1) return Effect.succeed(nothingProtected);
    return reads === 2 ? change.pipe(Effect.as(next)) : Effect.succeed(next);
  });
};
const createThread = Effect.fnUntraced(function* (id: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create:${id}`),
    threadId: ThreadId.make(id),
    projectId: ProjectId.make("project"),
    title: id,
    modelSelection,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
});
/** Gives a stored thread a parent, as a subagent launch would. */
const adopt = Effect.fnUntraced(function* (id: string, parent: string, root: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = json_set(payload_json,
    '$.lineage.parentThreadId', ${parent}, '$.lineage.rootThreadId', ${root},
    '$.lineage.relationshipToParent', 'subagent') WHERE thread_id = ${id}`;
});
const setArchived = Effect.fnUntraced(function* (id: string, archived: boolean) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  yield* orchestrator.dispatch({
    type: archived ? "thread.archive" : "thread.unarchive",
    commandId: CommandId.make(`${archived ? "archive" : "unarchive"}:${id}`),
    threadId: ThreadId.make(id),
  });
});
const openIds = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const { threads } = yield* projections.getShellSnapshot({ location: "active" });
  return threads.map(({ id }) => id as string).toSorted();
});
const testLayer = (
  settings?: NonNullable<Parameters<typeof makeMcpTestBaseLayer>[0]>["settings"],
) =>
  makeMcpTestBaseLayer({
    name: "stale-thread-archival",
    ...(settings === undefined ? {} : { settings }),
  });

it.effect("reports without writing, then archives all but what changed since the scan", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const schedules = yield* ScheduledTaskService.ScheduledTaskService;
    const ids = [
      "factory-turn-1",
      "idle",
      "manager",
      "priority",
      "raced",
      "raced-parent",
      "scheduled",
    ];
    yield* Effect.forEach(ids, (id) => createThread(id), { discard: true });
    yield* adopt("raced", "raced-parent", "raced-parent");
    yield* schedules.upsert({
      title: "Yearly check",
      prompt: "Check in.",
      enabled: true,
      schedule: { type: "interval", everyMs: 365 * DAY_MS },
      projectId: ProjectId.make("project"),
      threadId: ThreadId.make("scheduled"),
      workspaceStrategy: { type: "root" },
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    yield* TestClock.adjust("25 hours");

    const idleFactory = factoryWith(Effect.succeed(nothingProtected));
    const dryRun = yield* archiveStaleThreads({ ...everythingStale, dryRun: true }, idleFactory);
    expect(dryRun).toMatchObject({
      dryRun: true,
      scannedCount: 7,
      eligibleCount: 4,
      archivedCount: 0,
      breakdownByCategory: { factoryTurn: 1, activeIdle: 3 },
      preservedByReason: { marked: 3 },
    });
    expect(dryRun.sampleEligible).toHaveLength(4);
    expect(yield* openIds).toEqual(ids);

    const pin = orchestrator.dispatch({
      type: "thread.pin",
      commandId: CommandId.make("pin:raced"),
      threadId: ThreadId.make("raced"),
    });
    expect(
      yield* archiveStaleThreads({ ...everythingStale, limit: 1 }, factoryWith(afterScan(pin))),
    ).toMatchObject({ eligibleCount: 4, archivedCount: 1, failedCount: 1 });
    expect(yield* archiveStaleThreads(everythingStale, idleFactory)).toMatchObject({
      eligibleCount: 1,
      archivedCount: 1,
      failedCount: 0,
    });
    expect(yield* openIds).toEqual(["manager", "priority", "raced", "raced-parent", "scheduled"]);
  }).pipe(
    Effect.provide(
      testLayer({
        highPriorityThreads: { priority: true },
        factoryManagerThread: {
          environmentId: EnvironmentId.make("env-local"),
          threadId: ThreadId.make("manager"),
        },
      }),
    ),
  ),
);

it.effect("keeps a chat that joins Factory after the scan", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* Effect.forEach(["claimed", "leased", "promoted", "unrelated"], (id) => createThread(id));
    yield* TestClock.adjust("25 hours");
    // Promotion leaves the activity timestamps alone, so only the Factory flag tells.
    const promote = sql`UPDATE orchestration_v2_projection_threads
      SET is_factory = 1, payload_json = json_set(payload_json, '$.isFactory', json('true'))
      WHERE thread_id = 'promoted'`.pipe(Effect.orDie);
    const claimed = { threadIds: new Set([ThreadId.make("claimed")]), complete: true };
    expect(
      yield* archiveStaleThreads(
        everythingStale,
        factoryWith(afterScan(promote, claimed), new Set(["leased"])),
      ),
    ).toMatchObject({ eligibleCount: 4, archivedCount: 1, failedCount: 3 });
    expect(yield* openIds).toEqual(["claimed", "leased", "promoted"]);
  }).pipe(Effect.provide(testLayer())),
);

it.effect("stops when Factory can no longer answer in full", () =>
  Effect.gen(function* () {
    yield* Effect.forEach(["one", "two"], (id) => createThread(id));
    yield* TestClock.adjust("25 hours");
    const partial = { ...nothingProtected, complete: false };
    for (const read of [
      afterScan(Effect.void, partial),
      afterScan(
        Effect.fail(
          new Orchestrator.OrchestratorDomainEventStreamError({ cause: "Factory is down" }),
        ),
      ),
    ])
      expect(yield* archiveStaleThreads(everythingStale, factoryWith(read))).toMatchObject({
        eligibleCount: 2,
        archivedCount: 0,
        failedCount: 2,
        factoryProtectionComplete: false,
      });
    expect(yield* openIds).toEqual(["one", "two"]);
  }).pipe(Effect.provide(testLayer())),
);

it.effect("keeps a parent when any thread below it is restored after the scan", () =>
  Effect.gen(function* () {
    yield* Effect.forEach(["child", "grandchild", "parent"], (id) => createThread(id));
    yield* adopt("child", "parent", "parent");
    yield* adopt("grandchild", "child", "parent");
    yield* setArchived("grandchild", true);
    yield* setArchived("child", true);
    yield* TestClock.adjust("25 hours");
    for (const restored of ["child", "grandchild"]) {
      const services = yield* Effect.context<Orchestrator.OrchestratorV2>();
      const restore = setArchived(restored, false).pipe(Effect.provideContext(services));
      expect(
        yield* archiveStaleThreads(everythingStale, factoryWith(afterScan(restore))),
      ).toMatchObject({ eligibleCount: 1, archivedCount: 0, failedCount: 1 });
      expect(yield* openIds).toEqual([restored, "parent"]);
      yield* (yield* Orchestrator.OrchestratorV2).dispatch({
        type: "thread.archive",
        commandId: CommandId.make(`rearchive:${restored}`),
        threadId: ThreadId.make(restored),
      });
    }
    expect(
      yield* archiveStaleThreads(everythingStale, factoryWith(Effect.succeed(nothingProtected))),
    ).toMatchObject({ archivedCount: 1, failedCount: 0 });
    expect(yield* openIds).toEqual([]);
  }).pipe(Effect.provide(testLayer())),
);
