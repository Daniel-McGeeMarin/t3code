import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { API, Task, FactoryClient } from "./FactoryClient.ts";
import * as FactoryProjection from "./FactoryProjection.ts";
import * as Sqlite from "../persistence/Sqlite.ts";

const time = "2026-01-01T00:00:00.000Z";

const task = (id: string, source_kind: string): Task => ({
  id,
  source_kind,
  created_by: "operator",
  source_key: id + "-source",
  title: id,
  lane: "product",
  state: "ready",
  revision: 1,
  priority: "p2",
  autonomy: "human",
  blocked_by: [],
  updated_at: time,
  auto_start: false,
  starter_turn: null,
  turns_total: 0,
  non_merge_streak: 0,
  is_emergency: false,
  alarm_state: "none",
});
const node = FactoryProjection.detail;
it("projects active agents and full turn details including the exact bookmark", () => {
  const value: Task = {
    ...task("a", "t3.thread:previous"),
    state: "running",
    active_agent: {
      turn_id: "one",
      thread_id: "new",
      thread_bookmark_msg_id: "active-bookmark",
      environment_id: "env",
      turn_seq: 1,
      role: "execute",
    },
    turns: [
      {
        id: "one",
        task_id: "a",
        role: "execute",
        turn_seq: 1,
        state: "active",
        reuse_thread: true,
        reuse_thread_role: "builder",
        thread_bookmark_msg_id: "here",
        started_at: time,
      },
    ],
    wait_for: {
      target: "dev_live",
      after_wait_items: ["verify"],
      after_wait_role: "rollout",
      deadline_hours: 4,
    },
  };
  const detail = node(value);
  expect(detail).toMatchObject({ threadId: "new", environmentId: "env" });
  expect(FactoryProjection.fields(detail, "ship")).toMatchObject({
    activeAgent: {
      threadId: "new",
      environmentId: "env",
      turnId: "one",
      threadBookmarkMsgId: "active-bookmark",
    },
    turns: [
      {
        threadBookmarkMsgId: "here",
        reuseThread: true,
        reuseThreadRole: "builder",
        startedAt: time,
      },
    ],
    waitFor: {
      target: "dev_live",
      afterWaitItems: ["verify"],
      afterWaitRole: "rollout",
      deadlineHours: 4,
    },
  });
  const waiting = node({
    ...value,
    state: "waiting_release",
    wait_for: { kind: "tasks", task_ids: ["first", "second"] },
  });
  expect(FactoryProjection.fields(waiting, "ship")).toMatchObject({
    waitOnTasks: ["first", "second"],
    waitFor: null,
  });
  expect(node(task("legacy", "t3.thread:env"))).toMatchObject({
    threadId: "legacy-source",
    environmentId: "env",
  });
});

it("projects structured delivery phases, pause reasons, and failed checks with null fallback", () => {
  const paused = node({
    ...task("ship", "manual"),
    state: "waiting_release",
    delivery_stage: "merged",
    wait_for: { target: "prod_live" },
    delivery: {
      phase: "release_paused",
      pr_number: 42,
      pr_url: "https://github.com/GraphideHQ/graphide-ci-base/pull/42",
      stage_entered_at: time,
      dev_live_at: "2026-01-01T00:05:00.000Z",
      release_pause_reason: "Canary rollback hold",
      failed_checks: [
        { name: "kvm-gate", conclusion: "failure", details_url: "https://example.com/check/1" },
      ],
    },
  });
  const projected = FactoryProjection.fields(paused, "ship");
  expect(projected.delivery).toEqual({
    phase: "release_paused",
    prNumber: 42,
    prUrl: "https://github.com/GraphideHQ/graphide-ci-base/pull/42",
    stageEnteredAt: time,
    devLiveAt: "2026-01-01T00:05:00.000Z",
    releasePauseReason: "Canary rollback hold",
    failedChecks: [
      { name: "kvm-gate", conclusion: "failure", detailsUrl: "https://example.com/check/1" },
    ],
  });
  expect(projected.factoryTask).toMatchObject({
    prNumber: 42,
    prUrl: "https://github.com/GraphideHQ/graphide-ci-base/pull/42",
    delivery: projected.delivery,
  });

  const legacy = FactoryProjection.fields(node(task("legacy-ship", "manual")), "ship");
  expect(legacy.delivery).toBeNull();
  expect(legacy.factoryTask?.delivery).toBeNull();
});

it.effect("joins sparse board gates with graph evidence and counts distinct open dependents", () =>
  Effect.gen(function* () {
    const gate = {
      ...task("gate", "manual"),
      state: "waiting_human" as const,
      pr_url: "https://example.com/pr/7",
      pr_number: 7,
      delivery_intent_id: "attempt",
      delivery_stage: "intent" as const,
      merged_sha: "abc",
      turns: [
        {
          id: "first",
          task_id: "gate",
          turn_seq: 1,
          role: "execute" as const,
          state: "ended" as const,
          reuse_thread: false,
        },
      ],
    };
    const client = {
      graph: () =>
        Effect.succeed({
          nodes: [
            { ...node(gate), unlocksIds: ["edge", "unlocks", "done", "trash", "missing"] },
            node(task("edge", "manual")),
            node(task("unlocks", "manual")),
            { ...node(task("node", "manual")), blockedBy: ["gate"] },
            node({ ...task("task", "manual"), blocked_by: ["gate"] }),
            node({ ...task("trash", "manual"), state: "trashed" }),
            node(task("quiet", "manual")),
          ],
          completedNodes: [node({ ...task("done", "manual"), state: "done" })],
          edges: ["gate", "quiet"].flatMap((from) =>
            (from === "gate" ? ["edge", "edge", "done", "trash"] : ["done", "trash"]).map((to) => ({
              from,
              to,
              kind: "blocks",
            })),
          ),
          nextCursor: null,
          updatedAt: time,
        }),
      board: () =>
        Effect.succeed({
          lineup: { task_ids: [] },
          lanes: [],
          needsYou: ["gate", "quiet"].map((id) => ({
            id,
            state: "waiting_human",
            title: "Board " + id,
          })),
        }),
      health: () => Effect.succeed(null),
    } as unknown as FactoryClient;
    const result = yield* FactoryProjection.read(client, EnvironmentId.make("env"));
    expect(result.view?.needsYou).toMatchObject([
      {
        title: "Board gate",
        autonomy: "human",
        blockingDownstreamCount: 4,
        prUrl: gate.pr_url,
        prNumber: 7,
        deliveryIntentId: "attempt",
        deliveryStage: "intent",
        mergedSha: "abc",
        turns: [{ role: "execute" }],
      },
      { title: "Board quiet", blockingDownstreamCount: 0 },
    ]);
    const joined = FactoryProjection.join({ ok: true, nodes: [], edges: [] }, result);
    expect(joined.nodes.find((t) => t.id === "gate")?.unlocks_count).toBe(4);
    expect(joined.nodes.find((t) => t.id === "quiet")?.unlocks_count).toBe(0);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("projects pool capacity ahead of the sum of lane capacities", () =>
  Effect.gen(function* () {
    const client = {
      graph: () =>
        Effect.succeed({
          nodes: [],
          completedNodes: [],
          edges: [],
          nextCursor: null,
          updatedAt: time,
        }),
      board: () =>
        Effect.succeed({
          lanes: [{ lane: "product", capacity: 1, occupied: 1, runnable: 0, revision: 1 }],
          pool: {
            global_capacity: 8,
            repair_reserve: 1,
            occupied: 3,
            repair_occupied: 0,
            available_for_repair: 1,
            available_for_any: 5,
            revision: 1,
          },
          lineup: { task_ids: [] },
          founder_overrides: [
            {
              id: "override",
              requested_by_task_id: "waiting",
              requested_by_thread_id: "requester",
              status: "pending",
              approved: false,
              actions: [{ action: "retry" }],
            },
          ],
          needsYou: [
            {
              ...task("waiting", "manual"),
              state: "waiting_human",
              human_question: "Continue?",
              human_options: ["Yes", "No"],
              human_recommended: "Yes",
            },
          ],
          factoryRunning: [],
          autoQueued: 0,
          escalated: 0,
          unlaunchableCount: 0,
        } as unknown as API["Board"]),
      health: () => Effect.succeed(null),
    } as unknown as FactoryClient;
    const snapshot = yield* FactoryProjection.read(client, EnvironmentId.make("env"));
    expect(snapshot.slots).toEqual({ used: 3, cap: 8 });
    expect(snapshot.view).toMatchObject({
      founderOverrides: [
        { id: "override", requestedByTaskId: "waiting", requestedByThreadId: "requester" },
      ],
      needsYou: [
        { humanQuestion: "Continue?", humanOptions: ["Yes", "No"], humanRecommended: "Yes" },
      ],
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("projects lineup history with thread activity ordering", () =>
  Effect.gen(function* () {
    const oldTask = {
      ...task("old-task", "t3"),
      state: "done" as const,
      done: { outcome: "closed" as const },
    } as unknown as Task;
    const newTask = task("new-task", "t3");
    const client = {
      graph: () =>
        Effect.succeed({
          nodes: [
            { ...node(oldTask), threadId: "history-thread", environmentId: "env" },
            { ...node(newTask), threadId: "history-thread", environmentId: "remote" },
          ],
          completedNodes: [],
          edges: [],
          nextCursor: null,
          updatedAt: time,
        }),
      board: () =>
        Effect.succeed({
          tasks: [{ ...oldTask, done: null, done_outcome: "no_change" }],
          lineup: {
            task_ids: [],
            history: [
              {
                task_id: "old-task",
                first_added_at: "2026-01-01T08:00:00.000Z",
                last_added_at: "2026-01-01T08:10:00.000Z",
                last_removed_at: "2026-01-01T09:00:00.000Z",
                last_reason: "done",
              },
              {
                task_id: "new-task",
                first_added_at: "2026-01-01T10:00:00.000Z",
                last_added_at: "2026-01-01T10:15:00.000Z",
                last_removed_at: null,
                last_reason: "removed",
              },
            ],
          },
          lanes: [],
          factoryRunning: [],
          autoQueued: 0,
          escalated: 0,
          unlaunchableCount: 0,
        } as unknown as API["Board"]),
      health: () => Effect.succeed(null),
    } as unknown as FactoryClient;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,is_factory,created_at,updated_at,payload_json)
      VALUES('history-thread','project','history-thread','codex','default','default',1,${time},'2026-01-01T10:30:00.000Z','{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json)
      VALUES('history-message','history-thread',NULL,'user',0,'2026-01-01T10:45:00.000Z','2026-01-01T10:45:00.000Z','{}')`;
    const snapshot = yield* FactoryProjection.read(client, EnvironmentId.make("env"));
    expect(snapshot.lineupHistory.map((entry) => entry.nodeId)).toEqual(["old-task", "new-task"]);
    expect(snapshot.lineupHistory[1]).toMatchObject({
      environmentId: "remote",
      lastActivityAt: "2026-01-01T10:15:00.000Z",
    });
    expect(snapshot.lineupHistory[0]).toMatchObject({
      threadId: "history-thread",
      doneOutcome: "no_change",
      lastActivityAt: "2026-01-01T10:45:00.000Z",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
