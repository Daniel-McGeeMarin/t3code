import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerResponse } from "effect/http";
import { TurnEndInput } from "../../../factory/AgentTools.ts";
import * as Authority from "../../../factory/FactoryAuthority.ts";
import { FactoryClient } from "../../../factory/FactoryClient.ts";
import { digest } from "../../../factory/BoardProjection.ts";
import { McpSchema, McpServer } from "effect/ai";
import { ServerEnvironmentIdentity } from "../../../environment/ServerEnvironment.ts";
import {
  environmentId,
  successfulProcess,
  serveFactory,
  deadline,
  projectMessage,
  thread,
  threadLaunchLayer,
} from "../../../factory/factory.testkit.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import { ProcessRunner } from "../../../processRunner.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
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

const harness = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const requests: { path: string; auth: string | undefined; body: Record<string, unknown> }[] = [];
  const control = { owned: true };
  const url = yield* serveFactory((req, text) => {
    const body = JSON.parse(text || "{}");
    const path = req.url;
    requests.push({ path, auth: req.headers.authorization, body });
    const send = HttpServerResponse.jsonUnsafe;
    if (path.endsWith("/reconcile"))
      return send({ draining: false, ownership_uncertain: false, leases: [] });
    if (path.endsWith("/validate"))
      return send({ ownership: control.owned ? "owned" : "revoked", lease_expires_at: deadline });
    if (path.endsWith("/end"))
      return send({ task: { id: "job" }, turn_id: "current", ending: body.ending });
    if (path.startsWith("/v1/tasks?")) return send({ items: [{ id: "job" }], next_cursor: null });
    if (path.startsWith("/v1/tasks/job?"))
      return send({
        id: "job",
        revision: 7,
        active_agent: { thread_id: caller, environment_id: environmentId },
      });
    if (path.startsWith("/v1/tasks/idle?"))
      return send({ id: "idle", active_agent: null, inactive_reason: "sleeping" });
    if (path === "/v1/board") return send({ lineup: { task_ids: ["job"] } });
    if (path === "/v1/lineup") return send(body);
    return send({ id: "job", ok: true });
  });
  const factory = yield* Authority.make(
    new FactoryClient(url, "worker"),
    environmentId,
    1,
    "operator",
    new FactoryClient(url, "operator"),
  );
  yield* factory.reconcile();
  yield* thread(caller);
  const bind = (
    disallowed_tools: string[] = [],
  ) => sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
    VALUES(${caller},${environmentId},'job','lease',17,2,'auto','work/test','active',${JSON.stringify({ lease_id: "lease", fencing_token: 17, disallowed_tools, turn: { id: "current", task_id: "job" } })})`;
  const layer = Layer.merge(
    McpHttpServer.toolkitRegistration(FactoryToolkit, FactoryHandlers.layer),
    McpHttpServer.layerToolSearch,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(
      Layer.mergeAll(
        makeLiveThreadsLayer(),
        Layer.succeed(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }),
        Layer.succeed(Authority.FactoryAuthority, factory),
        Layer.succeed(SqlClient.SqlClient, sql),
        FileSystem.layerNoop({}),
        Path.layer,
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

  const invoke = (name: string, args: Record<string, unknown> = {}) =>
    call("t3_factory_" + name, args).pipe(Effect.provide(layer));
  return { invoke, requests, bind, control, sql };
});

it.effect("routes all task tools with typed inputs and caller-bound proof", () =>
  Effect.gen(function* () {
    const { invoke, requests, bind } = yield* harness;
    yield* bind();
    const proof = { lease_id: "lease", fencing_token: 17 };
    const list = yield* invoke("task_list", {
      q: "a b",
      repo: "org/repo",
      state: "running",
      emergency: false,
      limit: 3,
    });
    expect(list.structuredContent).toMatchObject({ items: [{ id: "job" }] });
    const query = new URLSearchParams(requests.at(-1)!.path.split("?")[1]);
    expect(Object.fromEntries(query)).toEqual({
      q: "a b",
      repo: "org/repo",
      state: "running",
      emergency: "false",
      limit: "3",
    });
    expect((yield* invoke("task_inspect", { taskId: "job" })).structuredContent).toMatchObject({
      active_agent: { thread_id: caller, environment_id: environmentId },
    });
    expect(requests.at(-1)?.path).toBe("/v1/tasks/job?detail=summary");
    expect(
      (yield* invoke("task_inspect", { taskId: "idle", detail: "full" })).structuredContent,
    ).toMatchObject({ active_agent: null, inactive_reason: "sleeping" });
    expect(requests.at(-1)?.path).toBe("/v1/tasks/idle?detail=full");
    const wait_for = {
      target: "merged",
      after_wait_items: ["verify"],
      deadline_hours: 3,
      after_wait_role: "review",
    };
    yield* invoke("task_edit", {
      taskId: "job",
      brief: "Repair",
      auto_start: false,
      wait_for,
      emergency_phase: "non_fire",
    });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job",
      auth: "Bearer worker",
      body: {
        ...proof,
        brief: "Repair",
        expected_revision: 7,
        auto_start: false,
        wait_for,
        emergency_phase: "non_fire",
      },
    });
    yield* invoke("task_wake", { taskId: "job", message: "resume" });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job/wake",
      body: { message: "resume" },
    });
    yield* invoke("task_intervene", {
      taskId: "job",
      action: "evict_mq",
      reason: "blocked",
      brief: "retry",
    });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job/intervene",
      body: { ...proof, action: "evict_mq", reason: "blocked", brief: "retry" },
    });
    yield* invoke("task_create", {
      title: "Task",
      brief: "Repair",
      starterTurn: "plan",
      autoStart: false,
      dependsOn: ["first"],
      waitFor: {
        target: "merged",
        deadlineHours: 3,
        afterWaitItems: ["verify"],
        afterWaitRole: "review",
      },
      provenance: { source: "manual" },
    });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks",
      auth: "Bearer operator",
      body: {
        title: "Task",
        brief: "Repair",
        starter_turn: "plan",
        auto_start: false,
        depends_on: ["first"],
        wait_for,
        provenance: { source: "manual" },
      },
    });
    yield* invoke("alarm", { action: "snooze", minutes: 2, reason: "investigating" });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job/alarm",
      body: { action: "snooze", minutes: 2, reason: "investigating" },
    });
    const override = { reason: "repair", actions: [{ action: "retry" }] };
    yield* invoke("founder_override", override);
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/founder-overrides",
      body: {
        ...override,
        ...proof,
        approved: false,
        requested_by_task_id: "job",
        requested_by_thread_id: caller,
      },
    });
    expect((yield* invoke("founder_override", { ...override, approved: true })).isError).toBe(true);
    expect((yield* invoke("lineup", { action: "remove" })).structuredContent).toMatchObject({
      factoryRoster: { locked: [] },
    });
    expect(requests.at(-1)).toMatchObject({ path: "/v1/lineup", body: { task_ids: [] } });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it("requires a PR reference for ship and a nonempty list of task IDs for wait", () => {
  const accepts = Schema.is(TurnEndInput);
  expect(accepts({ ending: "ship", intent_id: "delivery" })).toBe(false);
  expect(accepts({ ending: "ship", pr_number: 0 })).toBe(false);
  expect(accepts({ ending: "wait" })).toBe(false);
  expect(accepts({ ending: "wait", wait_on_tasks: [] })).toBe(false);
  expect(accepts({ ending: "wait", wait_on_tasks: [{ taskId: "first", step: "merge" }] })).toBe(
    false,
  );
});

it.effect.each([
  { ending: "done", outcome: "completed", evidence: ["verified"] },
  {
    ending: "ship",
    pr_url: "https://example.test/pull/7",
    pr_number: 7,
    intent_id: "delivery",
    wait_for: { target: "prod_live" },
  },
  { ending: "ship", pr_url: "https://example.test/pull/8" },
  { ending: "ship", repo: "org/repo", pr_number: 9 },
  { ending: "wait", wait_on_tasks: ["first", "second"], emergency_phase: "contained" },
  { ending: "handoff", next_role: "review", brief: "review", reuse_thread: false },
  { ending: "sleep", duration_seconds: 90, reason: "waiting" },
  { ending: "needs_human", question: "Proceed?", options: ["yes", "no"], recommended: "yes" },
])("ends a leased turn with $ending and replays its receipt", (input) =>
  Effect.gen(function* () {
    const { invoke, requests, bind } = yield* harness;
    yield* bind();
    const result = yield* invoke("turn_end", input);
    expect(result.structuredContent).toMatchObject({ turn_id: "current", ending: input.ending });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/turns/current/end",
      body: { ...input, lease_id: "lease", fencing_token: 17 },
    });
    expect((yield* invoke("turn_end", input)).structuredContent).toEqual(result.structuredContent);
    expect(requests.filter((r) => r.path.endsWith("/end"))).toHaveLength(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "rejects forbidden shipment, lost ownership, and terminal worker elevation before writes",
  () =>
    Effect.gen(function* () {
      const { invoke, requests, bind, control, sql } = yield* harness;
      expect((yield* invoke("turn_end", { ending: "done" })).isError).toBe(true);
      yield* bind(["ship"]);
      expect(
        (yield* invoke("turn_end", {
          ending: "ship",
          intent_id: "ship",
          pr_url: "https://example.test/pull/1",
          pr_number: 1,
        })).isError,
      ).toBe(true);
      control.owned = false;
      expect((yield* invoke("task_edit", { taskId: "job", title: "stale" })).isError).toBe(true);
      yield* sql`UPDATE factory_leases SET state='stopped'`;
      expect(
        (yield* invoke("task_intervene", { taskId: "job", action: "unpause", reason: "stale" }))
          .isError,
      ).toBe(true);
      expect(requests.map((r) => r.path)).toEqual([
        "/v1/environments/lab/reconcile",
        "/v1/leases/lease/validate",
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("requires explicit human approval of the specific override in an unleased chat", () =>
  Effect.gen(function* () {
    const { invoke, requests } = yield* harness;
    const input = { reason: "repair", actions: [{ action: "retry" }], approved: true };
    expect((yield* invoke("founder_override", input)).isError).toBe(true);
    const answer =
      "Approve Factory override " + digest(caller, input.reason, input.actions).slice(0, 16);
    yield* projectMessage(caller, "agent", answer, { createdBy: "agent" });
    expect((yield* invoke("founder_override", input)).isError).toBe(true);
    yield* projectMessage(caller, "human", answer);
    expect(
      (yield* invoke("founder_override", { ...input, actions: [{ action: "change" }] })).isError,
    ).toBe(true);
    expect((yield* invoke("founder_override", input)).structuredContent).toMatchObject({
      ok: true,
    });
    expect(requests.at(-1)).toMatchObject({
      auth: "Bearer operator",
      path: "/v1/founder-overrides",
      body: input,
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
