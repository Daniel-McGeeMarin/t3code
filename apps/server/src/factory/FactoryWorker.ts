import { CommandId, type EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as CheckInDeliveries from "./CheckInDeliveries.ts";
import * as SourceIO from "./SourceIO.ts";
import * as ManualIntake from "./ManualIntake.ts";

export const makeWithDispatch = Effect.fn("FactoryWorker.make")(function* (
  dispatch: Orchestrator.OrchestratorV2Shape["dispatch"],
  environmentId: EnvironmentId,
) {
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* ThreadLedger.make;
  const runner = yield* ProcessRunner.ProcessRunner;
  const deliveries = yield* CheckInDeliveries.make(environmentId, yield* SourceIO.make);
  const enroll = yield* ManualIntake.make(deliveries);
  const settle = Effect.fn("FactoryWorker.settle")(function* (
    threadId: string,
    at: string,
    finishLinked: boolean,
  ) {
    const { location } = yield* ledger.read(threadId);
    if (finishLinked) yield* deliveries.finishLinked(threadId);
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
  const report = <E>(effect: Effect.Effect<unknown, E>) =>
    effect.pipe(Effect.catch(() => Effect.logWarning("Factory delivery pending")));
  const drain = Effect.fn("FactoryWorker.drain")(function* () {
    const now = yield* ThreadLedger.nowIso;
    yield* report(deliveries.syncNames());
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
      finish_linked: number;
    }>`SELECT * FROM factory_settlements WHERE receipt_json IS NULL AND thread_id IN (SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL) LIMIT 50`;
    for (const row of pending)
      yield* report(settle(row.thread_id, row.settled_at, !!row.finish_linked));
    const exports = yield* sql<{ thread_id: string; entry_id: string; text: string }>`
      SELECT x.thread_id,x.entry_id,l.text FROM factory_exports x JOIN current_thread_ledger l
      ON x.thread_id=l.thread_id AND x.entry_id=l.id WHERE x.todo_id IS NULL AND (l.status='active' OR x.source_key IS NOT NULL) LIMIT 25`;
    for (const row of exports) yield* report(deliveries.exportOpen(row));
    const waits = yield* sql<CheckInDeliveries.Wait>`
      SELECT a.*,json_extract(l.check_json,'$.ref') ref FROM factory_awaits a
      JOIN orchestration_v2_projection_threads t ON t.thread_id=a.consumer AND t.deleted_at IS NULL AND t.archived_at IS NULL
      LEFT JOIN thread_ledger l ON a.producer=l.thread_id AND l.id=a.artifact_id
      WHERE a.done_at IS NULL AND (a.todo_id IS NULL OR a.artifact_id IS NOT NULL OR
        (a.breached_at IS NULL AND a.deadline<=${now}))
      ORDER BY (a.artifact_id IS NULL AND a.deadline>${now}),a.deadline LIMIT 50`;
    for (const w of waits)
      yield* report(
        Effect.gen(function* () {
          const key = ThreadLedger.encodeJson([w.consumer, w.producer, w.name]);
          const condition = sql`consumer=${w.consumer} AND producer=${w.producer} AND name=${w.name}`;
          if (!w.artifact_id && (w.deadline > now || w.breached_at !== null)) {
            if (!w.todo_id) yield* deliveries.register(w);
            return;
          }
          const delivery = w.artifact_id ? "delivery" : "breach";
          const dispatchKey = "factory:" + delivery + ":" + key;
          const text = w.artifact_id
            ? `Artifact ${w.name} delivered by thread:${w.producer}#${w.artifact_id} · ${w.ref}`
            : `Deadline reached waiting for ${w.name} from thread:${w.producer}.`;
          yield* dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(dispatchKey),
            messageId: MessageId.make(dispatchKey),
            threadId: ThreadId.make(w.consumer),
            createdBy: "agent",
            creationSource: "server",
            text,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          });
          if (!w.artifact_id) {
            yield* sql`UPDATE factory_awaits SET breached_at=${now} WHERE ${condition} AND artifact_id IS NULL AND breached_at IS NULL`;
            return;
          }
          const todo = w.todo_id ?? (w.source_key ? yield* deliveries.register(w) : null);
          if (todo) yield* deliveries.finish(todo, text);
          else if (w.source_key) return;
          yield* sql`UPDATE factory_awaits SET done_at=${now} WHERE ${condition} AND artifact_id=${w.artifact_id} AND done_at IS NULL`;
        }),
      );
  });
  const start = () =>
    forkParked(Effect.forever(report(drain()).pipe(Effect.andThen(Effect.sleep("10 seconds")))));
  return { start, settle, drain, enroll };
});
const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const identity = yield* ServerEnvironmentIdentity;
  const worker = yield* makeWithDispatch(engine.dispatch, yield* identity.getEnvironmentId);
  yield* forkParked(
    engine.streamDomainEvents.pipe(
      Stream.map((event) => {
        if (event.type === "run.updated" && event.payload.status === "completed")
          return event.payload;
        if (event.type === "thread.tags-updated" && event.payload.tags?.includes("errand"))
          return { threadId: event.payload.id };
        return null;
      }),
      Stream.filter((input) => input !== null),
      // Discard streaming output before waiting on external I/O.
      Stream.buffer({ capacity: 64 }),
      Stream.runForEach(worker.enroll),
      Effect.catchCause(() => Effect.logWarning("Manual thread intake stopped")),
    ),
  );
  return worker;
});
export const layer = Layer.effectDiscard(make.pipe(Effect.flatMap((worker) => worker.start())));
