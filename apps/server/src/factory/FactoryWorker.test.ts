import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { CommandId } from "@t3tools/contracts/baseSchemas";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as EmergencyTitleSync from "./EmergencyTitleSync.ts";
import * as Authority from "./FactoryAuthority.ts";
import { FactoryClient } from "./FactoryClient.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import * as ThreadStages from "./ThreadStages.ts";
import {
  deadline,
  environmentId,
  serveFactory,
  successfulProcess,
  thread,
  time,
} from "./factory.testkit.ts";

function harness() {
  const commands: string[] = [];
  const dispatched: Array<{ threadId: string; text: string; commandId: string }> = [];
  const existing: Array<Record<string, unknown>> = [];
  let lookups = 0;
  const worker = FactoryWorker.makeWithDispatch((cmd) => {
    commands.push(cmd.commandId);
    if (cmd.type === "message.dispatch") {
      dispatched.push({ threadId: cmd.threadId, text: cmd.text, commandId: cmd.commandId });
    }
    return Effect.succeed({ sequence: commands.length, storedEvents: [] });
  }, environmentId).pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: ({ args }) => {
        if (args[5] === "/api/dag/board?summary=1")
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({ ok: true, owner: "alice" }),
          });
        if (args[4] === "GET" && args[5]?.startsWith("/graph")) {
          lookups++;
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({
              ok: true,
              nodes: existing.filter((t) => t.status !== "done"),
              completed: existing.filter((t) => t.status === "done"),
              edges: [],
            }),
          });
        }
        return Effect.succeed({
          ...successfulProcess,
          stdout: JSON.stringify({ ok: true, todos: existing }),
        });
      },
    }),
  );
  return {
    worker,
    commands,
    dispatched,
    existing,
    get lookups() {
      return lookups;
    },
  };
}

it.effect(
  "wakes only completed Factory waits and never reads legacy state on a service failure",
  () =>
    Effect.gen(function* () {
      const test = harness();
      const url = yield* serveFactory((req) =>
        req.url?.endsWith("/resolved?detail=summary")
          ? HttpServerResponse.jsonUnsafe({ id: "resolved", state: "done" })
          : HttpServerResponse.empty({ status: 503 }),
      );
      const authority = yield* Authority.make(new FactoryClient(url, "worker"), environmentId);
      const worker = yield* test.worker.pipe(
        Effect.provideService(Authority.FactoryAuthority, authority),
      );
      const stages = yield* ThreadStages.make;
      for (const ref of ["resolved", "offline"]) {
        yield* thread(ref);
        yield* stages.set(ThreadId.make(ref), {
          stage: "waiting",
          waitingOn: "Task",
          waitingOnKind: "todo",
          waitingOnRef: ref,
        });
      }
      yield* worker.drain();
      expect(test.dispatched.map((d) => d.threadId)).toEqual(["resolved"]);
      expect(test.lookups).toBe(0);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("auto-wakes waiting threads once bound delegate, thread, or todo refs resolve", () =>
  Effect.gen(function* () {
    const test = harness();
    const worker = yield* test.worker;
    const sql = yield* SqlClient.SqlClient;
    const stages = yield* ThreadStages.make;
    for (const id of [
      "wait-delegate-thread",
      "wait-delegate-task",
      "wait-thread-settled",
      "wait-todo",
      "wait-pending",
      "child-done",
      "peer-settled",
      "child-running",
      "delegate-runner",
    ])
      yield* thread(id);
    yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
        VALUES
          ('r1','child-done',1,'test','completed',${time},${time},'{}'),
          ('r2','delegate-runner',1,'test','completed',${time},${time},'{"delegatedTaskId":"task-99"}'),
          ('r3','child-running',1,'test','running',${time},NULL,'{}')`;
    yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"settledOverride":"settled","settledAt":"2026-01-01T00:00:00.000Z"}'
        WHERE thread_id='peer-settled'`;
    test.existing.push(
      { id: "todo-done", title: "Done task", status: "done", owner: "alice" },
      { id: "todo-open", title: "Open task", status: "ready", owner: "alice" },
    );
    yield* stages.set("wait-delegate-thread" as never, {
      stage: "waiting",
      waitingOn: "Delegate build",
      waitingOnKind: "delegate",
      waitingOnRef: "thread:child-done",
    });
    yield* stages.set("wait-delegate-task" as never, {
      stage: "waiting",
      waitingOn: "Delegate audit",
      waitingOnKind: "delegate",
      waitingOnRef: "task-99",
    });
    yield* stages.set("wait-thread-settled" as never, {
      stage: "waiting",
      waitingOn: "Peer thread",
      waitingOnKind: "thread",
      waitingOnRef: "peer-settled",
    });
    yield* stages.set("wait-todo" as never, {
      stage: "waiting",
      waitingOn: "Prerequisite todo",
      waitingOnKind: "todo",
      waitingOnRef: "todo-done",
    });
    yield* stages.set("wait-pending" as never, {
      stage: "waiting",
      waitingOn: "Still running",
      waitingOnKind: "thread",
      waitingOnRef: "child-running",
    });

    yield* worker.drain();
    expect(test.dispatched).toHaveLength(4);
    expect(test.dispatched.map((d) => [d.threadId, d.text])).toEqual([
      [
        "wait-delegate-thread",
        "Your waited-on delegate thread:child-done has completed. Resume work.",
      ],
      ["wait-delegate-task", "Your waited-on delegate task-99 has completed. Resume work."],
      ["wait-thread-settled", "Your waited-on thread peer-settled has completed. Resume work."],
      ["wait-todo", "Your waited-on todo todo-done is done. Resume work."],
    ]);
    for (const id of [
      "wait-delegate-thread",
      "wait-delegate-task",
      "wait-thread-settled",
      "wait-todo",
    ]) {
      const current = yield* stages.current(id);
      expect(current?.stage).toBe("working");
      expect(current?.waitingOnKind).toBeUndefined();
      expect(current?.waitingOnRef).toBeUndefined();
    }
    expect((yield* stages.current("wait-pending"))?.stage).toBe("waiting");
    // Second drain is idempotent and does not re-dispatch.
    yield* worker.drain();
    expect(test.dispatched).toHaveLength(4);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("never injects stage prompts for non-factory chats", () =>
  Effect.gen(function* () {
    const { threadId } = yield* thread("normal-chat", false);
    expect(yield* (yield* ThreadStages.make).instructions(threadId)).toBe("");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const serveAsyncFactory = Effect.fn("FactoryWorkerTest.serve")(function* (
  respond: (
    request: HttpServerRequest.HttpServerRequest,
    text: string,
  ) => Effect.Effect<HttpServerResponse.HttpServerResponse>,
) {
  const server = Context.get(yield* Layer.build(NodeHttpServer.layerTest), HttpServer.HttpServer);
  yield* server.serve(
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      return yield* respond(request, yield* request.text);
    }),
  );
  if (!NetAddress.isInetAddress(server.address)) return yield* Effect.die("No HTTP listener");
  return "http://127.0.0.1:" + server.address.port;
});

const makeSyncHarness = Effect.fnUntraced(function* (
  options: { operator?: boolean; role?: string; isEmergency?: boolean } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const threadId = ThreadId.make("incident");
  const edits: Array<{ auth: string | undefined; body: Record<string, unknown> }> = [];
  const task: {
    id: string;
    revision: number;
    state: string;
    title: string;
    active_agent?: { turn_id?: string; thread_id?: string } | null;
    turns?: Array<{ id: string; turn_seq: number; role: string; ending?: string | null }>;
  } = { id: "job", revision: 7, state: "running", title: "Alert text" };
  const control: {
    workerOwns: boolean;
    conflicts: number;
    concurrentFactoryTitle: string | null;
    workerInspectStatus: number;
    patchStatus: number;
    onPatch?: (body: Record<string, unknown>) => Effect.Effect<void>;
  } = {
    workerOwns: true,
    conflicts: 0,
    concurrentFactoryTitle: null,
    workerInspectStatus: 200,
    patchStatus: 200,
  };
  const url = yield* serveAsyncFactory((req, text) =>
    Effect.gen(function* () {
      const send = HttpServerResponse.jsonUnsafe;
      const body = text ? JSON.parse(text) : {};
      if (req.url.endsWith("/reconcile"))
        return send({
          draining: false,
          ownership_uncertain: false,
          leases: body.leases.map(({ lease_id }: { lease_id: string }) => ({
            lease_id,
            ownership: "owned",
            lease_expires_at: deadline,
          })),
        });
      if (req.method !== "PATCH") {
        if (req.headers.authorization === "Bearer worker" && control.workerInspectStatus !== 200)
          return send({ message: "forbidden" }, { status: control.workerInspectStatus });
        return send(task);
      }
      const auth = req.headers.authorization;
      edits.push({ auth, body });
      if (control.onPatch) yield* control.onPatch(body);
      if (control.patchStatus !== 200)
        return send({ message: "error" }, { status: control.patchStatus });
      if (control.conflicts > 0) {
        control.conflicts--;
        task.revision++;
        if (control.concurrentFactoryTitle !== null) {
          task.title = control.concurrentFactoryTitle;
          control.concurrentFactoryTitle = null;
        }
      }
      if (
        body.expected_revision !== task.revision ||
        (auth === "Bearer worker" && !control.workerOwns)
      )
        return send({ message: "conflict" }, { status: 409 });
      task.title = body.title;
      task.revision++;
      return send(task);
    }),
  );
  const factory = yield* Authority.make(
    new FactoryClient(url, "worker"),
    environmentId,
    1,
    "operator",
    options.operator === false ? undefined : new FactoryClient(url, "operator"),
  );
  yield* thread(threadId);
  yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
    VALUES(${threadId},${environmentId},'job','lease',17,1,'auto','work/test','active',${JSON.stringify(
      {
        lease_id: "lease",
        fencing_token: 17,
        disallowed_tools: [],
        turn: { id: "turn-1", task_id: "job", turn_seq: 1, role: options.role ?? "emergency" },
        task: {
          id: "job",
          title: "Alert text",
          ...(options.isEmergency === undefined ? {} : { is_emergency: options.isEmergency }),
        },
      },
    )})`;
  yield* factory.reconcile();
  yield* factory.client.boardChanged.close;
  const sync = EmergencyTitleSync.make(factory, sql);
  const setTitle = (title: string) =>
    sql`UPDATE orchestration_v2_projection_threads SET title=${title} WHERE thread_id=${threadId}`;
  const syncTitle = (
    title: string,
    source: EmergencyTitleSync.EmergencyTitleSyncSource = "ai",
    previousTitle?: string,
    leaseId?: string,
  ) =>
    setTitle(title).pipe(
      Effect.andThen(
        sync.syncEffect({
          threadId,
          title,
          ...(previousTitle === undefined ? {} : { previousTitle }),
          ...(leaseId === undefined ? {} : { leaseId }),
          source,
        }),
      ),
    );
  return { sql, factory, task, control, edits, sync, threadId, setTitle, syncTitle };
});

it.effect("syncs generated, refined and manual emergency titles with the live lease", () =>
  Effect.gen(function* () {
    const { task, edits, syncTitle, factory } = yield* makeSyncHarness();
    expect(yield* syncTitle("Acme: Uploads failing", "ai", "Alert text")).toBe("synced");
    expect(edits).toEqual([
      {
        auth: "Bearer worker",
        body: {
          expected_revision: 7,
          title: "Acme: Uploads failing",
          lease_id: "lease",
          fencing_token: 17,
        },
      },
    ]);
    expect(factory.client.boardChanged.isOpen()).toBe(true);
    expect(yield* syncTitle("Acme: Snapshots dropped at cap", "ai", "Acme: Uploads failing")).toBe(
      "synced",
    );
    expect(yield* syncTitle("My incident", "manual")).toBe("synced");
    expect(task.title).toBe("My incident");
    // Re-running with the already-synced title is a no-op.
    expect(yield* syncTitle("My incident", "manual")).toBe("unchanged");
    expect(edits).toHaveLength(3);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("preserves a manual rename back to the previous title during an in-flight AI PATCH", () =>
  Effect.gen(function* () {
    const { task, control, edits, sync, threadId, setTitle } = yield* makeSyncHarness();
    task.title = "Title A";
    const patchStarted = yield* Deferred.make<void>();
    const releasePatch = yield* Deferred.make<void>();
    control.onPatch = (body) =>
      body.title === "Title B"
        ? Deferred.succeed(patchStarted, undefined).pipe(
            Effect.andThen(Deferred.await(releasePatch)),
          )
        : Effect.void;

    yield* setTitle("Title B");
    const firstFiber = yield* Effect.forkChild(
      sync.syncEffect({ threadId, title: "Title B", previousTitle: "Title A", source: "ai" }),
    );
    yield* Deferred.await(patchStarted);

    // User renames back to Title A while Title B is still in flight.
    yield* setTitle("Title A");
    const secondFiber = yield* Effect.forkChild(
      sync.syncEffect({ threadId, title: "Title A", previousTitle: "Title B", source: "manual" }),
    );
    yield* Deferred.succeed(releasePatch, undefined);

    expect(yield* Fiber.join(firstFiber)).toBe("synced");
    expect(yield* Fiber.join(secondFiber)).toBe("synced");
    expect(task.title).toBe("Title A");
    expect(edits.map(({ body }) => body.title)).toEqual(["Title B", "Title A"]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "syncs post-Turn-1 refinement to completed emergency tasks via operator while excluding trashed tasks",
  () =>
    Effect.gen(function* () {
      const { sql, task, edits, syncTitle } = yield* makeSyncHarness();
      task.state = "done";
      yield* sql`UPDATE factory_leases SET state='stopped', receipt_json='{"ending":"done"}'`;
      expect(yield* syncTitle("Acme: Vitest snapshots dropped at 2 MiB cap", "ai")).toBe("synced");
      expect(task.title).toBe("Acme: Vitest snapshots dropped at 2 MiB cap");
      expect(edits).toEqual([
        {
          auth: "Bearer operator",
          body: {
            expected_revision: 7,
            title: "Acme: Vitest snapshots dropped at 2 MiB cap",
          },
        },
      ]);

      task.state = "trashed";
      expect(yield* syncTitle("Should not touch trashed", "manual")).toBe("terminal");
      expect(edits).toHaveLength(1);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([
  {
    name: "one revision conflict on non-title metadata",
    source: "ai" as const,
    state: "active",
    receipt: null as string | null,
    taskState: "running",
    workerOwns: true,
    conflicts: 1,
    writers: ["worker", "worker"],
  },
  {
    name: "a manual rename when the worker lost ownership",
    source: "manual" as const,
    state: "active",
    receipt: null as string | null,
    taskState: "running",
    workerOwns: false,
    conflicts: 0,
    writers: ["worker", "operator"],
  },
  {
    name: "a legitimately ended turn on a waiting_human task",
    source: "ai" as const,
    state: "stopped",
    receipt: '{"ending":"needs_human"}',
    taskState: "waiting_human",
    workerOwns: true,
    conflicts: 0,
    writers: ["operator"],
  },
])(
  "syncs an emergency title past $name",
  ({ source, state, receipt, taskState, workerOwns, conflicts, writers }) =>
    Effect.gen(function* () {
      const { sql, task, control, edits, syncTitle } = yield* makeSyncHarness();
      task.state = taskState;
      Object.assign(control, { workerOwns, conflicts });
      yield* sql`UPDATE factory_leases SET state=${state}, receipt_json=${receipt}`;
      expect(yield* syncTitle("Acme: Uploads failing", source)).toBe("synced");
      expect(task.title).toBe("Acme: Uploads failing");
      expect(edits.map(({ auth }) => auth)).toEqual(writers.map((writer) => `Bearer ${writer}`));
      expect(edits.at(-1)?.body.lease_id).toBe(writers.at(-1) === "worker" ? "lease" : undefined);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([
  {
    name: "a concurrent Factory title edit during 409 retry",
    setup: ({
      control,
    }: {
      control: { conflicts: number; concurrentFactoryTitle: string | null };
    }) =>
      Effect.sync(() => {
        control.conflicts = 1;
        control.concurrentFactoryTitle = "Operator edited title";
      }),
    expectedResult: "skipped" as const,
    expectedTitle: "Operator edited title",
    expectedWriters: ["Bearer worker"],
  },
  {
    name: "an external Factory title edit made before a 503 retry",
    setup: ({ task }: { task: { title: string } }) =>
      Effect.sync(() => {
        task.title = "Operator edited before retry";
      }),
    expectedResult: "skipped" as const,
    expectedTitle: "Operator edited before retry",
    expectedWriters: [] as string[],
  },
  {
    name: "worker ownership loss while task is still running",
    setup: ({ control }: { control: { workerOwns: boolean } }) =>
      Effect.sync(() => {
        control.workerOwns = false;
      }),
    expectedResult: "skipped" as const,
    expectedTitle: "Alert text",
    expectedWriters: ["Bearer worker"],
  },
  {
    name: "a revoked local lease",
    setup: ({ sql }: { sql: SqlClient.SqlClient }) =>
      sql`UPDATE factory_leases SET state='revoked'`.pipe(Effect.asVoid),
    expectedResult: "stale" as const,
    expectedTitle: "Alert text",
    expectedWriters: [] as string[],
  },
  {
    name: "a revoked lease drained to stopped without a turn receipt even if Factory recorded needs_human",
    setup: ({
      sql,
      task,
    }: {
      sql: SqlClient.SqlClient;
      task: {
        state: string;
        turns?: Array<{ id: string; turn_seq: number; role: string; ending?: string | null }>;
      };
    }) =>
      sql`UPDATE factory_leases SET state='stopped', receipt_json=NULL`.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            task.state = "waiting_human";
            task.turns = [{ id: "turn-1", turn_seq: 1, role: "emergency", ending: "needs_human" }];
          }),
        ),
        Effect.asVoid,
      ),
    expectedResult: "skipped" as const,
    expectedTitle: "Alert text",
    expectedWriters: [] as string[],
  },
  {
    name: "a thread rebound to a replacement lease with a newer Factory title",
    setup: ({ sql, task }: { sql: SqlClient.SqlClient; task: { title: string } }) =>
      sql`UPDATE factory_leases SET lease_id='lease-2', fencing_token=18,
        lease_json=${JSON.stringify({
          lease_id: "lease-2",
          fencing_token: 18,
          disallowed_tools: [],
          turn: { id: "turn-2", task_id: "job", turn_seq: 2, role: "emergency" },
          task: { id: "job", title: "Newer operator title" },
        })} WHERE thread_id='incident'`.pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            task.title = "Newer operator title";
          }),
        ),
        Effect.asVoid,
      ),
    expectedResult: "stale" as const,
    expectedTitle: "Newer operator title",
    expectedWriters: [] as string[],
  },
  {
    name: "a superseded active turn on Factory",
    setup: ({
      task,
    }: {
      task: { active_agent?: { turn_id?: string; thread_id?: string } | null };
    }) =>
      Effect.sync(() => {
        task.active_agent = { turn_id: "turn-2", thread_id: "other-thread" };
      }),
    expectedResult: "skipped" as const,
    expectedTitle: "Alert text",
    expectedWriters: [] as string[],
  },
])("blocks stale AI writes on $name", ({ setup, expectedResult, expectedTitle, expectedWriters }) =>
  Effect.gen(function* () {
    const harness = yield* makeSyncHarness();
    yield* setup(harness);
    expect(yield* harness.syncTitle("AI title", "ai", "Alert text", "lease")).toBe(expectedResult);
    expect(harness.task.title).toBe(expectedTitle);
    expect(harness.edits.map(({ auth }) => auth)).toEqual(expectedWriters);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "replays pending emergency title sync across restart and spans reconciliation cycles",
  () =>
    Effect.gen(function* () {
      const { factory, task, sql, sync, threadId, setTitle } = yield* makeSyncHarness();
      const outbox = yield* EffectOutbox.EffectOutboxV2;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2.use(Effect.succeed).pipe(
        Effect.provide(
          EffectWorker.layerWithOptions({ workerId: "restart-test" }).pipe(
            Layer.provide(
              Layer.merge(
                Layer.succeed(EffectOutbox.EffectOutboxV2, outbox),
                Layer.succeed(
                  EffectWorker.OrchestrationEffectExecutorV2,
                  EffectWorker.OrchestrationEffectExecutorV2.of({
                    execute: (effect) =>
                      effect.request.type === "factory-emergency-title.sync"
                        ? sync
                            .syncEffect({
                              threadId: effect.threadId,
                              title: effect.request.title,
                              ...(effect.request.previousTitle === undefined
                                ? {}
                                : { previousTitle: effect.request.previousTitle }),
                              source: effect.request.source,
                            })
                            .pipe(
                              Effect.asVoid,
                              Effect.mapError(
                                (cause) =>
                                  new EffectWorker.OrchestrationEffectExecutionError({
                                    effectId: effect.id,
                                    effectType: effect.request.type,
                                    cause,
                                  }),
                              ),
                            )
                        : Effect.void,
                  }),
                ),
              ),
            ),
          ),
        ),
      );
      yield* setTitle("Acme: Restart recovered title");
      const commandId = CommandId.make("cmd:restart-title");
      const effectId = `effect:${commandId}:factory-emergency-title.sync`;
      yield* outbox.enqueue([
        {
          id: effectId,
          commandId,
          threadId,
          request: {
            type: "factory-emergency-title.sync",
            title: "Acme: Restart recovered title",
            previousTitle: "Alert text",
            source: "ai",
          },
        },
      ]);
      // Simulate a server crash mid-delivery and recovery on restart before reconciliation finishes.
      yield* sql`UPDATE orchestration_v2_effect_outbox SET status='running' WHERE effect_id=${effectId}`;
      const recovered = yield* outbox.reconcileAfterProcessLoss();
      expect(recovered.requeued).toBe(1);
      factory.disconnect();

      const beforeMs = DateTime.toEpochMillis(yield* DateTime.now);
      expect(yield* worker.runOnce({ lane: "titles" })).toBe(true);
      const nextRetry = yield* worker.nextClaimableAt({ lane: "titles" });
      expect(Option.isSome(nextRetry)).toBe(true);
      expect(
        DateTime.toEpochMillis(Option.getOrThrow(nextRetry)) - beforeMs,
      ).toBeGreaterThanOrEqual(2_000);
      expect(task.title).toBe("Alert text");

      // Once reconciliation completes and backoff elapses, the outbox delivers the title.
      yield* factory.reconcile();
      yield* TestClock.adjust("2 seconds");
      expect(yield* worker.runOnce({ lane: "titles" })).toBe(true);
      expect(task.title).toBe("Acme: Restart recovered title");
    }).pipe(Effect.provide(EffectOutbox.layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);

it.effect("handles operator inspect fallback, terminal 422, and pre-reconcile 503 retry", () =>
  Effect.gen(function* () {
    const { factory, task, control, edits, sync, threadId, setTitle, syncTitle } =
      yield* makeSyncHarness();
    control.workerInspectStatus = 403;
    expect(yield* syncTitle("Acme: Uploads failing", "ai")).toBe("synced");
    expect(task.title).toBe("Acme: Uploads failing");

    // 422 from Factory is treated as terminal without failing the outbox.
    control.workerInspectStatus = 200;
    control.patchStatus = 422;
    expect(yield* syncTitle("Terminal update", "manual")).toBe("terminal");

    // Superseded local title aborts without patching Factory.
    control.patchStatus = 200;
    edits.length = 0;
    yield* setTitle("Newer local title");
    expect(yield* sync.syncEffect({ threadId, title: "Older local title", source: "ai" })).toBe(
      "stale",
    );
    expect(edits).toEqual([]);

    // Active lease before restart reconciliation fails with 503 so EffectWorker retries.
    factory.disconnect();
    const exit = yield* Effect.exit(
      syncTitle("Pending after restart", "ai", "Acme: Uploads failing"),
    );
    expect(exit._tag).toBe("Failure");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([
  { name: "ordinary Factory threads", role: "execute", isEmergency: false },
  { name: "review threads on emergency tasks", role: "review", isEmergency: true },
])("never syncs titles of $name", ({ role, isEmergency }) =>
  Effect.gen(function* () {
    const { edits, syncTitle } = yield* makeSyncHarness({ role, isEmergency });
    expect(yield* syncTitle("Renamed task", "manual")).toBe("skipped");
    expect(edits).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
