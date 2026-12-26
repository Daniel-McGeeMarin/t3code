import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import { HttpServerResponse } from "effect/http";
import * as Authority from "./FactoryAuthority.ts";
import { FactoryClient } from "./FactoryClient.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import * as ThreadStages from "./ThreadStages.ts";
import { serveFactory, environmentId, successfulProcess, thread, time } from "./factory.testkit.ts";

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
