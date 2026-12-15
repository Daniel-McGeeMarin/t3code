import { ThreadId, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { list, primaryTaskThread, taskLinks, threadLandmark } from "./GraphSource.ts";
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
  ) {
    const key = "t3-thread:" + threadId;
    // The graph only includes recent completions. Older links still own their threads.
    const { todos } = yield* io.todo("GET", "?owner=all&status=all").pipe(Effect.flatMap(list));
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
        environment_id: environmentId,
        role: "primary",
        status: "ready",
      })
      .pipe(Effect.flatMap(receipt));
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
    }>`DELETE FROM factory_pending_renames RETURNING thread_id,title`;
    if (!rows.length) return;
    const names = new Map(rows.map((r) => [r.thread_id, threadLandmark(r.title)]));
    const owner = yield* io.primaryOwner;
    const { todos } = yield* io
      .todo("GET", "?owner=" + encodeURIComponent(owner) + "&status=all")
      .pipe(Effect.flatMap(list));
    for (const t of todos) {
      if (t.owner !== owner || t.status === "done" || typeof t.revision !== "number") continue;
      const id = primaryTaskThread(t, environmentId);
      if (!id) continue;
      const landmark = names.get(id);
      if (!landmark || t.landmark?.trim() === landmark) continue;
      const [thread] = yield* sql<{
        title: string;
      }>`SELECT title FROM orchestration_v2_projection_threads
        WHERE thread_id=${id} AND deleted_at IS NULL AND archived_at IS NULL`;
      if (!thread || threadLandmark(thread.title) !== landmark) continue;
      yield* io
        .todo("PATCH", "/" + encodeURIComponent(t.id), { expected_revision: t.revision, landmark })
        .pipe(
          Effect.flatMap(receipt),
          Effect.catch(() => Effect.logDebug("Task title sync skipped")),
        );
    }
  });
  const exportOpen = Effect.fn("CheckInDeliveries.exportOpen")(function* (row: {
    thread_id: string;
    entry_id: string;
    text: string;
  }) {
    const key = "t3:open:" + digest(environmentId, row.thread_id, row.entry_id);
    const condition = sql`thread_id=${row.thread_id} AND entry_id=${row.entry_id} AND todo_id IS NULL`;
    const [pending] = yield* sql<{
      source_key: string;
    }>`UPDATE factory_exports SET source_key=coalesce(source_key,${key})
      WHERE ${condition} RETURNING source_key`;
    if (!pending) return;
    const id = yield* create(row.thread_id, pending.source_key, {
      task: "Open loop · " + row.text,
      description: `thread:${row.thread_id}#${row.entry_id}`,
    });
    yield* sql`UPDATE factory_exports SET todo_id=${id} WHERE ${condition} AND source_key=${pending.source_key}`;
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
    const { todos } = yield* io
      .todo("GET", "?owner=" + encodeURIComponent(primaryOwner) + "&status=all")
      .pipe(Effect.flatMap(list));
    for (const task of todos) {
      if (task.owner !== primaryOwner || task.status === "done") continue;
      if (primaryTaskThread(task, environmentId) !== threadId) continue;
      if (typeof task.revision !== "number") return yield* invalid("Missing task revision.");
      const { todo } = yield* io
        .todo("POST", "/" + encodeURIComponent(task.id) + "/done", {
          expected_revision: task.revision,
          notify_requester: false,
        })
        .pipe(Effect.flatMap(receipt));
      if (todo.id !== task.id || todo.owner !== primaryOwner || todo.status !== "done")
        return yield* invalid("Check-In did not confirm completion.");
    }
  });
  return { enroll, syncNames, exportOpen, register, finish, finishLinked };
});
