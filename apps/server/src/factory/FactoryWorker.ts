import * as FactoryPullRunner from "./FactoryPullRunner.ts";
import { FactoryAuthority } from "./FactoryAuthority.ts";
import { CommandId, type EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as Cache from "effect/Cache";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { digest } from "./BoardProjection.ts";
import * as GraphSource from "./GraphSource.ts";
import * as SourceIO from "./SourceIO.ts";

export const makeWithDispatch = Effect.fn("FactoryWorker.make")(function* (
  dispatch: Orchestrator.OrchestratorV2Shape["dispatch"],
  _environmentId: EnvironmentId,
) {
  const factory = yield* FactoryAuthority;
  const sql = yield* SqlClient.SqlClient;
  const io = yield* SourceIO.make;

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
        ? factory.client.inspectTask(id, "summary").pipe(
            Effect.map((t) => t.id === id && t.state === "done"),
            Effect.catchIf(
              (e) => e.status === 404,
              () => Effect.succeed(null),
            ),
          )
        : Effect.succeed(null),
  });
  let stageCursor = 0;
  const report = <E>(effect: Effect.Effect<unknown, E>) =>
    effect.pipe(Effect.catch(() => Effect.logWarning("Factory delivery pending")));
  const drain = Effect.fn("FactoryWorker.drain")(function* () {
    const now = yield* ThreadLedger.nowIso;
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
        AND NOT EXISTS (SELECT 1 FROM factory_leases l WHERE l.thread_id=t.thread_id)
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
  return { start, drain };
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
    yield* forkParked(
      engine.streamDomainEvents.pipe(
        Stream.filter(
          (event) =>
            event.type === "run.created" ||
            (event.type === "run.updated" &&
              ["failed", "completed", "interrupted", "cancelled"].includes(event.payload.status)),
        ),
        Stream.mapEffect(
          (event) =>
            pull
              .wake(
                event.threadId,
                event.type === "run.updated" && event.payload.status === "failed",
              )
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logWarning("Factory run update failed", { cause }),
                ),
              ),
          { concurrency: Math.min(factory.slots, 16), unordered: true },
        ),
        Stream.runDrain,
        Effect.tapError((error) =>
          Effect.logWarning("Factory run subscription interrupted", { error }),
        ),
        // oxlint-disable-next-line t3code/no-unbounded-retry -- keep the run subscription alive until the server scope closes
        Effect.retry({ schedule: Schedule.spaced("1 second") }),
      ),
    );
    yield* forkParked(pull.run);
  }
  return worker;
});
export const layer = Layer.effectDiscard(make.pipe(Effect.flatMap((worker) => worker.start())));
