import { CommandId, MessageId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import { makeSources, object } from "./Operations.ts";

export const makeWithDispatch = Effect.fn("FactoryWorker.make")(function* (
  dispatch: Orchestrator.OrchestratorV2Shape["dispatch"],
) {
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* ThreadLedger.make;
  const runner = yield* ProcessRunner.ProcessRunner;
  const sources = yield* makeSources;
  const settle = Effect.fn("FactoryWorker.settle")(function* (threadId: string, at: string) {
    const { location } = yield* ledger.read(threadId);
    const dirty = location.cwd
      ? yield* runner
          .run({
            command: "git",
            args: ["--no-optional-locks", "status", "--porcelain"],
            cwd: location.cwd,
            timeout: "4 seconds",
            maxOutputBytes: 4096,
            outputMode: "truncate",
          })
          .pipe(
            Effect.map((r) => (r.code === 0 ? Boolean(r.stdout.trim()) : null)),
            Effect.orElseSucceed(() => null),
          )
      : null;
    const entries = (yield* ledger.entries(threadId)).filter(
      (e) => e.status === "active" && e.createdAt <= at,
    );
    const loops = entries.filter((e) => e.kind === "open");
    const receipt = {
      threadId,
      settledAt: at,
      decisions: entries.filter((e) => e.kind === "decision").length,
      constraints: entries.filter((e) => e.kind === "constraint").length,
      artifacts: entries.filter((e) => e.kind === "artifact").length,
      warning:
        dirty === null ? "Git status unavailable" : dirty ? "Uncommitted workspace changes" : null,
      open: loops.map((e) => `thread:${threadId}#${e.id}`),
    };
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const entry of loops)
          yield* sql`INSERT OR IGNORE INTO factory_exports(thread_id,entry_id) VALUES(${threadId},${entry.id})`;
        yield* sql`UPDATE factory_settlements SET receipt_json=${ThreadLedger.encodeJson(receipt)} WHERE thread_id=${threadId} AND settled_at=${at} AND receipt_json IS NULL`;
      }),
    );
    yield* Effect.logInfo("Settle Receipt", receipt);
    return receipt;
  });
  const todoId = (response: Record<string, unknown>) => {
    const id = object(response.todo).id;
    return typeof id === "string"
      ? Effect.succeed(id)
      : Effect.fail(ThreadLedger.invalid("Check-In did not confirm a todo."));
  };
  const report = <E>(effect: Effect.Effect<unknown, E>) =>
    effect.pipe(Effect.catch(() => Effect.logWarning("Factory delivery pending")));
  const drain = Effect.fn("FactoryWorker.drain")(function* () {
    const now = yield* ThreadLedger.nowIso;
    // Snooze is only a presentation state. The durable wait is still delivered when a
    // pending approval or queued user message prevents the parent from being snoozed.
    const toPark = yield* sql<{
      consumer: string;
      producer: string;
      name: string;
      deadline: string;
      snoozedUntil: string | null;
    }>`
      SELECT a.*, json_extract(t.payload_json,'$.snoozedUntil') snoozedUntil FROM factory_awaits a
        JOIN orchestration_v2_projection_threads t ON t.thread_id=a.consumer
        WHERE a.done_at IS NULL AND a.park_attempted=0 AND a.artifact_id IS NULL AND a.deadline>${now}
        AND t.deleted_at IS NULL AND t.archived_at IS NULL AND json_extract(t.payload_json,'$.settledOverride') IS NOT 'settled'
        ORDER BY a.deadline LIMIT 50`;
    const parked = new Set<string>();
    for (const w of toPark) {
      if (!parked.has(w.consumer) && (!w.snoozedUntil || w.snoozedUntil <= now)) {
        const key = ThreadLedger.encodeJson([w.consumer, w.producer, w.name]);
        yield* dispatch({
          type: "thread.snooze",
          threadId: ThreadId.make(w.consumer),
          commandId: CommandId.make("factory:park:" + key),
          snoozedUntil: w.deadline,
        }).pipe(Effect.catch(() => Effect.logDebug("Kept parent visible during artifact wait")));
      }
      parked.add(w.consumer);
      yield* sql`UPDATE factory_awaits SET park_attempted=1 WHERE consumer=${w.consumer} AND producer=${w.producer} AND name=${w.name}`;
    }
    const pending = yield* sql<{
      thread_id: string;
      settled_at: string;
    }>`SELECT * FROM factory_settlements WHERE receipt_json IS NULL AND thread_id IN (SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL) LIMIT 50`;
    for (const row of pending) yield* report(settle(row.thread_id, row.settled_at));
    const exports = yield* sql<{ thread_id: string; entry_id: string; text: string }>`
      SELECT x.thread_id,x.entry_id,l.text FROM factory_exports x JOIN current_thread_ledger l
      ON x.thread_id=l.thread_id AND x.entry_id=l.id WHERE x.todo_id IS NULL AND l.status='active' LIMIT 25`;
    for (const row of exports)
      yield* report(
        Effect.gen(function* () {
          const ref = `thread:${row.thread_id}#${row.entry_id}`;
          const id = yield* todoId(
            yield* sources.hub(
              "todos",
              "add",
              "Open loop · " + row.text,
              "--description",
              ref,
              "--prep",
              "none",
            ),
          );
          yield* sql`UPDATE factory_exports SET todo_id=${id} WHERE thread_id=${row.thread_id} AND entry_id=${row.entry_id}`;
        }),
      );
    const waits = yield* sql<{
      consumer: string;
      producer: string;
      name: string;
      deadline: string;
      artifact_id: string | null;
      todo_id: string | null;
      predicate: string;
      ref: string | null;
    }>`
      SELECT a.*,json_extract(l.check_json,'$.ref') ref FROM factory_awaits a JOIN orchestration_v2_projection_threads t ON t.thread_id=a.consumer AND t.deleted_at IS NULL AND t.archived_at IS NULL LEFT JOIN thread_ledger l
        ON a.producer=l.thread_id AND l.id=a.artifact_id WHERE a.done_at IS NULL AND (a.todo_id IS NULL OR a.artifact_id IS NOT NULL OR julianday(a.deadline)<=julianday(${now})) ORDER BY (a.artifact_id IS NULL AND a.deadline>${now}),a.deadline LIMIT 50`;
    for (const w of waits)
      yield* report(
        Effect.gen(function* () {
          const key = ThreadLedger.encodeJson([w.consumer, w.producer, w.name]);
          const condition = sql`consumer=${w.consumer} AND producer=${w.producer} AND name=${w.name}`;
          const deadline = w.deadline;
          if (!w.artifact_id && deadline > now) {
            const response = yield* sources.contract({
              task: "Await " + w.name,
              owner: "dan",
              status: "blocked",
              deadline,
              prep_mode: "none",
              blocking_contract: {
                owner: "thread:" + w.producer,
                unblock_condition: {
                  kind: "artifact_predicate",
                  ref: w.name,
                  predicate: ThreadLedger.decodeFields(w.predicate),
                },
                deadline,
                ping_policy: { every_hours: 1, max_pings: 0, channel: "none" },
                continuation_ref: { t3_thread_id: w.consumer },
              },
            });
            const id = yield* todoId(response);
            yield* sql`UPDATE factory_awaits SET todo_id=${id} WHERE ${condition}`;
            return;
          }
          const text = w.artifact_id
            ? `Artifact ${w.name} delivered by thread:${w.producer}#${w.artifact_id} · ${w.ref}`
            : `Deadline reached waiting for ${w.name} from thread:${w.producer}.`;
          yield* dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("factory:delivery:" + key),
            messageId: MessageId.make("factory:delivery:" + key),
            threadId: ThreadId.make(w.consumer),
            createdBy: "agent",
            creationSource: "server",
            text,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
          if (w.todo_id)
            yield* sources.hub("todos", "done", w.todo_id, "--note", text, "--no-notify");
          yield* sql.withTransaction(
            Effect.gen(function* () {
              if (!w.artifact_id)
                yield* sql`INSERT OR IGNORE INTO ledger_transitions SELECT producer,want_id,'retired','deadline' FROM factory_awaits WHERE ${condition} AND want_id IS NOT NULL`;
              yield* sql`UPDATE factory_awaits SET done_at=${now} WHERE ${condition}`;
            }),
          );
        }),
      );
  });
  const start = () =>
    forkParked(Effect.forever(report(drain()).pipe(Effect.andThen(Effect.sleep("10 seconds")))));
  return { start, settle, drain };
});
export const make = Effect.flatMap(Orchestrator.OrchestratorV2, (engine) =>
  makeWithDispatch(engine.dispatch),
);
export const layer = Layer.effectDiscard(make.pipe(Effect.flatMap((worker) => worker.start())));
