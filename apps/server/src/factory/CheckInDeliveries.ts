import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { byThread, primaryTaskThread, taskLinks, threadLandmark } from "./GraphSource.ts";
import { digest } from "./BoardProjection.ts";
import { decode, type SourceIO } from "./SourceIO.ts";
import { decodeFields, invalid } from "./ThreadLedger.ts";
import * as ThreadStages from "./ThreadStages.ts";

const receipt = decode(
  "Check-In",
  Schema.Struct({
    ok: Schema.Literal(true),
    todo: Schema.Struct({
      id: Schema.NonEmptyString,
      owner: Schema.String,
      source_key: Schema.optional(Schema.NullOr(Schema.String)),
      status: Schema.String,
    }),
  }),
);

export interface Wait {
  consumer: string;
  producer: string;
  name: string;
  deadline: string;
  predicate: string;
  ref: string | null;
  artifact_id: string | null;
  todo_id: string | null;
  source_key: string | null;
  breached_at: string | null;
}

export const make = Effect.fn("CheckInDeliveries.make")(function* (
  environmentId: EnvironmentId,
  io: SourceIO,
) {
  const sql = yield* SqlClient.SqlClient;
  const stages = yield* ThreadStages.make;
  // Commit the identity before crossing the network. A lost reply replays the same
  // Check-In insertion, even if the artifact arrives in the intervening restart.
  const create = Effect.fn("CheckInDeliveries.create")(function* (
    thread: string,
    key: string,
    body: object,
  ) {
    const primaryOwner = yield* io.primaryOwner;
    const { todo } = yield* io
      .createTodo({
        ...body,
        owner: primaryOwner,
        prep_mode: "none",
        sync_handoff: false,
        t3_thread_id: thread,
        t3_environment_id: environmentId,
        source_key: key,
      })
      .pipe(Effect.flatMap(receipt));
    if (todo.source_key !== key || todo.owner !== primaryOwner)
      return yield* invalid("Check-In receipt identity mismatch.");
    return todo.id;
  });
  const enroll = Effect.fn("CheckInDeliveries.enroll")(function* (
    threadId: string,
    title: string,
    description: string,
    kind: "task" | "errand",
    landmark?: string,
    threadTitle = title,
  ) {
    const key = "t3-thread:" + threadId;
    // The graph only includes recent completions. Older links still own their threads.
    const { todos } = yield* byThread(io, threadId, environmentId, key);
    const prior = todos.find((t) => t.source_key === key);
    if (todos.some((t) => t !== prior && taskLinks(t).some((link) => link.thread_id === threadId)))
      return;
    if (
      prior &&
      (prior.t3_thread_id !== threadId ||
        prior.t3_threads?.some((link) => link.thread_id === threadId && link.role === "primary"))
    )
      return;
    const id =
      prior?.id ??
      (yield* create(threadId, key, {
        title,
        ...(landmark ? { landmark } : {}),
        description,
        triage_state: "intake",
        t3_status: "ready",
        domain: "factory",
        kind,
        priority: "p2",
        mode: "probe",
      }));
    // Creation stores the legacy link. Only the thread endpoint persists its role.
    yield* io
      .todo("POST", "/" + encodeURIComponent(id) + "/threads", {
        thread_id: threadId,
        thread_title: threadTitle.slice(0, 300),
        environment_id: environmentId,
        role: "primary",
        status: "ready",
      })
      .pipe(Effect.flatMap(receipt));
    yield* sql`UPDATE orchestration_v2_projection_threads SET is_factory=1 WHERE thread_id=${threadId} AND deleted_at IS NULL`;
    const [threadRow] = yield* sql<{
      interaction_mode: string;
      is_factory: number;
    }>`SELECT interaction_mode, is_factory FROM orchestration_v2_projection_threads WHERE thread_id=${threadId}`;
    if (threadRow?.is_factory) {
      yield* stages.initialize(
        ThreadId.make(threadId),
        kind === "errand" || threadRow.interaction_mode !== "plan" ? "working" : "plan",
      );
    }
  });
  const syncNames = Effect.fn("CheckInDeliveries.syncNames")(function* () {
    const rows = yield* sql<{
      thread_id: string;
      title: string;
    }>`SELECT thread_id,title FROM factory_pending_renames`;
    if (!rows.length) return;
    const owner = yield* io.primaryOwner;
    yield* Effect.forEach(
      rows,
      ({ thread_id: id, title }) =>
        Effect.gen(function* () {
          const [thread] = yield* sql<{
            title: string;
          }>`SELECT title FROM orchestration_v2_projection_threads
        WHERE thread_id=${id} AND deleted_at IS NULL`;
          if (thread) {
            if (thread.title !== title) return;
            const { todos } = yield* byThread(io, id, environmentId);
            const landmark = threadLandmark(title);
            const thread_title = title.slice(0, 300);
            for (const t of todos) {
              if (
                t.owner !== owner ||
                t.status === "done" ||
                primaryTaskThread(t, environmentId) !== id
              )
                continue;
              if (typeof t.revision !== "number") return yield* invalid("Missing task revision.");
              if (
                (!landmark || landmark === t.landmark) &&
                thread_title === (t.thread_title ?? t.t3_thread_title)
              )
                continue;
              const { todo } = yield* io
                .todo("PATCH", "/" + encodeURIComponent(t.id), {
                  expected_revision: t.revision,
                  landmark,
                  thread_title,
                })
                .pipe(Effect.flatMap(receipt));
              if (todo.id !== t.id || todo.owner !== owner)
                return yield* invalid("Unexpected rename receipt.");
            }
          }
          yield* sql`DELETE FROM factory_pending_renames WHERE thread_id=${id} AND title=${title}`;
        }).pipe(Effect.catch(() => Effect.logDebug("Task title sync pending"))),
      { concurrency: 4, discard: true },
    );
  });
  const register = Effect.fn("CheckInDeliveries.register")(function* (w: Wait) {
    const key = "t3:await:" + digest(environmentId, w.consumer, w.producer, w.name);
    const condition = sql`consumer=${w.consumer} AND producer=${w.producer} AND name=${w.name}
      AND todo_id IS NULL AND done_at IS NULL`;
    const [pending] = yield* sql<{
      source_key: string;
    }>`UPDATE factory_awaits SET source_key=coalesce(source_key,${key})
      WHERE ${condition} AND (artifact_id IS NULL OR source_key IS NOT NULL) RETURNING source_key`;
    if (!pending) return;
    const id = yield* create(w.consumer, pending.source_key, {
      task: "Await " + w.name,
      status: "blocked",
      deadline: w.deadline,
      blocking_contract: {
        owner: "thread:" + w.producer,
        unblock_condition: {
          kind: "artifact_predicate",
          ref: w.name,
          predicate: decodeFields(w.predicate),
        },
        deadline: w.deadline,
        ping_policy: { every_hours: 1, max_pings: 0, channel: "none" },
        continuation_ref: { t3_thread_id: w.consumer },
      },
    });
    yield* sql`UPDATE factory_awaits SET todo_id=${id} WHERE ${condition} AND source_key=${pending.source_key}`;
    return id;
  });
  const finish = Effect.fn("CheckInDeliveries.finish")(function* (id: string, text: string) {
    const primaryOwner = yield* io.primaryOwner;
    const { todo } = yield* io
      .hub("todos", "done", id, "--note", text, "--no-notify")
      .pipe(Effect.flatMap(receipt));
    if (todo.id !== id || todo.owner !== primaryOwner || todo.status !== "done")
      return yield* invalid("Check-In did not confirm completion.");
  });
  const finishLinked = Effect.fn("CheckInDeliveries.finishLinked")(function* (threadId: string) {
    const primaryOwner = yield* io.primaryOwner;
    const { todos } = yield* byThread(io, threadId, environmentId);
    for (const task of todos) {
      if (task.owner !== primaryOwner || task.status === "done") continue;
      if (primaryTaskThread(task, environmentId) !== threadId) continue;
      if (typeof task.revision !== "number") return yield* invalid("Missing task revision.");
      const { todo } = yield* io
        .todo("POST", "/" + encodeURIComponent(task.id) + "/done", {
          expected_revision: task.revision,
          notify_requester: false,
          thread_id: threadId,
          environment_id: environmentId,
        })
        .pipe(Effect.flatMap(receipt));
      if (todo.id !== task.id || todo.owner !== primaryOwner || todo.status !== "done")
        return yield* invalid("Check-In did not confirm completion.");
    }
  });
  return { enroll, syncNames, register, finish, finishLinked };
});
