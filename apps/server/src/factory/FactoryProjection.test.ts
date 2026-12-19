import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import type { API, FactoryClient } from "./FactoryClient.ts";
import * as FactoryProjection from "./FactoryProjection.ts";
import * as Sqlite from "../persistence/Sqlite.ts";

const time = "2026-01-01T00:00:00.000Z";

const task = (id: string, source_kind: string, origin: API["Origin"]): API["Task"] =>
  ({
    id,
    source_kind,
    source_key: id + "-source",
    title: id,
    created_by: "test",
    lane: "product",
    brief: "Verify the task",
    acceptance: "The task is projected",
    state: "ready",
    revision: 1,
    priority: "p2",
    autonomy: "human",
    human_approved_at: null,
    human_approved_by: null,
    priority_floor: "p3",
    gate: null,
    done: null,
    chain_depth: 0,
    blocked_by: [],
    created_at: time,
    updated_at: time,
    trashed_at: null,
    origin,
  }) as unknown as API["Task"];

const node = (task: API["Task"]): API["GraphNode"] =>
  ({
    id: task.id,
    title: task.title,
    task,
    display: {
      effectivePriority: task.priority,
      blocked: false,
      runnable: false,
      unlaunchable: false,
      escalated: false,
    },
    blockedBy: [],
    unlocksIds: [],
    parentId: null,
    threadId: null,
    environmentId: null,
    updatedAt: task.updated_at,
  }) as API["GraphNode"];

it.effect("restores origin chat links only for t3.thread tasks", () =>
  Effect.gen(function* () {
    const chatTask = task("chat-task", "t3.thread:origin-env", {
      kind: "chat",
      thread_id: "origin-thread",
      environment_id: "origin-env",
    });
    const ordinaryTask = task("ordinary-task", "t3", {
      kind: "chat",
      thread_id: "ordinary-origin-thread",
      environment_id: "ordinary-origin-env",
    });
    const personalTask = task("personal-task", "t3.personal", {
      kind: "chat",
      thread_id: "personal-origin-thread",
      environment_id: "personal-origin-env",
    });
    const client = {
      graph: () =>
        Effect.succeed({
          nodes: [node(chatTask), node(ordinaryTask), node(personalTask)],
          completedNodes: [],
          edges: [],
          nextCursor: null,
          updatedAt: time,
        }),
      board: () => Effect.succeed(null),
      health: () => Effect.succeed(null),
    } as unknown as FactoryClient;

    const snapshot = yield* FactoryProjection.read(client);
    expect(snapshot.nodes.get("chat-task")).toMatchObject({
      threadId: "origin-thread",
      environmentId: "origin-env",
    });
    expect(snapshot.nodes.get("ordinary-task")).toMatchObject({
      threadId: null,
      environmentId: null,
    });
    expect(snapshot.nodes.get("personal-task")).toMatchObject({
      threadId: null,
      environmentId: null,
    });

    const joined = FactoryProjection.join({ ok: true, nodes: [], edges: [] }, snapshot);
    expect(joined.nodes.find((todo) => todo.id === "chat-task")).toMatchObject({
      t3_thread_id: "origin-thread",
      t3_environment_id: "origin-env",
    });
    expect(joined.nodes.find((todo) => todo.id === "ordinary-task")).toMatchObject({
      t3_thread_id: null,
      t3_environment_id: null,
    });
    expect(joined.nodes.find((todo) => todo.id === "personal-task")).toMatchObject({
      t3_thread_id: null,
      t3_environment_id: null,
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps the legacy t3.thread source fallback for pre-origin tasks", () =>
  Effect.sync(() => {
    const legacyTask = task("legacy-task", "t3.thread:legacy-env", undefined as never);
    delete (legacyTask as { origin?: API["Origin"] }).origin;
    const projection = FactoryProjection.detail(legacyTask);
    expect(projection).toMatchObject({
      threadId: "legacy-task-source",
      environmentId: "legacy-env",
    });
  }),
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
          factoryRunning: [],
          autoQueued: 0,
          escalated: 0,
          unlaunchableCount: 0,
        } as unknown as API["Board"]),
      health: () => Effect.succeed(null),
    } as unknown as FactoryClient;
    const snapshot = yield* FactoryProjection.read(client);
    expect(snapshot.slots).toEqual({ used: 3, cap: 8 });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("projects lineup history with thread activity ordering", () =>
  Effect.gen(function* () {
    const oldTask = {
      ...task("old-task", "t3", { kind: "legacy" }),
      state: "done" as const,
      done: { outcome: "closed" as const },
    } as unknown as API["Task"];
    const newTask = task("new-task", "t3", { kind: "legacy" });
    const client = {
      graph: () =>
        Effect.succeed({
          nodes: [
            { ...node(oldTask), threadId: "history-thread", environmentId: "env" },
            node(newTask),
          ],
          completedNodes: [],
          edges: [],
          nextCursor: null,
          updatedAt: time,
        }),
      board: () =>
        Effect.succeed({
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
                last_added_at: "2026-01-01T11:00:00.000Z",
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
    const snapshot = yield* FactoryProjection.read(client);
    expect(snapshot.lineupHistory.map((entry) => entry.nodeId)).toEqual(["new-task", "old-task"]);
    expect(snapshot.lineupHistory[1]).toMatchObject({
      threadId: "history-thread",
      lastActivityAt: "2026-01-01T10:45:00.000Z",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
