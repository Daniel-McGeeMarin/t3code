import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import * as WorkflowSource from "./WorkflowSource.ts";
import { deadline, environmentId, successfulProcess, thread } from "./factory.testkit.ts";

function harness(loseFirstReceipt = false) {
  const todos = new Map<string, string>();
  const requests: object[] = [];
  const commands: string[] = [];
  const finished: string[] = [];
  const worker = FactoryWorker.makeWithDispatch((cmd) => {
    commands.push(cmd.commandId);
    return Effect.succeed({ sequence: commands.length, storedEvents: [] });
  }, environmentId).pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: ({ command, args, stdin }) => {
        if (command === "git") return Effect.succeed({ ...successfulProcess, stdout: " M file" });
        if (command === "hub") {
          expect(args.slice(0, 2)).toEqual(["todos", "done"]);
          const id = args[2]!;
          finished.push(id);
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({ ok: true, todo: { id, status: "done", owner: "dan" } }),
          });
        }
        const data = JSON.parse(stdin!) as { source_key: string };
        requests.push(data);
        const id = todos.get(data.source_key) ?? "todo-" + todos.size;
        todos.set(data.source_key, id);
        if (loseFirstReceipt && requests.length === 1)
          return Effect.succeed({ ...successfulProcess, code: ChildProcessSpawner.ExitCode(1) });
        return Effect.succeed({
          ...successfulProcess,
          stdout: JSON.stringify({
            ok: true,
            todo: { id, source_key: data.source_key, status: "blocked", owner: "dan" },
          }),
        });
      },
    }),
  );
  return { worker, requests, commands, finished, todos };
}

const wait = {
  producerThreadId: "producer",
  name: "report",
  deadline,
  pinWant: true,
  predicate: { tests: true },
};
const delivered = { name: "report", ref: "thread:producer#L3", fields: { tests: true } };

it.effect("exports a settled open loop once, even if the server loses the first receipt", () =>
  Effect.gen(function* () {
    yield* thread("root");
    const sql = yield* SqlClient.SqlClient;
    const ledger = yield* ThreadLedger.make;
    yield* ledger.note("root", { kind: "open", text: "Follow up" });
    yield* ledger.note("root", { kind: "decision", text: "Ship" });
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"settledOverride":"settled","settledAt":"2099-01-01","worktreePath":"/repo"}'`;
    const test = harness(true);
    yield* (yield* test.worker).drain();
    const [pending] = yield* sql`SELECT * FROM factory_exports`;
    expect(pending).toMatchObject({
      source_key: expect.stringMatching(/^t3:open:/),
      todo_id: null,
    });
    const worker = yield* test.worker;
    yield* worker.drain();
    yield* worker.drain();
    const [row] = yield* sql<{
      receipt_json: string;
    }>`SELECT receipt_json FROM factory_settlements`;
    expect(JSON.parse(row!.receipt_json)).toMatchObject({
      decisions: 1,
      warning: "Uncommitted workspace changes",
    });
    expect(test.requests).toHaveLength(2);
    expect(test.requests[1]).toEqual(test.requests[0]);
    expect(test.requests[0]).toMatchObject({
      description: "thread:root#L1",
      t3_environment_id: environmentId,
    });
    expect(test.todos.size).toBe(1);
    expect(yield* sql`SELECT todo_id FROM factory_exports`).toEqual([{ todo_id: "todo-0" }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("recovers an unconfirmed todo even when its artifact arrived during the restart", () =>
  Effect.gen(function* () {
    yield* thread("consumer");
    yield* thread("producer");
    const ledger = yield* ThreadLedger.make;
    const test = harness(true);
    yield* ledger.register("consumer", wait);
    yield* (yield* test.worker).drain();
    expect(test.requests[0]).toMatchObject({
      source_key: expect.stringMatching(/^t3:await:/),
      blocking_contract: {
        owner: "thread:producer",
        continuation_ref: { t3_thread_id: "consumer" },
        unblock_condition: { kind: "artifact_predicate", predicate: { tests: true } },
      },
    });
    yield* ledger.publish("producer", delivered);
    const worker = yield* test.worker;
    yield* worker.drain();
    yield* worker.drain();
    expect(test.commands).toEqual([
      expect.stringMatching(/^factory:park:/),
      expect.stringMatching(/^factory:delivery:/),
    ]);
    expect(test.todos.size).toBe(1);
    expect(test.finished).toEqual(["todo-0"]);
    expect(yield* ledger.register("consumer", wait)).toMatchObject({ parked: false });
    expect(
      yield* Effect.flip(ledger.register("consumer", { ...wait, predicate: { tests: false } })),
    ).toBeInstanceOf(ThreadLedger.FactoryError);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("reports a breach once, keeps the todo open, and wakes separately on late delivery", () =>
  Effect.gen(function* () {
    yield* thread("consumer");
    yield* thread("producer");
    const sql = yield* SqlClient.SqlClient;
    const ledger = yield* ThreadLedger.make;
    const test = harness();
    const worker = yield* test.worker;
    yield* ledger.register("consumer", { ...wait, deadline: "1970-01-01T00:01:00.000Z" });
    yield* worker.drain();
    yield* TestClock.adjust("2 minutes");
    yield* worker.drain();
    yield* worker.drain();
    expect(test.finished).toEqual([]);
    expect(test.requests).toHaveLength(1);
    expect((yield* WorkflowSource.local).rows).toMatchObject([
      { lane: "waiting", kind: "deadline" },
    ]);
    expect((yield* sql`SELECT * FROM factory_awaits`)[0]).toMatchObject({
      breached_at: expect.any(String),
      done_at: null,
      artifact_id: null,
    });
    yield* ledger.publish("producer", delivered);
    yield* worker.drain();
    yield* worker.drain();
    expect(test.commands.map((id) => id.split(":")[1])).toEqual(["park", "breach", "delivery"]);
    expect(test.finished).toEqual(["todo-0"]);
    expect((yield* WorkflowSource.local).rows).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
