import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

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
