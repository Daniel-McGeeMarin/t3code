import { FactoryAuthority } from "./FactoryAuthority.ts";
import { ThreadId, taskDomain, type EnvironmentId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { byThread, primaryTaskThread, taskLinks, threadLandmark } from "./GraphSource.ts";
import { digest } from "./BoardProjection.ts";
import { decode, type SourceIO } from "./SourceIO.ts";
import { decodeFields, invalid, nowIso } from "./ThreadLedger.ts";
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

export const retryDelivery =
  (
    sql: SqlClient.SqlClient,
    table: "factory_settlements" | "factory_awaits" | "factory_pending_renames",
    condition: import("effect/sql/Statement").Fragment,
    now: string,
  ) =>
  <E, A>(delivery: Effect.Effect<A, E>) =>
    delivery.pipe(
      Effect.catch(() =>
        Effect.gen(function* () {
          const [row] = yield* sql<{ attempts: number }>`UPDATE ${sql(table)} SET
        attempts=attempts+1,
        next_attempt_at=strftime('%Y-%m-%dT%H:%M:%fZ',${now},'+' || (10 << attempts) || ' seconds'),
        dead_lettered_at=CASE WHEN attempts>=7 THEN ${now} END
        WHERE ${condition} AND dead_lettered_at IS NULL RETURNING attempts`;
          if (row?.attempts === 8)
            yield* Effect.logError("Factory delivery dead-lettered", { table });
        }),
      ),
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
  const factory = yield* FactoryAuthority;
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
    if (factory && (yield* factory.binding(threadId))) return;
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
    if (factory) {
      const task = yield* (yield* factory.operator).create({
        title,
        source_kind: "t3.thread:" + environmentId,
        source_key: threadId,
        created_by: factory.actor,
        origin: { kind: "chat", thread_id: threadId, environment_id: environmentId },
        autonomy: "human",
        lane: "product",
        ...(description ? { brief: description } : {}),
        ...(landmark ? { landmark } : {}),
      });
      if (task.source_key !== threadId) return yield* invalid("Unexpected Factory intake receipt.");
    } else {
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
    }
    // Manual intake only enrolls existing Factory threads. Recheck after network I/O.
    const [threadRow] = yield* sql<{
      interaction_mode: string;
    }>`SELECT interaction_mode FROM orchestration_v2_projection_threads WHERE thread_id=${threadId}
      AND is_factory=1 AND deleted_at IS NULL AND archived_at IS NULL`;
    if (threadRow) {
      yield* stages.initialize(
        ThreadId.make(threadId),
        kind === "errand" || threadRow.interaction_mode !== "plan" ? "working" : "plan",
      );
    }
  });
  const syncNames = Effect.fn("CheckInDeliveries.syncNames")(function* () {
    const now = yield* nowIso;
    const rows = yield* sql<{
      thread_id: string;
      title: string;
    }>`SELECT thread_id,title FROM factory_pending_renames
      WHERE dead_lettered_at IS NULL AND next_attempt_at<=${now}
      ORDER BY next_attempt_at,thread_id LIMIT 50`;
    if (!rows.length) return;
    yield* Effect.forEach(
      rows,
      ({ thread_id: id, title }) =>
        Effect.gen(function* () {
          const [thread] = yield* sql<{
            title: string;
          }>`SELECT title FROM orchestration_v2_projection_threads
        WHERE thread_id=${id} AND deleted_at IS NULL`;
          if (thread?.title === title && !(factory && (yield* factory.binding(id)))) {
            const owner = yield* io.primaryOwner;
            const { todos } = yield* byThread(io, id, environmentId);
            const landmark = threadLandmark(title);
            const thread_title = title.slice(0, 300);
            for (const t of todos) {
              if (
                (factory && taskDomain(t) === "factory") ||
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
        }).pipe(
          retryDelivery(
            sql,
            "factory_pending_renames",
            sql`thread_id=${id} AND title=${title}`,
            now,
          ),
        ),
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
      if (factory && taskDomain(task) === "factory") continue;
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
