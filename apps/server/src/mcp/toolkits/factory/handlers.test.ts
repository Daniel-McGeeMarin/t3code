import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Operations from "../../../factory/Operations.ts";
import * as Runner from "../../../processRunner.ts";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { TurnEndInput } from "../../../factory/AgentTools.ts";
import * as Authority from "../../../factory/FactoryAuthority.ts";
import { humanChatHeader, isHumanChat, prepareHumanChat } from "../../../factory/FactoryClaims.ts";
import { FactoryClient } from "../../../factory/FactoryClient.ts";
import { digest } from "../../../factory/BoardProjection.ts";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import { ServerEnvironmentIdentity } from "../../../environment/ServerEnvironment.ts";
import {
  environmentId,
  successfulProcess,
  time,
  serveFactory,
  deadline,
  projectMessage,
  thread,
  threadLaunchLayer,
  threadManagementLayer,
} from "../../../factory/factory.testkit.ts";
import * as Sqlite from "../../../persistence/Sqlite.ts";
import { ProcessRunner } from "../../../processRunner.ts";
import { ServerSettingsService } from "../../../serverSettings.ts";
import * as Workflows from "../../../workflows/Workflows.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { liveThreadShell, makeLiveThreadsLayer } from "../../McpToolAccess.testkit.ts";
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

const makeHarness = Effect.fnUntraced(function* (revert?: {
  command: string;
  runner: ProcessRunner["Service"];
  fs: FileSystem.FileSystem;
}) {
  const sql = yield* SqlClient.SqlClient;
  const requests: {
    method: string;
    path: string;
    auth: string | undefined;
    body: Record<string, unknown>;
  }[] = [];
  const control = {
    restricted: false,
    owned: true,
    state: "running",
    conflict: false as boolean | string,
    dependencyCycle: false,
    sleepUntil: null as string | null,
    sleepReason: null as string | null,
    nextLeaseSeq: 0,
    turns: [] as Array<{
      id: string;
      task_id: string;
      turn_seq: number;
      role: string;
      thread_id?: string;
      environment_id?: string;
      thread_bookmark_msg_id?: string;
      state: string;
    }>,
    delivery: null as { phase: string; pr_number?: number; pr_url?: string } | null,
  };
  const url = yield* serveFactory((req, text) => {
    const body = JSON.parse(text || "{}");
    const path = req.url;
    requests.push({ method: req.method, path, auth: req.headers.authorization, body });
    const send = HttpServerResponse.jsonUnsafe;
    if (path === "/v1/agents/config")
      return send({
        updated_at: null,
        config: {
          version: 1,
          roles: {
            execute: {
              label: "Execute",
              group: "factory",
              chain: [
                { provider: "primary", model: "a" },
                { provider: "backup", model: "b", options: { tools: true } },
              ],
            },
          },
          retry_policy: {
            backoff_seconds: [30, 300],
            skip_backoff_on: ["usage_limit"],
            downgrade_priority_on_speed_unavailable: true,
            circuit_breaker_threshold: 2,
            circuit_breaker_cooldown_seconds: 300,
          },
        },
        providers: [
          {
            provider_id: "primary:a",
            status: "paused",
            resets_at: null,
            last_error: null,
            alert_sent_at: null,
            updated_at: time,
          },
        ],
      });
    if (path.endsWith("/reconcile"))
      return send({ draining: false, ownership_uncertain: false, leases: [] });
    if (path.endsWith("/validate"))
      return send({ ownership: control.owned ? "owned" : "revoked", lease_expires_at: deadline });
    if (path.endsWith("/reply")) {
      if (control.conflict)
        return send(
          {
            code: "conflict",
            message:
              typeof control.conflict === "string"
                ? control.conflict
                : "task is not awaiting a reply",
          },
          { status: 409 },
        );
      if (body.claim_immediately) {
        control.nextLeaseSeq += 1;
        const leaseId = control.nextLeaseSeq === 1 ? "next" : `next-${control.nextLeaseSeq}`;
        const task = { id: "job", title: "Example", state: "running" };
        return send({
          task,
          ...(control.sleepUntil ? { prior_sleep_until: control.sleepUntil } : {}),
          ...(control.sleepReason ? { prior_sleep_reason: control.sleepReason } : {}),
          lease: {
            task,
            lease_id: leaseId,
            fencing_token: 18,
            attempt_num: 3,
            phase: "active",
            turn: { id: "new", task_id: "job", role: "execute", turn_seq: 2, state: "active" },
            disallowed_tools: [],
            prior_turns: [],
            lease_expires_at: deadline,
          },
        });
      }
      const taskId = path.split("/")[3]!;
      return send({
        task_id: taskId,
        turn_id: "turn-reply-1",
        state: "ready",
        task: { id: taskId, title: "Example", state: "ready" },
        starter_turn: null,
        disallowed_tools: [],
      });
    }
    if (path === "/v1/turns/new/end")
      return send({ task: { id: "job" }, turn_id: "new", ending: body.ending });
    if (path.endsWith("/end"))
      return send({ task: { id: "job" }, turn_id: "current", ending: body.ending });
    if (path.startsWith("/v1/tasks?")) return send({ items: [{ id: "job" }], next_cursor: null });
    if (path.startsWith("/v1/tasks/done?") || path === "/v1/tasks/done")
      return send({
        id: "done",
        revision: 9,
        autonomy: body.autonomy ?? "auto",
        state: "done",
        merged_sha: "a".repeat(40),
        first_completed_at: time,
      });
    if (path.startsWith("/v1/tasks/job?"))
      return send({
        id: "job",
        revision: 7,
        state: control.state,
        repo: "example/repo",
        ...(control.sleepUntil ? { sleep_until: control.sleepUntil } : {}),
        ...(control.sleepReason ? { sleep_reason: control.sleepReason } : {}),
        ...(control.turns.length ? { turns: control.turns } : {}),
        ...(control.delivery ? { delivery: control.delivery } : {}),
        events: [
          { kind: "ship", payload: { merged_sha: "b".repeat(40) } },
          { kind: "release", payload: { merged_sha: "a".repeat(40) } },
        ],
        active_agent:
          control.state === "running" ? { thread_id: caller, environment_id: environmentId } : null,
      });
    if (path.startsWith("/v1/tasks/idle?"))
      return send({ id: "idle", active_agent: null, inactive_reason: "sleeping" });
    if (path === "/v1/tasks/job/dependencies" && req.method === "PUT") {
      if (control.dependencyCycle)
        return send(
          { code: "constraint", message: "invalid dependency or state" },
          { status: 422 },
        );
      return send({ id: "job", revision: 8, depends_on: body.depends_on });
    }
    if (path.endsWith("/reparent-dependencies") && req.method === "POST") {
      if (control.dependencyCycle)
        return send(
          { code: "constraint", message: "invalid dependency or state" },
          { status: 422 },
        );
      return send({
        from_task_id: path.split("/")[3],
        to_task_id: body.to_task_id,
        updated_dependent_ids: ["child"],
      });
    }
    if (path.endsWith("/merge") && req.method === "POST") {
      if (control.dependencyCycle)
        return send(
          { code: "constraint", message: "invalid dependency or state" },
          { status: 422 },
        );
      return send({
        dominant: { id: path.split("/")[3], revision: 3 },
        absorbed: { id: body.absorbed_task_id, state: "done", done_outcome: "duplicate_of" },
        updated_dependent_ids: ["child"],
        inherited_blockers: body.inherit_blockers ? ["blocker"] : [],
      });
    }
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
  yield* thread(caller, false);
  const bind = (
    disallowed_tools: string[] = [],
    role = "execute",
  ) => sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
    VALUES(${caller},${environmentId},'job','lease',17,2,'auto','work/test','active',${JSON.stringify({ lease_id: "lease", fencing_token: 17, disallowed_tools, turn: { id: "current", task_id: "job", role } })})`;
  const layer = Layer.merge(
    McpHttpServer.toolkitRegistration(FactoryToolkit, FactoryHandlers.layer),
    McpHttpServer.layerToolSearch,
  ).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(
      Layer.mergeAll(
        threadManagementLayer,
        makeLiveThreadsLayer({
          getThreadShell: (id) =>
            Effect.succeed(
              liveThreadShell(id, {
                runtimeMode: control.restricted ? "approval-required" : "full-access",
              }),
            ),
        }),
        Layer.succeed(
          HostProcess.Environment,
          revert ? { FACTORY_EVICT_MAIN_CMD: revert.command } : {},
        ),
        Layer.succeed(
          ProcessRunner,
          revert?.runner ?? { run: () => Effect.succeed(successfulProcess) },
        ),
        Layer.succeed(Authority.FactoryAuthority, factory),
        Layer.succeed(SqlClient.SqlClient, sql),
        revert ? Layer.succeed(FileSystem.FileSystem, revert.fs) : FileSystem.layerNoop({}),
        Path.layer,
        ServerSettingsService.layerTest(),
        Layer.succeed(Workflows.Workflows, Workflows.disabled),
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
  return {
    invoke,
    factory,
    requests,
    bind,
    control,
    sql,
    operations: Operations.make.pipe(Effect.provide(layer)),
  };
});
const harness = makeHarness();

it.effect("reads and resolves live Factory agents from an unleased thread", () =>
  Effect.gen(function* () {
    const { invoke, requests } = yield* harness;
    expect((yield* invoke("agents", { action: "read" })).structuredContent).toMatchObject({
      config: { roles: { execute: { chain: [{ provider: "primary" }, { provider: "backup" }] } } },
    });
    expect(
      (yield* invoke("agents", { action: "resolve", role: "execute" })).structuredContent,
    ).toMatchObject({
      primary: { provider: "backup", model: "b", options: { tools: true } },
      fallbacks: [],
    });
    expect(requests.filter((r) => r.path === "/v1/agents/config").map((r) => r.auth)).toEqual([
      "Bearer worker",
      "Bearer worker",
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("claims the next turn for a chat reply when a shipped task later needs input", () =>
  Effect.gen(function* () {
    const { factory, requests, control, sql, bind } = yield* harness;
    yield* bind();
    yield* sql`UPDATE factory_leases SET state='shipped', receipt_json='{}'`;
    control.state = "waiting_human";
    const prepared = yield* prepareHumanChat(
      factory,
      sql,
      caller,
      { id: "answer", text: "Continue" },
      5,
    );
    expect(prepared?.kind).toBe("turn");
    expect(prepared?.kind === "turn" ? prepared.turn.turn_seq : null).toBe(2);
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job/reply",
      body: { message: "Continue", claim_immediately: true, reuse_thread: true, thread_id: caller },
    });
    expect(requests.at(-1)?.auth).toBe("Bearer operator");
    expect(yield* factory.binding(caller)).toMatchObject({ state: "active", lease_id: "next" });

    // Without an operator credential the reply still goes out, and Factory withholds the grant.
    yield* sql`UPDATE factory_leases SET state='stopped',attempt_num=1,receipt_json='{}'`;
    const workerOnly = yield* Authority.make(factory.client, environmentId);
    yield* workerOnly.reconcile();
    yield* prepareHumanChat(workerOnly, sql, caller, { id: "again", text: "approved" }, 6);
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job/reply",
      auth: "Bearer worker",
      body: { message: "approved" },
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "keeps live replies in turn, continues idle states with a real lease, preserves sleep & release",
  () =>
    Effect.gen(function* () {
      const { invoke, factory, requests, control, sql, bind } = yield* harness;
      yield* bind();
      const message = { id: "answer", text: "Continue" };
      const prepare = prepareHumanChat(factory, sql, caller, message, 5);
      for (const state of ["active", "launching"]) {
        yield* sql`UPDATE factory_leases SET state=${state}`;
        const live = yield* prepare;
        expect(live?.kind).toBe("turn");
        expect(live?.kind === "turn" ? live.turn.id : null).toBe("current");
      }
      expect(requests.filter((r) => r.path.startsWith("/v1/tasks/"))).toHaveLength(0);
      yield* sql`UPDATE factory_leases SET state='stopped',receipt_json='{}',human_resumed_ordinal=3`;

      // Running tasks do not claim a second lease.
      control.state = "running";
      expect(yield* prepare).toBeUndefined();
      expect(requests.some((r) => r.path.endsWith("/reply"))).toBe(false);

      // waiting_release preserves the active release pipeline without calling /reply.
      control.state = "waiting_release";
      control.delivery = {
        phase: "rolling_prod",
        pr_number: 42,
        pr_url: "https://example.org/pull/42",
      };
      const releasePrep = yield* prepare;
      expect(releasePrep).toEqual({
        kind: "waiting_release",
        taskId: "job",
        prNumber: 42,
        prUrl: "https://example.org/pull/42",
      });
      expect(humanChatHeader(releasePrep!)).toContain("PR #42");
      expect(humanChatHeader(releasePrep!)).toContain("live release pipeline stays active");
      expect(requests.some((r) => r.path.endsWith("/reply"))).toBe(false);
      control.delivery = null;

      // Read-only review threads never claim an execution turn.
      control.state = "sleeping";
      control.turns = [
        {
          id: "rev-1",
          task_id: "job",
          turn_seq: 1,
          role: "review",
          thread_id: caller,
          environment_id: environmentId,
          state: "ended",
        },
      ];
      expect(yield* prepare).toBeUndefined();
      expect(requests.some((r) => r.path.endsWith("/reply"))).toBe(false);
      control.turns = [];

      // Automatic /compact before a status question on a sleeping chat must not claim or eat sleep_until.
      control.state = "sleeping";
      control.sleepUntil = "2027-01-01T10:00:00Z";
      control.sleepReason = "soak window";
      expect(
        isHumanChat({
          createdBy: "user",
          creationSource: "web",
          role: "user",
          text: "/compact",
          attachments: [],
        }),
      ).toBe(false);
      expect(
        isHumanChat({
          createdBy: "user",
          creationSource: "web",
          role: "user",
          text: "How is the soak going?",
          attachments: [],
        }),
      ).toBe(true);
      expect(requests.some((r) => r.path.endsWith("/reply"))).toBe(false);
      const sleepPrep = yield* prepare;
      expect(sleepPrep).toMatchObject({
        kind: "turn",
        turn: { turn_seq: 2, role: "execute" },
        priorSleep: { until: "2027-01-01T10:00:00Z", reason: "soak window" },
      });
      expect(humanChatHeader(sleepPrep!)).toContain("2027-01-01T10:00:00Z");
      expect(humanChatHeader(sleepPrep!)).toContain('ending="sleep"');
      control.sleepUntil = null;
      control.sleepReason = null;

      // Done, parked, and ready execution chats also claim real turns cleanly.
      for (const idleState of ["done", "parked", "ready"] as const) {
        yield* sql`UPDATE factory_leases SET state='stopped',attempt_num=1,receipt_json='{}'`;
        control.state = idleState;
        const idlePrep = yield* prepare;
        expect(idlePrep).toMatchObject({ kind: "turn", turn: { turn_seq: 2, role: "execute" } });
      }

      // Release conflict on sleeping/ready returns non-destructive Q&A context instead of ghost chat.
      yield* sql`UPDATE factory_leases SET state='stopped',attempt_num=1,receipt_json='{}'`;
      control.state = "sleeping";
      control.delivery = {
        phase: "merge_queue",
        pr_number: 77,
        pr_url: "https://example.org/pull/77",
      };
      control.conflict = "task is waiting for release";
      const releaseConflictPrep = yield* prepare;
      expect(releaseConflictPrep).toEqual({
        kind: "waiting_release",
        taskId: "job",
        prNumber: 77,
        prUrl: "https://example.org/pull/77",
      });
      expect((yield* factory.binding(caller))?.state).toBe("stopped");
      control.delivery = null;

      // Non-release 409 conflict fails loudly instead of silently running an unleased chat.
      yield* sql`UPDATE factory_leases SET state='stopped',attempt_num=1,receipt_json='{}',human_resumed_ordinal=3`;
      control.state = "waiting_human";
      control.conflict = true;
      const conflictExit = yield* Effect.exit(prepare);
      expect(conflictExit._tag).toBe("Failure");
      expect((yield* factory.binding(caller))?.state).toBe("stopped");
      control.conflict = false;
      const replyCountBefore = requests.filter((r) => r.path.endsWith("/reply")).length;
      expect(yield* prepare).toMatchObject({
        kind: "turn",
        turn: { turn_seq: 2, role: "execute" },
      });
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/job/reply",
        auth: "Bearer operator",
        body: {
          message: "Continue",
          claim_immediately: true,
          worker_id: environmentId,
          thread_id: caller,
          environment_id: environmentId,
          thread_bookmark_msg_id: "answer",
          reuse_thread: true,
        },
      });
      const binding = (yield* factory.binding(caller))!;
      expect(binding).toMatchObject({
        state: "active",
        lease_id: "next-5",
        fencing_token: 18,
        attempt_num: 3,
        human_resumed_ordinal: null,
        receipt_json: null,
      });
      expect(yield* Authority.readClaim(binding)).toMatchObject({
        previousRunOrdinal: 4,
        turn: { thread_bookmark_msg_id: "answer" },
      });
      expect(yield* Authority.sessionVariables(binding, factory.client.url)).toMatchObject({
        FACTORY_LEASE_ID: "next-5",
        FACTORY_FENCING_TOKEN: "18",
      });
      expect(yield* factory.client.boardChanged.close).toBe(true);
      yield* prepare;
      expect(requests.filter((r) => r.path.endsWith("/reply"))).toHaveLength(replyCountBefore + 1);
      const result = yield* invoke("turn_end", {
        ending: "done",
        outcome: "completed",
        evidence: ["verified"],
      });
      expect(result.structuredContent).toMatchObject({ turn_id: "new" });
      expect(requests.at(-1)).toMatchObject({
        path: "/v1/turns/new/end",
        body: { lease_id: "next-5", fencing_token: 18 },
      });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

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
    const details = {
      title: "Repair the build",
      priority: "p1",
      repo: "org/repo",
      brief: "Repair",
      acceptance: "Build passes",
    };
    yield* invoke("task_update", { taskId: "job", ...details });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job",
      auth: "Bearer worker",
      body: { ...proof, ...details, expected_revision: 7 },
    });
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
    yield* invoke("task_intervene", {
      taskId: "job",
      action: "reopen_turn",
      reason: "retry",
      reuse_thread: true,
    });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job/intervene",
      body: { ...proof, action: "reopen_turn", reason: "retry", reuse_thread: true },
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

it.effect("passes review starters from task creation and edits to Factory", () =>
  Effect.gen(function* () {
    const { invoke, requests } = yield* harness;
    for (const starter of [{ starterTurn: "review" }, { starter_turn: "review" }]) {
      yield* invoke("task_create", { title: "Audit", brief: "Check diff", ...starter });
      expect(requests.at(-1)).toMatchObject({
        method: "POST",
        path: "/v1/tasks",
        body: { starter_turn: "review" },
      });
    }
    yield* invoke("task_edit", { taskId: "job", starter_turn: "review" });
    expect(requests.at(-1)).toMatchObject({
      method: "PATCH",
      path: "/v1/tasks/job",
      body: { starter_turn: "review" },
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const finding = {
  file: "src/check.ts",
  line: 3,
  repro: "Run checks",
  fix_plan: "Restore guard",
  severity: "p1",
  root_cause: "Missing guard",
  evidence: "Failed check",
};

it.effect.each([
  {
    ending: "approve",
    summary: "Verified",
    follow_up_notes: ["Document edge case"],
    evidence: ["Checked diff"],
  },
  { ending: "repair", finding },
  { ending: "repair", findings: [finding], reason: "Fails checks" },
  { ending: "redesign", structural_smell: "dual writers", smell_evidence: "Both routes update" },
  {
    ending: "escalate_human",
    escalation_category: "product_call",
    question: "Keep both?",
    options: ["Yes", "No"],
    recommended: "No",
  },
])("forwards $ending only for the reviewer's own lease and replays the receipt", (verdict) =>
  Effect.gen(function* () {
    const { invoke, requests, control, bind } = yield* harness;
    control.restricted = true;
    yield* bind([], "review");
    const input = { ...verdict, reviewed_head_sha: "b".repeat(40) };
    const result = yield* invoke("turn_end", input);
    expect(result.structuredContent).toMatchObject({ turn_id: "current", ending: input.ending });
    expect(requests.at(-1)).toEqual({
      method: "POST",
      path: "/v1/turns/current/end",
      auth: "Bearer worker",
      body: { ...input, lease_id: "lease", fencing_token: 17 },
    });
    expect((yield* invoke("turn_end", input)).structuredContent).toEqual(result.structuredContent);
    expect(
      requests.filter((request) => request.method === "POST" && request.path.endsWith("/end")),
    ).toHaveLength(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("lets a full-access review report its verdict and read, but change nothing else", () =>
  Effect.gen(function* () {
    const { invoke, requests, bind, sql } = yield* harness;
    yield* bind([], "review");
    const task = { taskId: "job" };
    requests.length = 0;
    for (const [tool, input] of [
      ["task_create", { title: "Extra", brief: "Extra" }],
      ["task_edit", { ...task, title: "Changed" }],
      ["task_update", { ...task, title: "Changed" }],
      ["task_wake", { ...task, message: "Go" }],
      ["task_reply", { ...task, message: "Approve" }],
      ["task_intervene", { ...task, action: "evict_mq", reason: "Bad" }],
      ["task_intervene", { ...task, action: "park" }],
      ["reparent_dependencies", { fromTaskId: "job", toTaskId: "next" }],
      ["merge_tasks", { dominantTaskId: "job", absorbedTaskId: "next", reason: "Same" }],
      ["alarm", { action: "cancel", reason: "Quiet" }],
      ["founder_override", { reason: "Ship", actions: [] }],
      ["lineup", { action: "remove" }],
      ["turn_end", { ending: "done" }],
      ["turn_end", { ending: "ship", pr_number: 7 }],
      ["turn_end", { ending: "handoff", next_role: "execute", brief: "Build" }],
      ["turn_end", { ending: "sleep", duration_seconds: 60 }],
    ] as const) {
      const refused = yield* invoke(tool, input);
      expect(refused.isError, tool).toBe(true);
      expect(JSON.stringify(refused.content), tool).toMatch(
        /review turn cannot|Leased turns cannot/,
      );
    }
    expect(requests).toEqual([]);

    expect((yield* invoke("task_inspect", task)).isError).not.toBe(true);
    expect((yield* invoke("lineup", { action: "read" })).isError).not.toBe(true);
    const verdict = yield* invoke("turn_end", { ending: "repair", finding });
    expect(verdict.structuredContent).toMatchObject({ turn_id: "current", ending: "repair" });
    // The agent can outlive its verdict, and still may not act on it.
    expect((yield* sql`SELECT state FROM factory_leases`)[0]).toEqual({ state: "stopped" });
    const late = yield* invoke("task_create", { title: "Late", brief: "Late" });
    expect(JSON.stringify(late.content)).toContain("review turn cannot");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("lets a full-access review pause for a person", () =>
  Effect.gen(function* () {
    const { invoke, requests, bind } = yield* harness;
    yield* bind([], "review");
    const pause = { ending: "needs_human", question: "Which SLA?", pause_kind: "founder_gate" };
    expect((yield* invoke("turn_end", pause)).structuredContent).toMatchObject({
      ending: "needs_human",
    });
    expect(requests.at(-1)?.body).toMatchObject(pause);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps restricted callers from editing tasks, shipping or approving builder leases", () =>
  Effect.gen(function* () {
    const { invoke, requests, control, bind } = yield* harness;
    control.restricted = true;
    yield* bind();
    expect((yield* invoke("turn_end", { ending: "approve" })).isError).toBe(true);
    expect((yield* invoke("turn_end", { ending: "ship", pr_number: 7 })).isError).toBe(true);
    expect((yield* invoke("task_edit", { taskId: "job", title: "Changed" })).isError).toBe(true);
    expect(requests.some((r) => r.path.endsWith("/end") || r.method === "PATCH")).toBe(false);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it("requires a PR reference for ship and a nonempty list of task IDs for wait", () => {
  const accepts = Schema.is(TurnEndInput);
  expect(accepts({ ending: "ship", intent_id: "delivery" })).toBe(false);
  expect(accepts({ ending: "ship", pr_number: 0 })).toBe(false);
  expect(accepts({ ending: "ship", pr_number: 7, follow_up_task_id: "bad id" })).toBe(false);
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
    wait_for: {
      target: "prod_live",
      after_wait_items: ["Verify on live traffic"],
      after_wait_role: "rollout",
    },
  },
  { ending: "ship", pr_url: "https://example.test/pull/8" },
  { ending: "ship", repo: "org/repo", pr_number: 9, follow_up_task_id: "task-123" },
  { ending: "wait", wait_on_tasks: ["first", "second"], emergency_phase: "contained" },
  { ending: "handoff", next_role: "review", brief: "review", reuse_thread: false },
  {
    ending: "handoff",
    next_role: "repair",
    brief: "fix",
    reuse_thread: true,
    reuse_thread_role: "execute",
  },
  { ending: "sleep", duration_seconds: 90, reason: "waiting" },
  {
    ending: "needs_human",
    pause_kind: "requested_checkin",
    question: "Proceed?",
    options: ["yes", "no"],
    recommended: "yes",
  },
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

it.effect(
  "takes human control before reopening a finished turn and pins it beside the existing lineup",
  () =>
    Effect.gen(function* () {
      const { operations, requests } = yield* harness;
      const ops = yield* operations;
      const result = yield* ops.graphAction({
        environmentId,
        action: "reopen_in_lineup",
        taskId: "done",
      });
      expect(result.nodeId).toBe("done");
      expect(
        requests.filter((r) => Object.keys(r.body).length && !r.path.endsWith("/reconcile")),
      ).toEqual([
        {
          method: "PATCH",
          path: "/v1/tasks/done",
          auth: "Bearer operator",
          body: { expected_revision: 9, autonomy: "human" },
        },
        {
          method: "POST",
          path: "/v1/tasks/done/intervene",
          auth: "Bearer operator",
          body: { action: "reopen_turn", reason: "New turn from Lineup" },
        },
        {
          method: "PUT",
          path: "/v1/lineup",
          auth: "Bearer operator",
          body: { task_ids: ["job", "done"] },
        },
      ]);
      yield* ops.graphAction({
        environmentId,
        action: "intervene_task",
        taskId: "job",
        interveneAction: "evict_main",
        reason: "regression",
        brief: "fix it",
      });
      expect(requests.at(-1)?.body).toEqual({
        action: "evict_main",
        reason: "regression",
        brief: "fix it",
      });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "runs the main revert for both callers, keeping lease proof and rejecting an unconfirmed PR",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const command = root + "/revert";
      yield* fs.writeFileString(
        command,
        `#!/usr/bin/env node
const request=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
if (request.repo!==__dirname || request.repo_slug!=="example/repo" || request.culprit_sha!=="a".repeat(40) || request.task_id!=="job") process.exit(1);
if (request.reason==="error") process.exit(2);
console.log(JSON.stringify(request.reason==="regression" ? {status:"evicted",pr_url:"https://example.test/pull/42"} : {status:"ineligible",reason:"No revert"}));
`,
      );
      yield* fs.chmod(command, 0o755);
      const { operations, invoke, bind, requests, sql } = yield* makeHarness({
        command,
        fs,
        runner: yield* Runner.make(),
      });
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES('project','repo',${root},'[]',${time},${time})`;
      yield* bind();
      const input = {
        taskId: "job",
        action: "evict_main",
        reason: "regression",
        brief: "Keep this note.",
      };
      const body = {
        action: "evict_main",
        reason: "regression",
        brief: "Keep this note.\n\nRevert PR: https://example.test/pull/42",
      };
      const result = yield* invoke("task_intervene", input);
      expect(result.isError).not.toBe(true);
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/job/intervene",
        auth: "Bearer worker",
        body: { ...body, lease_id: "lease", fencing_token: 17 },
      });
      const ops = yield* operations;
      const action = {
        ...input,
        environmentId,
        action: "intervene_task",
        interveneAction: "evict_main",
      } as const;
      yield* ops.graphAction(action);
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/job/intervene",
        auth: "Bearer operator",
        body,
      });
      for (const reason of ["error", "conflict"]) {
        const failure = yield* ops.graphAction({ ...action, reason }).pipe(Effect.flip);
        expect(failure.message).toContain("Main revert failed");
      }
      expect(requests.filter((r) => r.path.endsWith("/intervene"))).toHaveLength(2);
    }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, NodeServices.layer))),
);

it.effect(
  "exposes depends_on editing, reparent_dependencies, and merge_tasks through MCP tools",
  () =>
    Effect.gen(function* () {
      const { invoke, requests, control, bind } = yield* harness;
      const edited = yield* invoke("task_edit", {
        taskId: "job",
        depends_on: ["blocker-1"],
      });
      expect(edited.isError).not.toBe(true);
      expect(edited.structuredContent).toMatchObject({
        id: "job",
        revision: 8,
        depends_on: ["blocker-1"],
      });
      expect(requests.at(-1)).toEqual({
        method: "PUT",
        path: "/v1/tasks/job/dependencies",
        auth: "Bearer operator",
        body: { expected_revision: 7, depends_on: ["blocker-1"] },
      });

      const reparented = yield* invoke("reparent_dependencies", {
        fromTaskId: "from",
        toTaskId: "to",
      });
      expect(reparented.isError).not.toBe(true);
      expect(reparented.structuredContent).toEqual({
        from_task_id: "from",
        to_task_id: "to",
        updated_dependent_ids: ["child"],
      });
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/from/reparent-dependencies",
        auth: "Bearer operator",
        body: { to_task_id: "to" },
      });

      const merged = yield* invoke("merge_tasks", {
        dominantTaskId: "main",
        absorbedTaskId: "dup",
        reason: "consolidate",
        inheritBlockers: true,
      });
      expect(merged.isError).not.toBe(true);
      expect(merged.structuredContent).toMatchObject({
        dominant: { id: "main" },
        absorbed: { id: "dup", done_outcome: "duplicate_of" },
        updated_dependent_ids: ["child"],
        inherited_blockers: ["blocker"],
      });
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/main/merge",
        auth: "Bearer operator",
        body: {
          absorbed_task_id: "dup",
          reason: "consolidate",
          inherit_blockers: true,
        },
      });

      control.dependencyCycle = true;
      const cycleResult = yield* invoke("reparent_dependencies", {
        fromTaskId: "from",
        toTaskId: "to",
      });
      expect(cycleResult.isError).toBe(true);
      expect(JSON.stringify(cycleResult)).toContain("invalid_request");
      expect(JSON.stringify(cycleResult)).toContain("dependency cycle");

      control.dependencyCycle = false;
      yield* bind();
      const denied = yield* invoke("merge_tasks", {
        dominantTaskId: "main",
        absorbedTaskId: "dup",
        reason: "consolidate",
      });
      expect(denied.isError).toBe(true);
      expect(JSON.stringify(denied)).toContain("capability_denied");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "exposes t3_factory_task_reply for operator chats, surfaces conflicts, and blocks non-operators",
  () =>
    Effect.gen(function* () {
      const { invoke, requests, control, bind, sql } = yield* harness;

      const replied = yield* invoke("task_reply", {
        taskId: "job",
        message: "Proceed with option A",
      });
      expect(replied.isError).not.toBe(true);
      expect(replied.structuredContent).toMatchObject({
        task_id: "job",
        turn_id: "turn-reply-1",
        state: "ready",
        task: { id: "job", state: "ready" },
      });
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/job/reply",
        auth: "Bearer operator",
        body: { message: "Proceed with option A" },
      });

      const withOption = yield* invoke("task_reply", {
        taskId: "job",
        message: "Approved",
        selectedOption: "Option A",
      });
      expect(withOption.isError).not.toBe(true);
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/job/reply",
        auth: "Bearer operator",
        body: { message: "Approved", selected_option: "Option A" },
      });

      control.conflict = true;
      const conflictResult = yield* invoke("task_reply", {
        taskId: "job",
        message: "Duplicate reply",
      });
      expect(conflictResult.isError).toBe(true);
      expect(JSON.stringify(conflictResult)).toContain("invalid_request");
      expect(JSON.stringify(conflictResult)).toContain("task is not awaiting a reply");
      control.conflict = false;

      requests.length = 0;
      control.restricted = true;
      const restrictedResult = yield* invoke("task_reply", {
        taskId: "job",
        message: "Blocked",
      });
      expect(restrictedResult.isError).toBe(true);
      expect(JSON.stringify(restrictedResult)).toContain("capability_denied");
      control.restricted = false;

      yield* sql`UPDATE orchestration_v2_projection_threads SET is_factory=1 WHERE thread_id=${caller}`;
      const factoryModeResult = yield* invoke("task_reply", {
        taskId: "job",
        message: "Factory thread",
      });
      expect(factoryModeResult.isError).toBe(true);
      expect(JSON.stringify(factoryModeResult)).toContain("capability_denied");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET is_factory=0, payload_json='{"lineage":{"parentThreadId":"parent","relationshipToParent":"subagent"}}'
        WHERE thread_id=${caller}`;
      const subagentResult = yield* invoke("task_reply", {
        taskId: "job",
        message: "Subagent reply",
      });
      expect(subagentResult.isError).toBe(true);
      expect(JSON.stringify(subagentResult)).toContain("capability_denied");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"lineage":{"parentThreadId":"parent","sideChat":true}}'
        WHERE thread_id=${caller}`;
      const sideChatResult = yield* invoke("task_reply", {
        taskId: "job",
        message: "Side chat reply",
      });
      expect(sideChatResult.isError).toBe(true);
      expect(JSON.stringify(sideChatResult)).toContain("capability_denied");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"lineage":{"parentThreadId":null,"relationshipToParent":null},"delegatedFrom":{"environmentId":"remote","threadId":"parent","title":"Parent"}}'
        WHERE thread_id=${caller}`;
      const remoteDelegateResult = yield* invoke("task_reply", {
        taskId: "job",
        message: "Remote delegate reply",
      });
      expect(remoteDelegateResult.isError).toBe(true);
      expect(JSON.stringify(remoteDelegateResult)).toContain("capability_denied");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"lineage":{"parentThreadId":null,"relationshipToParent":null},"workflowRun":{"runId":"run-1","workflow":"release","step":"verify"}}'
        WHERE thread_id=${caller}`;
      const workflowStepResult = yield* invoke("task_reply", {
        taskId: "job",
        message: "Workflow step reply",
      });
      expect(workflowStepResult.isError).toBe(true);
      expect(JSON.stringify(workflowStepResult)).toContain("capability_denied");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET is_factory=1, payload_json='{"worktreePath":"/sample"}'
        WHERE thread_id=${caller}`;
      yield* bind();
      const leasedResult = yield* invoke("task_reply", {
        taskId: "job",
        message: "Self reply",
      });
      expect(leasedResult.isError).toBe(true);
      expect(JSON.stringify(leasedResult)).toContain("capability_denied");
      expect(requests).toHaveLength(0);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
