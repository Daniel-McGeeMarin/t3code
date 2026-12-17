import * as FactoryPullRunner from "./FactoryPullRunner.ts";
import { FactoryAuthority } from "./FactoryAuthority.ts";
import { CommandId, type EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Cache from "effect/Cache";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as CheckInDeliveries from "./CheckInDeliveries.ts";
import { digest } from "./BoardProjection.ts";
import * as GraphSource from "./GraphSource.ts";
import * as SourceIO from "./SourceIO.ts";
import * as ManualIntake from "./ManualIntake.ts";

export const makeWithDispatch = Effect.fn("FactoryWorker.make")(function* (
  dispatch: Orchestrator.OrchestratorV2Shape["dispatch"],
  environmentId: EnvironmentId,
) {
  const factory = yield* FactoryAuthority;
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* ThreadLedger.make;
  const runner = yield* ProcessRunner.ProcessRunner;
  const io = yield* SourceIO.make;
  const deliveries = yield* CheckInDeliveries.make(environmentId, io);

  const graphSnapshots = yield* Cache.make({
    capacity: 1,
    timeToLive: "15 seconds",
    lookup: (ids: string) => GraphSource.load(io, ids.split(",")),
  });
  const factoryTasks = yield* Cache.make({
    capacity: 1000,
    timeToLive: "15 seconds",
    lookup: (id: string) =>
      factory
        ? factory.client.task(id).pipe(
            Effect.map((t) => t.id === id && t.state === "done"),
            Effect.catchIf(
              (e) => e.status === 404,
              () => Effect.succeed(null),
            ),
          )
        : Effect.succeed(null),
  });
  let stageCursor = 0;
  const enroll = yield* ManualIntake.make(deliveries);
  const settle = Effect.fn("FactoryWorker.settle")(function* (
    threadId: string,
    at: string,
    finishLinked: boolean,
  ) {
    const { location } = yield* ledger.read(threadId);
    if (finishLinked && !(factory && (yield* factory.binding(threadId))))
      yield* deliveries.finishLinked(threadId);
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
    yield* sql`UPDATE factory_settlements SET receipt_json=${ThreadLedger.encodeJson(receipt)} WHERE thread_id=${threadId} AND settled_at=${at} AND receipt_json IS NULL`;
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
        ORDER BY a.deadline,a.rowid LIMIT 50`;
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
    }>`SELECT * FROM factory_settlements WHERE receipt_json IS NULL AND dead_lettered_at IS NULL
       AND next_attempt_at<=${now} AND thread_id IN (SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL)
       ORDER BY next_attempt_at,settled_at,thread_id LIMIT 50`;
    for (const row of pending)
      yield* settle(row.thread_id, row.settled_at, !!row.finish_linked).pipe(
        CheckInDeliveries.retryDelivery(
          sql,
          "factory_settlements",
          sql`thread_id=${row.thread_id} AND settled_at=${row.settled_at} AND receipt_json IS NULL`,
          now,
        ),
      );
    const waits = yield* sql<CheckInDeliveries.Wait>`
      SELECT a.*,json_extract(l.check_json,'$.ref') ref FROM factory_awaits a
      JOIN orchestration_v2_projection_threads t ON t.thread_id=a.consumer AND t.deleted_at IS NULL AND t.archived_at IS NULL
      LEFT JOIN thread_ledger l ON a.producer=l.thread_id AND l.id=a.artifact_id
      WHERE a.done_at IS NULL AND a.dead_lettered_at IS NULL AND a.next_attempt_at<=${now} AND (a.todo_id IS NULL OR a.artifact_id IS NOT NULL OR
        (a.breached_at IS NULL AND a.deadline<=${now}))
      ORDER BY (a.artifact_id IS NULL AND a.deadline>${now}),a.next_attempt_at,a.deadline,a.rowid LIMIT 50`;
    for (const w of waits)
      yield* Effect.gen(function* () {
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
      }).pipe(
        CheckInDeliveries.retryDelivery(
          sql,
          "factory_awaits",
          sql`consumer=${w.consumer} AND producer=${w.producer} AND name=${w.name} AND artifact_id IS ${w.artifact_id} AND done_at IS NULL`,
          now,
        ),
      );
    const stageWaits = yield* sql<{
      cursor: number;
      thread_id: string;
      waiting_on: string;
      waiting_on_kind: "delegate" | "thread" | "todo";
      waiting_on_ref: string;
      check_after: string | null;
      updated_at: string;
    }>`
      SELECT s.rowid cursor, s.thread_id, s.waiting_on, s.waiting_on_kind, s.waiting_on_ref, s.check_after, s.updated_at
      FROM thread_stages s
      JOIN orchestration_v2_projection_threads t ON t.thread_id = s.thread_id
      WHERE s.stage = 'waiting'
        AND t.is_factory = 1
        AND s.waiting_on_kind IN ('delegate', 'thread', 'todo')
        AND length(trim(coalesce(s.waiting_on_ref, ''))) > 0
        AND t.deleted_at IS NULL
        AND t.archived_at IS NULL
        AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'
        AND json_extract(t.payload_json, '$.settledAt') IS NULL
      ORDER BY s.rowid<=${stageCursor}, s.rowid LIMIT 50`;
    stageCursor = stageWaits.at(-1)?.cursor ?? 0;
    if (stageWaits.length > 0) {
      const ids = stageWaits.flatMap((w) =>
        w.waiting_on_kind === "todo" && /^[a-zA-Z0-9_-]{1,128}$/.test(w.waiting_on_ref.trim())
          ? [w.waiting_on_ref.trim()]
          : [],
      );
      const states = yield* Effect.forEach(
        [...new Set(ids)],
        (id) =>
          Cache.get(factoryTasks, id).pipe(
            Effect.orElseSucceed(() => false),
            Effect.map((done) => [id, done] as const),
          ),
        { concurrency: 4 },
      );
      const personal = states.filter(([, done]) => done === null).map(([id]) => id);
      const doneTodos = personal.length
        ? yield* Cache.get(graphSnapshots, personal.join(",")).pipe(
            Effect.map(
              (data) =>
                new Set(
                  GraphSource.tasks(data)
                    .filter((t) => t.status === "done")
                    .map((t) => t.id),
                ),
            ),
            Effect.orElseSucceed(() => new Set<string>()),
          )
        : new Set<string>();
      for (const [id, done] of states) {
        if (done) doneTodos.add(id);
        else if (done === false) doneTodos.delete(id);
      }
      for (const w of stageWaits) {
        const ref = w.waiting_on_ref.trim().replace(/^thread:/, "");
        let resolved = false;
        if (w.waiting_on_kind === "todo") {
          resolved = doneTodos.has(ref);
        } else {
          const [target] = yield* sql<{
            settled: number;
            latestStatus: string | null;
          }>`SELECT
            (t.archived_at IS NOT NULL
              OR json_extract(t.payload_json,'$.settledOverride')='settled'
              OR json_extract(t.payload_json,'$.settledAt') IS NOT NULL) settled,
            (SELECT r.status FROM orchestration_v2_projection_runs r
              WHERE r.thread_id=t.thread_id ORDER BY r.ordinal DESC LIMIT 1) latestStatus
            FROM orchestration_v2_projection_threads t
            WHERE t.thread_id=${ref} AND t.deleted_at IS NULL`;
          if (target) {
            resolved = Boolean(target.settled) || target.latestStatus === "completed";
          } else if (w.waiting_on_kind === "delegate") {
            const [delegatedRun] = yield* sql<{ status: string }>`
              SELECT r.status FROM orchestration_v2_projection_runs r
              WHERE json_valid(r.payload_json)
                AND json_extract(r.payload_json,'$.delegatedTaskId')=${ref}
              ORDER BY r.ordinal DESC LIMIT 1`;
            resolved = delegatedRun?.status === "completed";
          }
        }
        if (!resolved) continue;
        const claimed = yield* sql`
          UPDATE thread_stages
          SET stage='working', waiting_on=NULL, waiting_on_kind=NULL, waiting_on_ref=NULL, check_after=NULL, updated_at=${now}
          WHERE thread_id=${w.thread_id} AND stage='waiting' AND updated_at=${w.updated_at}
          RETURNING thread_id`;
        if (!claimed.length) continue;
        const dispatchKey =
          "factory:wait-wake:" +
          digest(w.thread_id, w.waiting_on_kind, w.waiting_on_ref, w.updated_at);
        const text =
          w.waiting_on_kind === "todo"
            ? `Your waited-on todo ${w.waiting_on_ref} is done. Resume work.`
            : `Your waited-on ${w.waiting_on_kind} ${w.waiting_on_ref} has completed. Resume work.`;
        yield* report(
          dispatch({
            type: "message.dispatch",
            commandId: CommandId.make(dispatchKey),
            messageId: MessageId.make(dispatchKey),
            threadId: ThreadId.make(w.thread_id),
            createdBy: "agent",
            creationSource: "server",
            text,
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
          }).pipe(
            Effect.onError(() =>
              sql`UPDATE thread_stages
                SET stage='waiting', waiting_on=${w.waiting_on}, waiting_on_kind=${w.waiting_on_kind},
                  waiting_on_ref=${w.waiting_on_ref}, check_after=${w.check_after}, updated_at=${w.updated_at}
                WHERE thread_id=${w.thread_id} AND stage='working' AND updated_at=${now}`.pipe(
                Effect.ignore,
              ),
            ),
          ),
        );
      }
    }
  });
  const start = () =>
    forkParked(Effect.forever(report(drain()).pipe(Effect.andThen(Effect.sleep("10 seconds")))));
  return { start, settle, drain, enroll };
});
const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const identity = yield* ServerEnvironmentIdentity;
  const worker = yield* makeWithDispatch(engine.dispatch, yield* identity.getEnvironmentId);
  const factory = yield* FactoryAuthority;
  if (factory) {
    const pull = yield* FactoryPullRunner.make(
      factory,
      engine.dispatch,
      yield* FactoryPullRunner.makeLauncher,
    );
    yield* forkParked(pull.run);
  }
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
