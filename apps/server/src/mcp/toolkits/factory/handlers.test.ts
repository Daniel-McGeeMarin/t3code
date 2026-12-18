import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerResponse } from "effect/http";
import * as Authority from "../../../factory/FactoryAuthority.ts";
import { FactoryClient } from "../../../factory/FactoryClient.ts";
import { McpSchema, McpServer } from "effect/ai";
import { ServerEnvironmentIdentity } from "../../../environment/ServerEnvironment.ts";
import {
  environmentId,
  serveFactory,
  successfulProcess,
  thread,
  threadLaunchLayer,
} from "../../../factory/factory.testkit.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import { ProcessRunner } from "../../../processRunner.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { OrchestratorCommandRejectedError } from "../../../orchestration-v2/Orchestrator.ts";
import { makeLiveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as FactoryHandlers from "./handlers.ts";
import { FactoryToolkit } from "./tools.ts";

const caller = ThreadId.make("caller");
const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "factory", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "factory", version: "1" },
  },
  getClient: Effect.die("unused"),
});

const harness = (rejectSettlement = false) => {
  const writes: Array<{ path: string; body: unknown }> = [];
  const settlements: unknown[] = [];
  const promotions: ThreadId[] = [];
  const tasks = new Map<string, Record<string, unknown>>();
  for (const id of ["first", "middle", "last", "next", "personal", "blocked"]) {
    tasks.set(id, {
      id,
      title: id,
      status: "ready",
      domain: id === "personal" ? "personal" : "factory",
      owner: "owner",
      kind: "task",
      revision: 2,
      ...(id === "middle" ? { t3_thread_id: caller, t3_environment_id: environmentId } : {}),
    });
  }
  const runner = Layer.succeed(ProcessRunner, {
    run: ({ args, stdin }) =>
      Effect.sync(() => {
        const respond = (data: object, code = 0) => ({
          ...successfulProcess,
          code: ChildProcessSpawner.ExitCode(code),
          stdout: JSON.stringify({ ok: true, ...data }),
        });
        if (args[5] === "/api/dag/board?summary=1") return respond({ owner: "owner" });
        if (args[3] !== "hub") return respond({});
        const method = args[4],
          path = args[5]!;
        if (path.startsWith("/search?")) return respond({}, 66);
        if (path.startsWith("/by-thread?")) return respond({ todos: [...tasks.values()] });
        if (path.startsWith("/graph?")) return respond({ nodes: [...tasks.values()], edges: [] });
        const id = path.split("/")[1] || "new";
        const current = tasks.get(id);
        if (method === "GET") return respond({ todo: current });
        const body = JSON.parse(String(stdin));
        writes.push({ path, body });
        if (path === "/blocked/done") return respond({ code: "blocked" }, 75);
        const todo = {
          ...current,
          id,
          ...(method === "PATCH" || !path ? body : {}),
          ...(!path ? { status: "ready" } : {}),
          ...(path.endsWith("/threads") ? { t3_threads: [body] } : {}),
          ...(path.endsWith("/report") ? { report_ref: "saved" } : {}),
          ...(path.endsWith("/done") ? { status: "done" } : {}),
        };
        tasks.set(id, todo);
        return respond({ todo });
      }),
  });
  const layer = Layer.merge(
    McpHttpServer.toolkitRegistration(FactoryToolkit, FactoryHandlers.layer),
    McpHttpServer.layerToolSearch,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(
      Layer.mergeAll(
        makeLiveThreadsLayer({
          promoteToFactory: (id) =>
            Effect.sync(() => {
              promotions.push(id);
            }),
          settleThread: (input) =>
            Effect.gen(function* () {
              settlements.push(input);
              if (rejectSettlement)
                return yield* new OrchestratorCommandRejectedError({
                  commandId: input.commandId,
                  commandType: "thread.settle",
                });
              return { settlesWhenTurnEnds: true } as const;
            }),
        }),
        runner,
        FileSystem.layerNoop({}),
        Path.layer,
        Sqlite.layerMemory,
        ServerSettingsService.layerTest(),
        Workflows.layerDisabled,
        threadLaunchLayer(() => Effect.die("Unexpected launch")),
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
    ),
  );
  const call = (name: string, input: Record<string, unknown>) =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      return yield* server.callTool({ name, arguments: input }).pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId,
          thread: {
            threadId: caller,
            providerSessionId: "session",
            providerInstanceId: ProviderInstanceId.make("codex"),
          },
          requestNamespace: "session",
          client: undefined,
          issuedAt: 0,
          capabilities: new Set(["orchestration" as const]),
        }),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    });
  const lineup = (action: string, params: object = {}) =>
    call("t3_factory_lineup", { action, ...params });
  const task = (action: string, params: object = {}) =>
    call("t3_factory_task", { action, ...params });
  return { layer, writes, lineup, task, call, tasks, settlements, promotions };
};

it.effect("rejects related and foreign links before reporting, completing or settling", () => {
  const { layer, tasks, task, writes, settlements } = harness();
  return Effect.gen(function* () {
    const current = tasks.get("middle")!;
    current.t3_thread_id = caller;
    current.t3_threads = [{ thread_id: caller, environment_id: environmentId, role: "related" }];
    expect((yield* task("complete")).isError).toBe(true);
    expect((yield* task("complete", { taskId: "middle", reportBody: "Proof" })).isError).toBe(true);
    current.t3_thread_id = caller;
    current.t3_threads = [];
    current.t3_environment_id = "another";
    expect((yield* task("complete")).isError).toBe(true);
    expect(writes).toEqual([]);
    expect(settlements).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect("completes the caller’s linked task and settles without a lineup service", () => {
  const { layer, task, writes, tasks, settlements } = harness();
  return Effect.gen(function* () {
    expect(
      (yield* task("already_fixed", { taskId: "middle", prNumber: 7, summary: "Verified" }))
        .isError,
    ).toBe(true);
    expect(
      (yield* task("close_no_change", { summary: "Verified on the default branch." })).isError,
    ).toBe(true);
    expect((yield* task("complete", { taskId: "blocked" })).isError).toBe(true);
    expect(settlements).toEqual([]);
    expect(
      (yield* task("complete", { summary: "Verified", reportBody: "Checks passed." }))
        .structuredContent,
    ).toMatchObject({
      taskId: "middle",
      status: "done",
    });
    expect(writes.at(-1)?.body).toMatchObject({
      thread_id: caller,
      environment_id: environmentId,
    });
    expect(writes.slice(-2).map(({ path }) => path)).toEqual(["/middle/report", "/middle/done"]);
    expect(settlements).toMatchObject([{ threadId: caller, byOwnAgent: true }]);
    tasks.delete("middle");
    expect((yield* task("complete")).isError).toBe(true);
  }).pipe(Effect.provide(layer));
});

it.effect.each(["already_fixed", "close_no_change"] as const)(
  "settles a leased task through %s and retries only settlement",
  (action) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const prUrl = "https://example.test/org/repo/pull/7";
      const mergedSha = "c".repeat(40);
      let posts = 0;
      const url = yield* serveFactory((request) => {
        const send = HttpServerResponse.jsonUnsafe;
        if (request.url?.endsWith("/reconcile"))
          return send({ leases: [], ownership_uncertain: false, draining: false });
        if (request.method === "POST" && request.url === "/v1/tasks/example/close-no-change") {
          posts++;
          return send({ task: { id: "example", state: "done", done: { outcome: "closed" } } });
        }
        if (request.method === "POST" && request.url === "/v1/tasks/example/already-fixed") {
          posts++;
          return send({
            task: { id: "example", state: "done" },
            pr_number: 7,
            pr_url: prUrl,
            merged_sha: mergedSha,
          });
        }
        return HttpServerResponse.empty({ status: 404 });
      });
      const factory = yield* Authority.make(new FactoryClient(url, "worker"), environmentId);
      yield* factory.reconcile();
      yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES(${caller},${environmentId},'example','lease',1,1,'auto','work','active','{}')`;
      const input =
        action === "already_fixed"
          ? { prNumber: 7, summary: "Verified" }
          : { summary: "The regression test passes on the default branch." };
      const expected =
        action === "already_fixed"
          ? { ok: true, prNumber: 7, prUrl, mergedSha }
          : { ok: true, outcome: "closed" };
      for (const reject of [true, false]) {
        const { task, layer, settlements } = harness(reject);
        yield* Effect.gen(function* () {
          if (reject) {
            expect((yield* task(action, { summary: "Verified" })).isError).toBe(true);
            expect((yield* task(action, { ...input, taskId: "other" })).isError).toBe(true);
            expect(posts).toBe(0);
          }
          const response = yield* task(action, input);
          if (reject) expect(response.isError).toBe(true);
          else expect(response.structuredContent).toEqual(expected);
          expect(settlements).toMatchObject([
            { threadId: caller, byOwnAgent: true, commandId: "factory:shipped:lease" },
          ]);
          expect(posts).toBe(1);
        }).pipe(Effect.provide(layer), Effect.provideService(Authority.FactoryAuthority, factory));
      }
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("reports a failed settlement after confirmed completion", () => {
  const { layer, task, settlements } = harness(true);
  return Effect.gen(function* () {
    expect((yield* task("complete")).isError).toBe(true);
    expect(settlements).toHaveLength(1);
  }).pipe(Effect.provide(layer));
});

it.effect("finds native tools by roster, queue and task vocabulary", () => {
  const { layer, call } = harness();
  return Effect.gen(function* () {
    for (const [query, name] of [
      ["lineup roster queue", "t3_factory_lineup"],
      ["adopt complete subtasks", "t3_factory_task"],
    ]) {
      expect((yield* call("tool_search", { query })).structuredContent).toMatchObject({
        tools: expect.arrayContaining([expect.objectContaining({ name })]),
      });
    }
  }).pipe(Effect.provide(layer));
});

it.effect("rejects lineup reads and writes without Factory", () => {
  const { layer, lineup, writes } = harness();
  return Effect.gen(function* () {
    expect((yield* lineup("read")).isError).toBe(true);
    expect((yield* lineup("add", { taskId: "first" })).isError).toBe(true);
    expect(writes).toEqual([]);
  }).pipe(Effect.provide(layer));
});

it.effect("adopts, creates, filters, parks and reports through the Check-In graph actions", () => {
  const { layer, writes, task, tasks } = harness();
  return Effect.gen(function* () {
    expect(
      (yield* task("adopt_subtasks", { parentTaskId: "first", childTaskIds: ["middle", "last"] }))
        .structuredContent,
    ).toMatchObject({ childTaskIds: ["middle", "last"] });
    expect(writes).toEqual(
      ["middle", "last"].map((id) => ({
        path: "/" + id,
        body: { parent_todo_id: "first", expected_revision: 2 },
      })),
    );
    expect(
      (yield* task("create_subtask", {
        parentTaskId: "first",
        title: "Check the change",
        description: "Run tests",
        domain: "factory",
        mode: "ship",
        priority: "p1",
        project: "sample",
      })).structuredContent,
    ).toMatchObject({ taskId: "new" });
    expect(writes.at(-1)).toMatchObject({
      path: "",
      body: {
        parent_todo_id: "first",
        domain: "factory",
        mode: "ship",
        priority: "p1",
        project: "sample",
      },
    });
    yield* task("park", { taskId: "last" });
    expect(
      (yield* task("list", { domain: "factory", status: "ready", parentTaskId: "first" }))
        .structuredContent,
    ).toMatchObject({ tasks: [{ taskId: "middle" }, { taskId: "new" }] });
    expect((yield* task("list", { domain: "personal" })).structuredContent).toMatchObject({
      tasks: [{ taskId: "personal" }],
    });
    expect(
      (yield* task("list", { parentTaskId: "first", includeParked: true })).structuredContent,
    ).toMatchObject({
      tasks: expect.arrayContaining([
        expect.objectContaining({ taskId: "last", triageState: "parked" }),
      ]),
    });
    yield* task("unpark", { taskId: "last" });
    tasks.get("new")!.t3_thread_id = caller;
    yield* task("complete", { taskId: "new", summary: "Passed", reportBody: "All checks passed." });
    expect(writes.slice(-3)).toMatchObject([
      { path: "/last", body: { triage_state: "placed" } },
      { path: "/new/report", body: { summary: "Passed", body: "All checks passed." } },
      { path: "/new/done", body: { completion_note: "Passed" } },
    ]);
    expect((yield* task("list", { status: "done" })).structuredContent).toMatchObject({
      tasks: [{ taskId: "new" }],
    });
  }).pipe(Effect.provide(layer));
});

it.effect("rejects unavailable seats before linking and promotes only Factory threads", () => {
  const { layer, task, writes, promotions } = harness();
  return Effect.gen(function* () {
    yield* thread(caller, false);
    yield* thread("other", false);
    expect((yield* task("link", { taskId: "next", addToLineup: true })).isError).toBe(true);
    expect(writes).toEqual([]);
    expect((yield* task("link", { taskId: "next" })).structuredContent).toMatchObject({
      threadId: caller,
      environmentId,
    });
    yield* task("link", { taskId: "personal", threadId: "other" });
    expect(writes[0]).toMatchObject({
      path: "/next/threads",
      body: { thread_id: caller, environment_id: environmentId },
    });
    expect(promotions).toEqual([caller]);
  }).pipe(Effect.provide(layer));
});
