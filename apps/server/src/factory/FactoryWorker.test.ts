import { expect, it } from "@effect/vitest";
import { EventId, RunId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import { HttpServerResponse } from "effect/http";
import * as Authority from "./FactoryAuthority.ts";
import { FactoryClient } from "./FactoryClient.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import * as ThreadStages from "./ThreadStages.ts";
import * as WorkflowSource from "./WorkflowSource.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import {
  deadline,
  serveFactory,
  environmentId,
  successfulProcess,
  thread,
  time,
  projectEvent,
} from "./factory.testkit.ts";

function harness(loseFirstReceipt = false) {
  const todos = new Map<string, string>();
  const requests: object[] = [];
  const commands: string[] = [];
  const dispatched: Array<{ threadId: string; text: string; commandId: string }> = [];
  const existing: Array<Record<string, unknown>> = [];
  const tags: object[] = [];
  let lookups = 0;
  let failPatch = false;
  const finished: string[] = [];
  const worker = FactoryWorker.makeWithDispatch((cmd) => {
    commands.push(cmd.commandId);
    if (cmd.type === "message.dispatch") {
      dispatched.push({ threadId: cmd.threadId, text: cmd.text, commandId: cmd.commandId });
    }
    return Effect.succeed({ sequence: commands.length, storedEvents: [] });
  }, environmentId).pipe(
    Effect.provideService(ProcessRunner.ProcessRunner, {
      run: ({ command, args, stdin }) => {
        if (command === "git") return Effect.succeed({ ...successfulProcess, stdout: " M file" });
        if (args[5] === "/api/dag/board?summary=1")
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({ ok: true, owner: "alice" }),
          });
        if (command === "hub") {
          expect(args.slice(0, 2)).toEqual(["todos", "done"]);
          const id = args[2]!;
          finished.push(id);
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({ ok: true, todo: { id, status: "done", owner: "alice" } }),
          });
        }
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
        if (args[4] === "GET") {
          lookups++;
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({ ok: true, todos: existing }),
          });
        }
        if (args[5]?.endsWith("/done")) {
          const id = args[5].split("/")[1]!;
          expect(JSON.parse(stdin!)).toEqual({
            expected_revision: 3,
            notify_requester: false,
            thread_id: "ship",
            environment_id: environmentId,
          });
          finished.push(id);
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({ ok: true, todo: { id, status: "done", owner: "alice" } }),
          });
        }
        if (args[4] === "PATCH") {
          const patch = JSON.parse(stdin!);
          requests.push({ path: args[5], ...patch });
          if (failPatch)
            return Effect.succeed({ ...successfulProcess, code: ChildProcessSpawner.ExitCode(1) });
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({
              ok: true,
              todo: { id: "original", owner: "alice", status: "active" },
            }),
          });
        }
        const data = JSON.parse(stdin!) as { source_key: string };
        if (args[5]?.endsWith("/threads")) {
          tags.push(data);
          return Effect.succeed({
            ...successfulProcess,
            stdout: JSON.stringify({
              ok: true,
              todo: { id: "todo-0", owner: "alice", status: "ready" },
            }),
          });
        }
        requests.push(data);
        const id = todos.get(data.source_key) ?? "todo-" + todos.size;
        todos.set(data.source_key, id);
        if (loseFirstReceipt && requests.length === 1)
          return Effect.succeed({ ...successfulProcess, code: ChildProcessSpawner.ExitCode(1) });
        return Effect.succeed({
          ...successfulProcess,
          stdout: JSON.stringify({
            ok: true,
            todo: { id, source_key: data.source_key, status: "blocked", owner: "alice" },
          }),
        });
      },
    }),
  );
  return {
    worker,
    requests,
    commands,
    dispatched,
    finished,
    todos,
    tags,
    existing,
    set failPatch(value: boolean) {
      failPatch = value;
    },
    get lookups() {
      return lookups;
    },
  };
}

const manual = (id: string, duration = 120_000, extra = {}) =>
  Effect.gen(function* () {
    const { threadId } = yield* thread(id);
    const sql = yield* SqlClient.SqlClient;
    const payload = JSON.stringify({ createdBy: "user", creationSource: "web", ...extra });
    yield* sql`UPDATE orchestration_v2_projection_threads SET title='  Plan   work ',payload_json=${payload} WHERE thread_id=${id}`;
    const add = (
      suffix: string,
      fields = {},
    ) => sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json)
      VALUES(${id + suffix},${id},${id},'user',0,${time},${time},${JSON.stringify({ text: "Test\nthis", createdBy: "user", ...fields })})`;
    yield* add("first");
    return {
      add,
      run: {
        threadId,
        id: RunId.make(id),
        startedAt: DateTime.makeUnsafe(0),
        completedAt: DateTime.makeUnsafe(duration),
      },
    };
  });

it.effect("enrolls manual work with a stable Factory identity and no legacy writes", () =>
  Effect.gen(function* () {
    const test = harness();
    const received: object[] = [];
    const url = yield* serveFactory((req, text) => {
      received.push({ path: req.url, ...JSON.parse(text) });
      return HttpServerResponse.jsonUnsafe({ ...JSON.parse(text), id: "new" });
    });
    const client = new FactoryClient(url, "operator");
    const authority = yield* Authority.make(client, environmentId, 1, environmentId, client);
    const worker = yield* test.worker.pipe(
      Effect.provideService(Authority.FactoryAuthority, authority),
    );
    yield* worker.enroll((yield* manual("manual", 150_000)).run);
    expect(received).toMatchObject([
      { path: "/v1/tasks", source_kind: "t3.thread:" + environmentId, source_key: "manual" },
    ]);
    expect(test.requests).toEqual([]);
    expect(test.tags).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "enrolls a tagged first message before completion without duplicating its later run",
  () =>
    Effect.gen(function* () {
      const test = harness();
      const worker = yield* test.worker;
      const { run } = yield* manual("quick", 200, {
        creationSource: "mobile",
        tags: ["other", "errand"],
      });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE orchestration_v2_projection_threads SET title='New thread' WHERE thread_id=${run.threadId}`;
      const stages = yield* ThreadStages.make;
      expect(yield* stages.instructions(run.threadId)).toContain('stage="working"');
      yield* worker.enroll({ threadId: run.threadId });
      expect(yield* stages.instructions(run.threadId)).toContain('stage="working"');
      expect(yield* stages.instructions(run.threadId)).toContain(
        't3_factory_task(action:"complete", summary:',
      );
      expect(test.requests[0]).not.toHaveProperty("landmark");
      expect(test.requests).toMatchObject([
        {
          kind: "errand",
          priority: "p2",
          triage_state: "intake",
          source_key: "t3-thread:quick",
          description: "Test\nthis",
          t3_thread_id: "quick",
          t3_environment_id: environmentId,
        },
      ]);
      yield* worker.enroll(run);
      yield* worker.enroll(
        (yield* manual("child", 10, { tags: ["errand"], lineage: { parentThreadId: "top" } })).run,
      );
      expect(test.lookups).toBe(1);
      expect(test.tags).toMatchObject([{ thread_id: "quick", role: "primary" }]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("admits real work once, ignoring a short Q&A and synthetic messages", () =>
  Effect.gen(function* () {
    const test = harness();
    const worker = yield* test.worker;
    const { run, add } = yield* manual("chat");
    yield* add("bot", { createdBy: "agent" });
    yield* add("scheduled", { scheduledTaskId: "timer" });
    yield* worker.enroll(run);
    expect(test.lookups).toBe(0);
    yield* add("second");
    yield* Effect.all([worker.enroll(run), worker.enroll(run)], { concurrency: 2 });
    yield* worker.enroll(run);
    expect(yield* (yield* ThreadStages.make).instructions(run.threadId)).toContain(
      'stage="working"',
    );
    expect(test.lookups).toBe(1);
    expect(test.requests).toMatchObject([
      {
        owner: "alice",
        source_key: "t3-thread:chat",
        title: "Plan work",
        landmark: "Plan work",
        description: "Test\nthis\nLatest turn completed.",
        t3_thread_id: "chat",
        t3_environment_id: environmentId,
        priority: "p2",
        triage_state: "intake",
        mode: "probe",
        kind: "task",
      },
    ]);
    expect(test.tags).toEqual([
      {
        thread_id: "chat",
        thread_title: "  Plan   work ",
        environment_id: environmentId,
        role: "primary",
        status: "ready",
      },
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "admits a single turn for an edit, subagent or duration over two minutes and excludes non-manual chats",
  () =>
    Effect.gen(function* () {
      const test = harness();
      const worker = yield* test.worker;
      const sql = yield* SqlClient.SqlClient;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
      VALUES('change','edit','edit',1,'file_change','completed',${time},'{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_subagents(subagent_id,thread_id,run_id,parent_node_id,provider,origin,status,updated_at,payload_json)
      VALUES('agent','parent','parent','root','codex','native','completed',${time},'{}')`;
      yield* worker.enroll((yield* manual("edit")).run);
      yield* worker.enroll((yield* manual("parent")).run);
      yield* worker.enroll((yield* manual("long", 120_001, { creationSource: "mobile" })).run);
      for (const [id, extra] of [
        ["workflow:job", {}],
        ["nested", { lineage: { parentThreadId: "parent" } }],
        ["remote", { delegatedFrom: { threadId: "parent" } }],
        ["agent", { createdBy: "agent" }],
        ["archived", {}],
        ["deleted", {}],
      ] as const) {
        const { run } = yield* manual(id, 150_000, extra);
        if (id === "archived")
          yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at=${time} WHERE thread_id=${id}`;
        if (id === "deleted")
          yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at=${time} WHERE thread_id=${id}`;
        yield* worker.enroll(run);
      }
      expect(test.lookups).toBe(3);
      expect([...test.todos.keys()]).toEqual([
        "t3-thread:edit",
        "t3-thread:parent",
        "t3-thread:long",
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "recovers a lost receipt by source key and recognizes existing links across restarts",
  () =>
    Effect.gen(function* () {
      const test = harness(true);
      const { run } = yield* manual("lost", 150_000);
      yield* (yield* test.worker).enroll(run);
      expect(test.requests).toHaveLength(1);
      const todo = { id: "todo-0", title: "First", status: "done" };
      test.existing.push(
        { ...todo, source_key: "t3-thread:lost", t3_thread_id: "lost" },
        { ...todo, id: "other", t3_threads: [{ thread_id: "linked" }] },
        { ...todo, id: "legacy", t3_thread_id: "older" },
      );
      const worker = yield* test.worker;
      yield* worker.enroll(run);
      yield* worker.enroll((yield* manual("linked", 150_000)).run);
      yield* worker.enroll((yield* manual("older", 150_000)).run);
      expect(test.requests).toHaveLength(1);
      expect(test.tags).toEqual([
        {
          thread_id: "lost",
          thread_title: "  Plan   work ",
          environment_id: environmentId,
          role: "primary",
          status: "ready",
        },
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const updateThread = (id: string, title?: string) => {
  const threadId = ThreadId.make(id);
  const now = DateTime.makeUnsafe(deadline);
  return projectEvent({
    type: title ? "thread.metadata-updated" : "thread.settled",
    id: EventId.make("update:" + id),
    threadId,
    occurredAt: now,
    payload: {
      ...idleThreadProjection(liveThreadShell(threadId)).thread,
      worktreePath: "/repo",
      ...(title ? { title } : { settledOverride: "settled" as const, settledAt: now }),
    },
  });
};

const wait = {
  producerThreadId: "producer",
  name: "report",
  deadline,
  pinWant: true,
  predicate: { tests: true },
};
const delivered = { name: "report", ref: "thread:producer#L3", fields: { tests: true } };

it.effect("records open ledger notes in the settle receipt without creating Check-In todos", () =>
  Effect.gen(function* () {
    yield* thread("root");
    const sql = yield* SqlClient.SqlClient;
    const ledger = yield* ThreadLedger.make;
    yield* ledger.note("root", { kind: "open", text: "Follow up" });
    yield* ledger.note("root", { kind: "decision", text: "Ship" });
    yield* sql`INSERT INTO thread_alerts(thread_id,source,triggered_at) VALUES('root','agent',${time}),('root','liveness',${time})`;
    yield* updateThread("root");
    expect(yield* sql`SELECT source FROM thread_alerts`).toEqual([{ source: "liveness" }]);
    const test = harness(true);
    const worker = yield* test.worker;
    yield* worker.drain();
    yield* worker.drain();
    const [row] = yield* sql<{
      receipt_json: string;
    }>`SELECT receipt_json FROM factory_settlements`;
    expect(JSON.parse(row!.receipt_json)).toMatchObject({
      decisions: 1,
      open: ["thread:root#L1"],
      warning: "Uncommitted workspace changes",
    });
    expect(yield* sql`SELECT * FROM factory_exports`).toEqual([]);
    expect(test.requests).toHaveLength(0);
    expect(test.todos.size).toBe(0);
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

it.effect("drains previously queued shipments once and leaves ordinary settlements alone", () =>
  Effect.gen(function* () {
    const test = harness();
    const worker = yield* test.worker;
    const sql = yield* SqlClient.SqlClient;
    yield* thread("ship");
    yield* thread("normal");
    const task = {
      id: "release",
      owner: "alice",
      revision: 3,
      status: "ready",
      title: "Release",
      t3_thread_id: "ship",
      t3_environment_id: environmentId,
    };
    test.existing.push(
      task,
      { ...task, id: "other", owner: "teammate" },
      { ...task, id: "remote", t3_environment_id: "remote" },
      { ...task, id: "ordinary", t3_thread_id: "normal" },
      {
        ...task,
        id: "history",
        t3_thread_id: "new",
        t3_threads: [{ thread_id: "ship", role: "related" }],
      },
    );

    yield* sql`INSERT INTO thread_stages(thread_id,stage,updated_at) VALUES('ship','shipping',${time})`;
    yield* worker.drain();
    expect(test.finished).toEqual([]);
    yield* sql`INSERT INTO factory_settlements(thread_id,settled_at,finish_linked) VALUES('ship',${deadline},1)`;
    yield* updateThread("ship");
    yield* updateThread("normal");
    yield* worker.drain();
    yield* worker.drain();
    expect(test.finished).toEqual(["release"]);
    expect(yield* sql`SELECT 1 FROM thread_stages WHERE thread_id='ship'`).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("retains a pending rename until its primary task confirms the write", () =>
  Effect.gen(function* () {
    const test = harness();
    const worker = yield* test.worker;
    const sql = yield* SqlClient.SqlClient;
    yield* thread("primary");
    test.existing.push({
      id: "original",
      title: "Task",
      owner: "alice",
      status: "active",
      revision: 1,
      t3_thread_id: "primary",
      t3_environment_id: environmentId,
    });
    yield* updateThread("primary", "Updated chat title");
    test.failPatch = true;
    yield* worker.drain();
    expect(yield* sql`SELECT title FROM factory_pending_renames`).toEqual([
      { title: "Updated chat title" },
    ]);
    test.failPatch = false;
    yield* worker.drain();
    expect(test.requests).toHaveLength(1);
    yield* TestClock.adjust("10 seconds");
    yield* worker.drain();
    expect(yield* sql`SELECT title FROM factory_pending_renames`).toEqual([]);
    expect(test.requests).toHaveLength(2);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("coalesces real title changes, clips landmarks, and never echoes a Graph rename", () =>
  Effect.gen(function* () {
    const test = harness();
    const worker = yield* test.worker;
    yield* thread("primary");
    const task = {
      id: "original",
      title: "Name",
      status: "active",
      revision: 3,
      owner: "alice",
      t3_thread_id: "primary",
      t3_environment_id: environmentId,
      landmark: "Task name",
      thread_title: "Task name",
    };
    test.existing.push(
      task,
      { ...task, id: "other", owner: "other" },
      { ...task, id: "remote", t3_environment_id: "remote" },
      {
        ...task,
        id: "past",
        t3_thread_id: "new",
        t3_threads: [{ thread_id: "primary", role: "related" }],
      },
    );
    yield* updateThread("primary", "Task name");
    yield* worker.drain();
    expect(test.requests).toEqual([]);
    yield* updateThread("primary", "Other name");
    const title = "A long but descriptive task name for the release";
    yield* updateThread("primary", title);
    yield* worker.drain();
    yield* worker.drain();
    expect(test.requests).toEqual([
      {
        path: "/original",
        landmark: title.slice(0, 32).trim(),
        thread_title: title,
        expected_revision: 3,
      },
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "wakes only completed Factory waits and never reads legacy state on a service failure",
  () =>
    Effect.gen(function* () {
      const test = harness();
      const url = yield* serveFactory((req) =>
        req.url?.endsWith("/resolved")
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

it.effect("backs off failed deliveries and leaves subsequent rows eligible after the cap", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const test = harness();
    const worker = yield* test.worker;
    const task = { id: "original", title: "Task", owner: "alice", status: "active", revision: 1 };
    for (let i = 0; i < 51; i++) {
      const id = "work-" + String(i).padStart(2, "0");
      yield* thread(id);
      test.existing.push({ ...task, t3_thread_id: id, t3_environment_id: environmentId });
      yield* updateThread(id, "New title");
    }
    test.failPatch = true;
    yield* worker.drain();
    expect(test.requests).toHaveLength(50);
    test.failPatch = false;
    yield* worker.drain();
    expect(test.requests).toHaveLength(51);
    yield* sql`UPDATE factory_pending_renames SET attempts=7, next_attempt_at=''`;
    test.failPatch = true;
    yield* worker.drain();
    expect(
      yield* sql`SELECT count(*) n FROM factory_pending_renames WHERE dead_lettered_at IS NOT NULL`,
    ).toEqual([{ n: 50 }]);
    yield* TestClock.adjust("1 hour");
    yield* worker.drain();
    expect(test.requests).toHaveLength(101);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("never enrolls non-factory chats into Check-In or injects stage prompts", () =>
  Effect.gen(function* () {
    const test = harness();
    const worker = yield* test.worker;
    const { threadId } = yield* thread("normal-chat", false);
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE orchestration_v2_projection_threads SET title='Casual question', payload_json='{"createdBy":"user","creationSource":"web","tags":["errand"]}' WHERE thread_id=${threadId}`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json)
      VALUES('m1',${threadId},'r1','user',0,${time},${time},'{"text":"Hello","createdBy":"user"}')`;
    yield* worker.enroll({
      threadId,
      id: RunId.make("r1"),
      startedAt: DateTime.makeUnsafe(0),
      completedAt: DateTime.makeUnsafe(200_000),
    });
    expect(test.lookups).toBe(0);
    expect(test.requests).toEqual([]);
    expect(yield* (yield* ThreadStages.make).instructions(threadId)).toBe("");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
