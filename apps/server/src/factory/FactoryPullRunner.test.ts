import { HttpServerResponse } from "effect/http";
import { expect, it } from "@effect/vitest";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Layer from "effect/Layer";
import { ServerSettingsService } from "../serverSettings.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import { CommandId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { OrchestratorV2, type OrchestratorV2Shape } from "../orchestration-v2/Orchestrator.ts";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import { OwnershipLoss } from "../serverActivation.ts";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { invalid } from "./ThreadLedger.ts";
import * as TestClock from "effect/testing/TestClock";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ThreadLaunchBaseRefError } from "../orchestration-v2/ThreadLaunchService.ts";
import { ProcessRunner } from "../processRunner.ts";
import { leasedTask } from "./AgentTools.ts";
import * as Authority from "./FactoryAuthority.ts";
import { FactoryClient, type API } from "./FactoryClient.ts";
import { aggregate } from "./FactoryProgress.ts";
import { FactorySession, sessionEnvironment } from "./FactorySession.ts";
import * as Pull from "./FactoryPullRunner.ts";
import * as ThreadAlerts from "./ThreadAlerts.ts";
import {
  projectMessage,
  serveFactory,
  threadLaunchLayer,
  threadManagementLayer,
  thread,
  deadline,
  environmentId,
  successfulProcess,
  time,
} from "./factory.testkit.ts";

const lease = {
  lease_id: "lease-2",
  attempt_num: 2,
  fencing_token: 49,
  phase: "launch_pending",
  lease_expires_at: deadline,
  branch_name: "work/example-2",
  task: {
    id: "example",
    state: "running",
    title: "Restore build",
    repo: "org/repo",
    brief: "Repair",
    acceptance: "Tests pass",
    autonomy: "auto",
    revision: 5,
    gate: null,
  },
  previous_attempt: {
    transcript_ref: "private:first",
    last_verified_head: "a".repeat(40),
    branch_name: "work/example-1",
    checkpoint_ref: "private:checkpoint",
    failure_summary: "No progress",
  },
};
const ship = { intent_id: "intent", pr_number: 1, pr_url: "https://example.test/org/repo/pull/1" };

const makeSetup = Effect.fn("FactoryTest.setup")(function* (
  operator = false,
  engine?: OrchestratorV2Shape,
  slots = 1,
  launchProbe?: {
    started: Deferred.Deferred<void>;
    release: Deferred.Deferred<void>;
    current: { value: number; max: number };
  },
) {
  const sql = yield* SqlClient.SqlClient;
  const requests: { path: string; body: Record<string, unknown>; auth: string | undefined }[] = [];
  const control = {
    gate: false,
    revision: 5,
    ownership: "owned",
    receipt: {} as Pick<API["Ownership"], "accepted_seq" | "cancel_requested">,
    validate: "owned",
    expires: deadline,
    failHeartbeat: false,
    failTask: false,
    uncertain: false,
    noWork: false,
    claimLeaseId: lease.lease_id,
    claimLeaseIds: [] as string[],
    batchStatus: 200,
    shipped: false,
    lane: "repair",
    sourceKind: "manual",
    closedTask: { id: lease.task.id, state: "done", done: { outcome: "closed" } },
    commands: [] as API["Command"][],
  };
  const url = yield* serveFactory((req, text) => {
    const body = JSON.parse(text || "{}");
    const path = req.url!;
    requests.push({ path, body, auth: req.headers.authorization });
    const send = HttpServerResponse.jsonUnsafe;
    if (path.endsWith("/reconcile"))
      return send({
        draining: body.draining,
        ownership_uncertain: control.uncertain,
        leases: body.leases.map((l: API["Proof"]) => ({
          lease_id: l.lease_id,
          ownership: control.ownership,
          ...control.receipt,
          lease_expires_at: deadline,
        })),
      });
    if (path.startsWith("/v1/tasks/batch")) {
      if (control.batchStatus !== 200)
        return send({ message: "Batch endpoint unavailable" }, { status: control.batchStatus });
      if (control.failTask) return send({ message: "Factory task unavailable" }, { status: 503 });
      return send({
        items: [
          {
            ...lease.task,
            revision: control.revision,
            lane: control.lane,
            source_kind: control.sourceKind,
            gate: control.gate
              ? {
                  kind: "andon",
                  task_revision: control.revision,
                  options: [{ id: "go", effect: "resume" }],
                }
              : null,
          },
        ],
        missing_ids: [],
        coalesced_into: {},
      });
    }
    if (path.endsWith("/gate") || path.endsWith("/gate/resolve")) {
      control.gate = path.endsWith("/gate");
      control.revision++;
    }
    if (
      path.startsWith("/v1/tasks/example") &&
      (path === "/v1/tasks/example" || path.includes("/gate"))
    ) {
      if (control.failTask) return send({ message: "Factory task unavailable" }, { status: 503 });
      return send({
        ...lease.task,
        revision: control.revision,
        lane: control.lane,
        source_kind: control.sourceKind,
        gate: control.gate
          ? {
              kind: "andon",
              task_revision: control.revision,
              options: [{ id: "go", effect: "resume" }],
            }
          : null,
      });
    }
    if (path === "/v1/tasks/broken") return send({ ...lease.task, id: "broken" });
    if (path.endsWith("/claim")) {
      if (control.noWork) {
        return HttpServerResponse.empty({ status: 204 });
      }
      return send({
        ...lease,
        lease_id: control.claimLeaseIds.shift() ?? control.claimLeaseId,
        task: { ...lease.task, lane: control.lane, source_kind: control.sourceKind },
      });
    }
    if (path.endsWith("/heartbeat")) {
      if (body.seq <= (control.receipt.accepted_seq ?? 0))
        return send({ message: "Changed heartbeat replay" }, { status: 409 });
      if (control.failHeartbeat) {
        return send({ code: "down", message: "offline" }, { status: 503 });
      }
      return send({
        accepted_seq: body.seq,
        commands: control.commands,
        lease_expires_at: deadline,
      });
    }
    if (path.endsWith("/validate"))
      return send({ ownership: control.validate, lease_expires_at: control.expires });
    if (path.endsWith("/close-no-change"))
      return control.lane === "hardening"
        ? send({ task: control.closedTask })
        : send({ message: "Hardening investigations only." }, { status: 409 });
    if (path.endsWith("/already-fixed"))
      return send({
        task: { ...lease.task, state: "done" },
        pr_number: ship.pr_number,
        pr_url: ship.pr_url,
        merged_sha: "b".repeat(40),
      });
    if (path.endsWith("/ship"))
      return send({
        intent_id: "intent",
        task_id: "example",
        revision: 7,
        state: control.shipped ? "shipped" : "running",
        stage: "enqueued",
        accepted_at: time,
      });
    return send(lease.task);
  });
  const client = new FactoryClient(url, "test-token");
  const factory = yield* Authority.make(
    client,
    environmentId,
    slots,
    environmentId,
    operator ? client : undefined,
  );
  const launched: Authority.Binding[] = [];
  const commands: object[] = [];
  const runner = yield* Pull.make(
    factory,
    (cmd) => {
      if (engine) return engine.dispatch(cmd);
      commands.push(cmd);
      return Effect.succeed({ sequence: commands.length, storedEvents: [] });
    },
    (b) =>
      Effect.gen(function* () {
        launched.push(b);
        if (launchProbe) {
          launchProbe.current.value++;
          launchProbe.current.max = Math.max(launchProbe.current.max, launchProbe.current.value);
          if (launchProbe.current.value === 2)
            yield* Deferred.succeed(launchProbe.started, undefined);
          yield* Deferred.await(launchProbe.release);
          launchProbe.current.value--;
        }
        expect((yield* factory.binding(b.thread_id))?.state).toBe("launching");
        if (engine) {
          yield* engine
            .dispatch({
              type: "thread.create",
              commandId: CommandId.make("create:" + b.thread_id),
              threadId: ThreadId.make(b.thread_id),
              projectId: ProjectId.make("project"),
              title: "Worker",
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
              runtimeMode: "full-access",
              interactionMode: "default",
              isFactory: true,
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.orDie);
        } else yield* thread(b.thread_id).pipe(Effect.provideService(SqlClient.SqlClient, sql));
        return undefined;
      }),
    { idleGraceMs: 100 },
  ).pipe(Effect.provideService(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }));
  return { factory, runner, client, control, launched, commands, requests, sql };
});
const setup = makeSetup();

const worker = Effect.gen(function* () {
  const fixture = yield* makeSetup(true);
  const { runner, launched, control, sql, requests } = fixture;
  yield* runner.tick();
  control.noWork = true;
  const id = ThreadId.make(launched[0]!.thread_id);
  const turn = (ordinal: number, status: string, completed: string | null = null) =>
    sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
      VALUES(${"turn-" + ordinal},${id},${ordinal},'codex',${status},${time},${completed},'{}')`;
  const gates = () => requests.filter((r) => r.path.endsWith("/gate"));
  return { ...fixture, id, turn, gates };
});

it.effect("drains revoked idle leases before recounting slots", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, undefined, 1);
    const { runner, control, launched, requests, sql, factory } = fixture;
    yield* runner.tick();
    const id = launched[0]!.thread_id;
    yield* sql`INSERT INTO thread_stages(thread_id,stage,verdict,what_changed,risk,updated_at)
      VALUES(${id},'review','done','done','none',${time})`;
    yield* sql`UPDATE factory_leases SET state='revoked' WHERE thread_id=${id}`;
    control.claimLeaseId = "lease-3";
    yield* runner.tick();
    expect((yield* factory.binding(id))?.state).toBe("stopped");
    expect(requests.filter((r) => r.path.endsWith("/claim"))).toHaveLength(2);
    expect(launched).toHaveLength(2);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("drains a revoked lease whose thread row is absent", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, undefined, 1);
    const { runner, control, requests, sql, factory } = fixture;
    yield* runner.tick();
    yield* sql`UPDATE factory_leases SET thread_id='revoked-without-thread', state='revoked'`;
    control.noWork = true;
    const before = requests.filter((r) => r.path.endsWith("/claim")).length;
    yield* runner.tick();
    expect((yield* factory.binding("revoked-without-thread"))?.state).toBe("stopped");
    expect(requests.filter((r) => r.path.endsWith("/claim"))).toHaveLength(before + 1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("counts an un-gated launching lease toward its slot", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, undefined, 1);
    const { runner, control, requests, sql, launched } = fixture;
    control.noWork = true;
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,lease_json)
      VALUES('launching',${environmentId},'example','lease-existing',49,2,'auto','work/example-2',${JSON.stringify(lease)})`;
    yield* runner.tick();
    expect(launched).toHaveLength(1);
    expect(requests.filter((r) => r.path.endsWith("/claim"))).toHaveLength(0);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("does not consume a slot for a gated active lease after restart without a live run", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, undefined, 1);
    const { runner, client, control, requests, sql } = fixture;
    yield* runner.tick();
    control.gate = true;
    control.noWork = true;
    yield* sql`UPDATE factory_leases SET thread_id='missing-live'`;
    const restart = yield* restartRunner(client);
    const before = requests.filter((r) => r.path.endsWith("/claim")).length;
    yield* restart.runner.tick();
    expect(requests.filter((r) => r.path.endsWith("/claim"))).toHaveLength(before + 1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps a gated lease free across a failed liveness poll", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, undefined, 1);
    const { runner, control, requests } = fixture;
    yield* runner.tick();
    control.gate = true;
    control.noWork = true;
    yield* runner.tick();
    const before = requests.filter((r) => r.path.endsWith("/claim")).length;
    control.gate = false;
    control.failTask = true;
    yield* runner.tick();
    expect(requests.filter((r) => r.path.endsWith("/claim"))).toHaveLength(before + 1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps an un-gated active lease enforcing its slot after restart", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, undefined, 1);
    const { runner, client, control, requests } = fixture;
    yield* runner.tick();
    control.noWork = true;
    const restart = yield* restartRunner(client);
    const before = requests.filter((r) => r.path.endsWith("/claim")).length;
    yield* restart.runner.tick();
    expect(requests.filter((r) => r.path.endsWith("/claim"))).toHaveLength(before);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("uses one batch task read for active leases", () =>
  Effect.gen(function* () {
    const fixture = yield* setup;
    yield* fixture.runner.tick();
    yield* TestClock.adjust("44 seconds");
    const before = fixture.requests.length;
    yield* fixture.runner.tick();
    const requests = fixture.requests.slice(before);
    expect(requests.filter((r) => r.path.startsWith("/v1/tasks/batch"))).toHaveLength(1);
    expect(requests.filter((r) => r.path === "/v1/tasks/example")).toHaveLength(0);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([403, 404] as const)("falls back to a task read when batch returns %s", (status) =>
  Effect.gen(function* () {
    const fixture = yield* setup;
    yield* fixture.runner.tick();
    fixture.control.batchStatus = status;
    yield* TestClock.adjust("44 seconds");
    const before = fixture.requests.length;
    yield* fixture.runner.tick();
    const requests = fixture.requests.slice(before);
    expect(requests.filter((r) => r.path.startsWith("/v1/tasks/batch"))).toHaveLength(1);
    expect(requests.filter((r) => r.path === "/v1/tasks/example")).toHaveLength(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("launches multiple claimed leases concurrently", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const current = { value: 0, max: 0 };
    const fixture = yield* makeSetup(false, undefined, 2, { started, release, current });
    fixture.control.claimLeaseIds = ["lease-a", "lease-b"];
    const fiber = yield* Effect.forkChild(fixture.runner.tick());
    yield* Deferred.await(started);
    expect(current.max).toBe(2);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(fiber);
    expect(fixture.launched).toHaveLength(2);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("nudges once per lease, waits for the next turn and gates its final verdict", () =>
  Effect.gen(function* () {
    const { runner, turn, commands, gates, requests, id, control } = yield* worker;
    control.lane = "hardening";
    yield* turn(1, "completed", "1970-01-01T00:00:00.000Z");
    yield* TestClock.adjust(99);
    yield* runner.tick();
    expect(commands).toHaveLength(0);
    yield* TestClock.adjust(1);
    yield* runner.tick();
    yield* TestClock.adjust(200);
    yield* runner.tick();
    expect(commands).toMatchObject([
      {
        type: "message.dispatch",
        threadId: id,
        commandId: "factory:nudge:lease-2:0",
        text: expect.stringContaining('t3_factory_task(action:"close_no_change"'),
      },
    ]);
    yield* turn(2, "completed");
    yield* projectMessage(id, "answer", "  Decision\n needed " + "x".repeat(300), {
      role: "assistant",
    });
    yield* runner.tick();
    expect(gates()).toHaveLength(0);
    yield* TestClock.adjust(100);
    yield* runner.tick();
    expect(gates()).toMatchObject([
      { body: { decision: { kind: "andon", question: "Decision needed " + "x".repeat(224) } } },
    ]);
    expect(requests.at(-1)?.path).toBe("/v1/leases/claim");
    yield* TestClock.adjust(100);
    yield* runner.tick();
    expect(commands).toHaveLength(1);
    expect(gates()).toHaveLength(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps running turns, pending subagents and their queued child runs untouched", () =>
  Effect.gen(function* () {
    const { runner, turn, commands, gates, id, sql } = yield* worker;
    yield* turn(1, "running");
    yield* turn(2, "completed", "1970-01-01T00:00:00.000Z");
    yield* TestClock.adjust(200);
    yield* runner.tick();
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE ordinal=1`;
    yield* sql`INSERT INTO orchestration_v2_projection_subagents(subagent_id,thread_id,run_id,parent_node_id,provider,origin,status,updated_at,child_thread_id,payload_json)
      VALUES('agent',${id},'turn-2','root','codex','app_owned','pending',${time},'child','{}')`;
    yield* runner.tick();
    yield* sql`UPDATE orchestration_v2_projection_subagents SET status='completed'`;
    yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
      VALUES('child-run','child',1,'codex','queued',${time},'{}')`;
    yield* runner.tick();
    expect(commands).toHaveLength(0);
    expect(gates()).toHaveLength(0);
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE thread_id='child'`;
    yield* runner.tick();
    expect(commands).toHaveLength(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps an autonomous failure leased until it can raise an Andon without nudging", () =>
  Effect.gen(function* () {
    const { runner, turn, commands, gates, factory } = yield* worker;
    yield* turn(1, "failed");
    yield* runner.tick();
    expect(gates()).toHaveLength(0);
    yield* TestClock.adjust("60 seconds");
    yield* runner.tick();
    expect(yield* factory.inventory).toMatchObject([{ state: "active" }]);
    expect(commands).toHaveLength(0);
    expect(gates()).toMatchObject([
      {
        body: {
          decision: {
            question: "Autonomous worker finished without shipping or raising a decision.",
          },
        },
      },
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "delivers guidance once when resolution races polling and rearms after an external resume",
  () =>
    Effect.gen(function* () {
      const { runner, turn, factory, client, commands, control, id } = yield* worker;
      yield* turn(1, "completed", "1970-01-01T00:00:00.000Z");
      yield* TestClock.adjust(200);
      yield* runner.tick();
      control.gate = true;
      yield* runner.tick();
      const task = yield* client.task(lease.task.id);
      yield* Effect.all(
        [factory.resolve(task, "go", "  Use the second approach.  "), runner.tick()],
        { concurrency: 2 },
      );
      yield* runner.tick();
      expect(commands.slice(1)).toMatchObject([
        {
          threadId: id,
          commandId: "factory:resume:example:6",
          text: "Operator resumed your Factory task with guidance:\n\nUse the second approach.\n\nPlease continue and ship or complete the task.",
        },
      ]);
      yield* turn(2, "completed");
      yield* runner.tick();
      yield* TestClock.adjust(100);
      yield* runner.tick();
      expect(commands.at(-1)).toMatchObject({ commandId: "factory:nudge:lease-2:6" });
      control.gate = true;
      control.revision++;
      yield* runner.tick();
      control.gate = false;
      control.revision++;
      yield* runner.tick();
      yield* runner.tick();
      expect(commands.slice(3)).toMatchObject([
        {
          threadId: id,
          commandId: "factory:resume:example:8",
          text: "Operator resumed your Factory task. Please continue and ship or complete the task.",
        },
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("binds before launch, replays a lost heartbeat and applies each command once", () =>
  Effect.gen(function* () {
    const { factory, runner, control, launched, commands, requests } = yield* setup;
    control.commands = [
      { command_id: "hint", kind: "steer", reason: "Loop", instruction: "Inspect dependencies." },
    ];
    yield* runner.tick();
    expect(requests.map((r) => r.path)).toEqual([
      "/v1/environments/lab/reconcile",
      "/v1/leases/claim",
      "/v1/leases/lease-2/heartbeat",
      "/v1/leases/lease-2/validate",
    ]);
    expect(requests[2]?.body).toMatchObject({
      seq: 1,
      boot_generation: 1,
      fencing_token: 49,
      cycles: [],
      acknowledged_commands: [],
    });
    expect(commands).toMatchObject([{ type: "message.dispatch", text: "Inspect dependencies." }]);
    yield* TestClock.adjust("44 seconds");
    yield* runner.tick();
    expect(requests.slice(4).map((r) => r.path)).toEqual(["/v1/tasks/batch?ids=example"]);
    yield* TestClock.adjust("16 seconds");
    control.failHeartbeat = true;
    yield* runner.tick();
    expect(factory.connected()).toBe(true);
    expect(factory.uncertain("lease-2")).toBe(true);
    yield* TestClock.adjust("5 seconds");
    const pending = requests.at(-1)!.body;
    expect(pending).toMatchObject({ seq: 2, acknowledged_commands: ["hint"] });
    control.failHeartbeat = false;
    yield* runner.tick();
    expect(requests.at(-3)?.body).toMatchObject({
      leases: [{ lease_id: "lease-2", thread_id: launched[0]!.thread_id, fencing_token: 49 }],
    });
    expect(requests.filter((r) => r.path.endsWith("/heartbeat")).at(-1)?.body).toEqual(pending);
    expect(commands).toHaveLength(1);
    control.commands = [{ command_id: "stop", kind: "cancel", reason: "Operator stopped" }];
    yield* TestClock.adjust("60 seconds");
    yield* runner.tick();
    expect(commands.at(-1)).toMatchObject({ type: "thread.stop" });
    expect((yield* factory.inventory)[0]?.state).toBe("cancelling");
    yield* TestClock.adjust("60 seconds");
    yield* runner.tick();
    expect(requests.filter((r) => r.path.endsWith("/heartbeat")).at(-1)?.body).toMatchObject({
      seq: 4,
      activity: "stopped",
      acknowledged_commands: ["stop"],
    });
    expect(yield* factory.inventory).toHaveLength(0);
    expect(launched).toHaveLength(1);
    expect(requests.every((r) => r.auth === "Bearer test-token")).toBe(true);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const restartRunner = Effect.fn("FactoryTest.restart")(function* (client: FactoryClient) {
  const factory = yield* Authority.make(client, environmentId);
  const runner = yield* Pull.make(
    factory,
    () => Effect.die("Unexpected command after restart"),
    () => Effect.die("Unexpected launch after restart"),
  ).pipe(Effect.provideService(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }));
  yield* factory.reconcile();
  return { factory, runner };
});

it.effect("resumes after an accepted heartbeat loses its reply across boots", () =>
  Effect.gen(function* () {
    const { factory, runner, client, control, requests } = yield* setup;
    control.failHeartbeat = true;
    yield* runner.tick();
    const [row] = yield* factory.inventory;
    expect(row?.seq).toBe(0);
    expect(JSON.parse(row!.pending_json!)).toMatchObject({ seq: 1, boot_generation: 1 });

    control.failHeartbeat = false;
    control.receipt = { accepted_seq: 1 };
    const restart = yield* restartRunner(client);
    expect(yield* restart.factory.binding(row!.thread_id)).toMatchObject({
      seq: 1,
      pending_json: null,
    });
    yield* restart.runner.tick();
    expect(requests.filter((r) => r.path.endsWith("/heartbeat")).map((r) => r.body)).toMatchObject([
      { seq: 1, boot_generation: 1 },
      { seq: 2, boot_generation: 2 },
    ]);
    expect(yield* restart.factory.binding(row!.thread_id)).toMatchObject({
      seq: 2,
      pending_json: null,
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("settles a cancelled launch after restart without creating a thread", () =>
  Effect.gen(function* () {
    const { sql, client, control, requests } = yield* setup;
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,lease_json)
      VALUES('unstarted',${environmentId},'example','lease-2',49,2,'auto','work/example-2',${JSON.stringify(lease)})`;
    control.ownership = "ownership_uncertain";
    control.receipt = { accepted_seq: 0, cancel_requested: true };
    const { factory, runner } = yield* restartRunner(client);
    expect((yield* factory.binding("unstarted"))?.state).toBe("cancelling");
    yield* runner.tick();
    expect(requests.filter((r) => r.path.endsWith("/heartbeat")).at(-1)?.body).toMatchObject({
      boot_generation: 2,
      seq: 1,
      activity: "stopped",
    });
    expect(yield* factory.binding("unstarted")).toMatchObject({
      state: "stopped",
      seq: 1,
      pending_json: null,
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps an unaccepted stop pending and settles it once confirmed", () =>
  Effect.gen(function* () {
    const { runner, client, control, launched } = yield* setup;
    control.commands = [{ command_id: "stop", kind: "cancel", reason: "Operator stopped" }];
    yield* runner.tick();
    control.failHeartbeat = true;
    yield* TestClock.adjust("60 seconds");
    yield* runner.tick();
    control.ownership = "ownership_uncertain";
    control.receipt = { accepted_seq: 0, cancel_requested: true };
    const { factory } = yield* restartRunner(client);
    const id = launched[0]!.thread_id;
    const row = yield* factory.binding(id);
    expect(row).toMatchObject({ state: "cancelling", seq: 1 });
    expect(JSON.parse(row!.pending_json!)).toMatchObject({ activity: "stopped", seq: 2 });
    control.receipt.accepted_seq = 2;
    yield* factory.reconcile();
    expect(yield* factory.binding(id)).toMatchObject({
      state: "stopped",
      seq: 2,
      pending_json: null,
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("fences restart continuations on boot, ambiguity, expiration and revocation", () =>
  Effect.gen(function* () {
    const { runner, client, control, launched, requests } = yield* setup;
    yield* runner.tick();
    const id = launched[0]!.thread_id;
    const restart = yield* Authority.make(client, environmentId);
    expect(yield* restart.canContinue(id)).toBe(false);
    expect(yield* restart.canContinue("personal")).toBe(true);
    control.uncertain = true;
    yield* restart.reconcile();
    expect(yield* restart.canContinue(id)).toBe(false);
    control.uncertain = false;
    yield* restart.reconcile();
    expect(yield* restart.canContinue(id)).toBe(true);
    expect(requests.at(-1)?.body).toEqual({
      environment_id: "lab",
      boot_generation: 2,
      thread_id: id,
      fencing_token: 49,
    });
    control.expires = "1970-01-01T00:00:00Z";
    expect(yield* restart.canContinue(id)).toBe(false);
    control.expires = deadline;
    yield* restart.reconcile();
    control.validate = "revoked";
    expect(yield* restart.canContinue(id)).toBe(false);
    control.ownership = "revoked";
    yield* restart.reconcile();
    expect((yield* restart.binding(id))?.state).toBe("revoked");
    yield* restart.reconcile(true);
    expect(requests.at(-1)?.body).toMatchObject({ boot_generation: 2, draining: true });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("records only a matching merged PR and replays its receipt without another request", () =>
  Effect.gen(function* () {
    const { factory, runner, requests, sql } = yield* setup;
    yield* runner.tick();
    const [b] = yield* factory.inventory;
    const id = b!.thread_id;
    const input = { prNumber: 1, summary: "Verified the fix on the default branch" };
    yield* sql`INSERT INTO thread_alerts(thread_id,source,triggered_at) VALUES(${id},'agent',${time}),(${id},'liveness',${time})`;
    yield* Effect.flip(factory.alreadyFixed({ ...b!, state: "revoked" }, input));
    expect(requests.some((r) => r.path.endsWith("/already-fixed"))).toBe(false);
    yield* Effect.flip(factory.alreadyFixed(b!, { ...input, prNumber: 2 }));
    expect((yield* factory.binding(id))?.state).toBe("active");
    expect(yield* sql`SELECT source FROM thread_alerts`).toHaveLength(2);
    const receipt = yield* factory.alreadyFixed(b!, input);
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/example/already-fixed",
      body: { proof: Authority.proof(b!), pr_number: 1, summary: input.summary },
    });
    expect(yield* sql`SELECT source FROM thread_alerts`).toEqual([{ source: "liveness" }]);
    const shipped = (yield* factory.binding(id))!;
    expect(shipped.state).toBe("shipped");
    expect(JSON.parse(shipped.receipt_json!)).toEqual(receipt);
    const count = requests.length;
    expect(yield* factory.alreadyFixed(shipped, input)).toEqual(receipt);
    yield* Effect.flip(factory.alreadyFixed(shipped, { ...input, prNumber: 2 }));
    yield* Effect.flip(factory.complete(shipped, ship));
    expect(requests).toHaveLength(count);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("closes only a confirmed investigation and replays its own receipt", () =>
  Effect.gen(function* () {
    const { factory, runner, control, requests, sql } = yield* setup;
    control.lane = "hardening";
    yield* runner.tick();
    const [b] = yield* factory.inventory;
    const id = b!.thread_id;
    const input = { summary: "The regression test passes on the default branch." };
    yield* sql`INSERT INTO thread_alerts(thread_id,source,triggered_at) VALUES(${id},'agent',${time}),(${id},'liveness',${time})`;
    const count = requests.length;
    yield* Effect.flip(factory.closeNoChange(b!, { summary: "  too short  " }));
    yield* Effect.flip(factory.closeNoChange({ ...b!, state: "revoked" }, input));
    expect(requests).toHaveLength(count);
    control.closedTask.done.outcome = "waived";
    yield* Effect.flip(factory.closeNoChange(b!, input));
    expect(yield* factory.binding(id)).toMatchObject({ state: "active", receipt_json: null });
    expect(yield* sql`SELECT source FROM thread_alerts`).toHaveLength(2);
    control.closedTask.done.outcome = "closed";
    const receipt = yield* factory.closeNoChange(b!, input);
    expect(receipt).toEqual({ ok: true, outcome: "closed" });
    expect(requests.at(-1)).toEqual({
      path: "/v1/tasks/example/close-no-change",
      auth: "Bearer test-token",
      body: { proof: Authority.proof(b!), summary: input.summary },
    });
    expect(yield* sql`SELECT source FROM thread_alerts`).toEqual([{ source: "liveness" }]);
    const shipped = (yield* factory.binding(id))!;
    expect(shipped.state).toBe("shipped");
    expect(JSON.parse(shipped.receipt_json!)).toEqual({ task_id: "example", outcome: "closed" });
    expect(yield* factory.closeNoChange(shipped, input)).toEqual(receipt);
    yield* Effect.flip(factory.closeNoChange({ ...shipped, factory_task_id: "other" }, input));
    yield* Effect.flip(factory.complete(shipped, ship));
    expect(requests).toHaveLength(count + 2);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("preserves the lease when Factory refuses a non-hardening closure", () =>
  Effect.gen(function* () {
    const { runner, factory } = yield* setup;
    yield* runner.tick();
    const [b] = yield* factory.inventory;
    const error = yield* Effect.flip(
      factory.closeNoChange(b!, { summary: "No regression reproduced." }),
    );
    expect(error).toMatchObject({ status: 409, message: "Hardening investigations only." });
    expect(yield* factory.binding(b!.thread_id)).toMatchObject({
      state: "active",
      receipt_json: null,
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("raises a fenced andon and records only an accepted shipped receipt", () =>
  Effect.gen(function* () {
    const { factory, runner, control, requests, sql } = yield* setup;
    yield* runner.tick();
    const [b] = yield* factory.inventory;
    const id = ThreadId.make(b!.thread_id);
    // A row from before Factory owned these asks must not survive as a second copy.
    yield* sql`INSERT INTO thread_alerts(thread_id,source,triggered_at) VALUES(${id},'agent',${time})`;
    const raise = (reason: string) =>
      ThreadAlerts.update(id, "needs_human", reason).pipe(
        Effect.provideService(Authority.FactoryAuthority, factory),
      );
    yield* raise("Check this");
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/example/gate",
      body: {
        expected_revision: 5,
        proof: { lease_id: "lease-2", attempt_num: 2, fencing_token: 49 },
        decision: { kind: "andon", question: "Check this" },
      },
    });
    expect(requests.at(-1)?.body.decision).not.toHaveProperty("recommended");
    expect(yield* sql`SELECT source FROM thread_alerts WHERE source='agent'`).toEqual([]);
    const gates = requests.filter((r) => r.path.endsWith("/gate")).length;
    yield* raise("Reworded");
    expect(requests.filter((r) => r.path.endsWith("/gate"))).toHaveLength(gates);
    expect(yield* sql`SELECT source FROM thread_alerts WHERE source='agent'`).toEqual([]);
    const settled: string[] = [];
    const settle = ({ threadId }: { threadId: ThreadId }) =>
      Effect.sync(() => {
        settled.push(threadId);
        return { sequence: 1 };
      });
    const order = {
      title: "New child",
      source_key: "child:1",
      brief: "Build",
      acceptance: "Tests pass",
      lane: "repair",
      autonomy: "human",
    } as const;
    yield* leasedTask(factory, settle, id, { action: "create_subtask", ...order });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/example/subtasks",
      body: { ...order, created_by: "lab", proof: Authority.proof(b!) },
    });
    yield* Effect.flip(leasedTask(factory, settle, id, { action: "complete", ...ship }));
    expect(settled).toEqual([]);
    expect((yield* factory.binding(id))?.state).toBe("active");
    control.shipped = true;
    expect(yield* leasedTask(factory, settle, id, { action: "complete", ...ship })).toEqual({
      taskId: "example",
      status: "shipped",
    });
    expect(settled).toEqual([id]);
    const receipt = yield* factory.complete((yield* factory.binding(id))!, {});
    expect(receipt.state).toBe("shipped");
    expect(yield* factory.inventory).toHaveLength(0);
    expect(yield* factory.complete((yield* factory.binding(id))!, {})).toEqual(receipt);
    expect(requests.filter((r) => r.path.endsWith("/ship"))).toHaveLength(2);
    const vars = Authority.variables(b!, factory.client.url);
    const env = {
      GRAPHIDE_FACTORY_URL: factory.client.url,
      GRAPHIDE_FACTORY_TOKEN: "worker-secret",
      PATH: "/bin",
    };
    const serverEnv = { ...env, GRAPHIDE_FACTORY_OPERATOR_TOKEN: "operator-secret" };
    expect(yield* sessionEnvironment(serverEnv)).toEqual({ PATH: "/bin" });
    expect(
      yield* sessionEnvironment(serverEnv).pipe(Effect.provideService(FactorySession, vars)),
    ).toEqual({ ...env, ...vars });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it("coalesces consecutive normalized failures and resets on a successful action", () => {
  const a = { at: time, cursor: "1", action: "build", error: "failed pid 123" };
  const cycles = aggregate(
    [a, { ...a, error: "failed pid 456" }, { ...a, error: null }, a],
    "tree",
  );
  expect(cycles.map((c) => c.count)).toEqual([2, 1, 1]);
  expect(cycles[1]?.error_fingerprint).toBeNull();
  expect(JSON.stringify(cycles)).not.toContain("failed pid");
});

it.effect.each(["post_merge_review", "post_merge_structural_smell", "flake_ledger", "manual"])(
  "offers evidence-based closure at launch and on idle for eligible %s tasks",
  (sourceKind) =>
    Effect.gen(function* () {
      const { runner, sql, launched, factory, control, commands } = yield* setup;
      control.sourceKind = sourceKind;
      yield* runner.tick();
      control.noWork = true;
      const b = launched[0]!;
      const messages: string[] = [];
      const launcher = yield* Pull.makeLauncher.pipe(
        Effect.provide(
          Layer.mergeAll(
            ServerSettingsService.layerTest({}),
            NodeFileSystem.layer,
            threadLaunchLayer((input) =>
              Effect.sync(() => {
                messages.push(input.initialMessage!.text);
                return {
                  threadId: input.threadId!,
                  resumed: false,
                  projection: idleThreadProjection(liveThreadShell(input.threadId!)),
                };
              }),
            ),
          ),
        ),
      );
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;
      yield* launcher(b, factory.client.url);
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
      VALUES('turn',${b.thread_id},1,'codex','completed',${time},'1970-01-01T00:00:00.000Z','{}')`;
      yield* TestClock.adjust(100);
      yield* runner.tick();
      const guidance = expect.stringContaining('t3_factory_task(action:"close_no_change"');
      const expected =
        sourceKind === "manual" ? expect.not.stringContaining("close_no_change") : guidance;
      expect(messages).toEqual([expected]);
      expect(commands).toMatchObject([{ type: "message.dispatch", text: expected }]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("preserves the attempt workspace and private references without a scratch fallback", () =>
  Effect.gen(function* () {
    const { runner, sql, launched, factory, control } = yield* setup;
    control.lane = "hardening";
    yield* runner.tick();
    const b = launched[0]!;
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          threadLaunchLayer((input) =>
            Effect.sync(() => {
              expect(input.threadId).toBe(b.thread_id);
              expect(input.workspaceStrategy).toEqual({
                type: "worktree",
                branch: lease.branch_name,
                baseRef: "origin/HEAD",
                startFromOrigin: true,
              });
              const starter = input.initialMessage?.text ?? "";
              const metadataHeading =
                "## Technical metadata (internal for worker, do not mirror verbatim when messaging the human)";
              expect(starter).toContain(
                "## Task\nTitle: Restore build\nBrief: Repair\nAcceptance: Tests pass\n" +
                  metadataHeading,
              );
              expect(starter).toContain("Whenever you pause for a human");
              const metadata = JSON.parse(
                starter.slice(starter.indexOf(metadataHeading) + metadataHeading.length).trim(),
              );
              expect(Object.keys(metadata).sort()).toEqual(
                [
                  "acceptance",
                  "autonomy",
                  "branch_name",
                  "brief",
                  "environment",
                  "prior_attempt_context",
                  "title",
                ].sort(),
              );
              expect(metadata).toEqual({
                title: lease.task.title,
                brief: lease.task.brief,
                acceptance: lease.task.acceptance,
                autonomy: lease.task.autonomy,
                branch_name: b.branch_name,
                prior_attempt_context: lease.previous_attempt,
                environment: Authority.variables(b, factory.client.url),
              });
              expect(starter).toContain('t3_factory_task(action:"already_fixed", prNumber:');
              expect(starter).toContain('t3_factory_task(action:"close_no_change"');
              expect(starter).toContain("FACTORY_FENCING_TOKEN");
              expect(starter).not.toContain("test-token");
              return {
                threadId: input.threadId!,
                resumed: false,
                projection: idleThreadProjection(liveThreadShell(input.threadId!)),
              };
            }),
          ),
        ),
      ),
    );
    yield* Effect.flip(launcher(b, factory.client.url));
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
     VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;
    yield* launcher(b, factory.client.url);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("launches a repo-less human task in scratch without checking a worktree base", () =>
  Effect.gen(function* () {
    const { runner, launched, factory } = yield* setup;
    yield* runner.tick();
    const binding = launched[0]!;
    let checked = false;
    let firstLine = "";
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          threadLaunchLayer(
            (input) =>
              Effect.sync(() => {
                expect(input.projectId).toBe("scratch");
                expect(input.workspaceStrategy).toEqual({ type: "root" });
                firstLine = input.initialMessage!.text.split("\n", 1)[0]!;
                return {
                  threadId: input.threadId!,
                  resumed: false,
                  projection: idleThreadProjection(liveThreadShell(input.threadId!)),
                };
              }),
            () =>
              Effect.sync(() => {
                checked = true;
              }),
          ),
        ),
      ),
    );
    const repoLessHuman = {
      ...binding,
      autonomy: "human" as const,
      lease_json: JSON.stringify({
        ...lease,
        task: { ...lease.task, autonomy: "human", repo: null, project: null },
      }),
    };
    yield* launcher(repoLessHuman, factory.client.url);
    expect(checked).toBe(false);
    expect(firstLine).toBe(
      "Execute this Factory work order in this workspace. Preserve prior work and verify it before continuing.",
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("rejects a repo-less autonomous task before launch", () =>
  Effect.gen(function* () {
    const { runner, launched, factory } = yield* setup;
    yield* runner.tick();
    const binding = launched[0]!;
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          threadLaunchLayer(() => Effect.die("Unexpected launch")),
        ),
      ),
    );
    const repoLessAuto = {
      ...binding,
      lease_json: JSON.stringify({
        ...lease,
        task: { ...lease.task, repo: null, project: null },
      }),
    };
    expect(yield* Effect.flip(launcher(repoLessAuto, factory.client.url))).toMatchObject({
      message: "Factory task requires a repository or project.",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("preserves verified human work and starts autonomous retries at the remote default", () =>
  Effect.gen(function* () {
    const { runner, sql, launched, factory } = yield* setup;
    yield* runner.tick();
    const binding = launched[0]!;
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;
    const checked: string[] = [];
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          threadLaunchLayer(
            (input) =>
              Effect.sync(() => {
                expect(input.workspaceStrategy).toEqual({
                  type: "worktree",
                  branch: lease.branch_name,
                  baseRef: "origin/HEAD",
                  startFromOrigin: true,
                });
                return {
                  threadId: input.threadId!,
                  resumed: false,
                  projection: idleThreadProjection(liveThreadShell(input.threadId!)),
                };
              }),
            ({ projectId, workspaceStrategy }) => {
              if (workspaceStrategy.type !== "worktree") return Effect.die("Expected worktree");
              const { baseRef } = workspaceStrategy;
              checked.push(baseRef);
              return baseRef === "origin/HEAD"
                ? Effect.void
                : Effect.fail(
                    new ThreadLaunchBaseRefError({
                      projectId,
                      projectTitle: "repo",
                      workspaceRoot: import.meta.dirname,
                      baseRef,
                    }),
                  );
            },
          ),
        ),
      ),
    );
    const previous_attempt = { branch_name: lease.previous_attempt.branch_name };
    const retry = { ...binding, lease_json: JSON.stringify({ ...lease, previous_attempt }) };
    yield* launcher(retry, factory.client.url);
    expect(checked).toEqual(["origin/HEAD"]);
    checked.length = 0;
    yield* launcher({ ...retry, autonomy: "human" }, factory.client.url);
    expect(checked).toEqual([previous_attempt.branch_name, "origin/HEAD"]);
    expect(
      yield* Effect.flip(launcher({ ...binding, autonomy: "human" }, factory.client.url)),
    ).toMatchObject({
      _tag: "ThreadLaunchBaseRefError",
      baseRef: lease.previous_attempt.last_verified_head,
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("does not launch or consume a slot on a 204, or pull during draining", () =>
  Effect.gen(function* () {
    const { factory, control, launched, runner, requests } = yield* setup;
    control.noWork = true;
    yield* runner.tick();
    expect(launched).toHaveLength(0);
    expect(yield* factory.inventory).toHaveLength(0);
    yield* factory.reconcile(true);
    yield* runner.tick();
    expect(requests.map((r) => r.path)).toEqual([
      "/v1/environments/lab/reconcile",
      "/v1/leases/claim",
      "/v1/environments/lab/reconcile",
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("resolves an open andon before clearing a thread alert and preserves other sources", () =>
  Effect.gen(function* () {
    const engine = yield* OrchestratorV2;
    const { runner, factory, control, requests, sql, launched } = yield* makeSetup(true, engine);
    yield* runner.tick();
    const id = ThreadId.make(launched[0]!.thread_id);
    control.gate = true;
    yield* sql`INSERT INTO thread_alerts(thread_id,source,triggered_at) VALUES(${id},'agent',${time}),(${id},'liveness',${time})`;
    yield* ThreadAlerts.update(id, "clear").pipe(
      Effect.provideService(Authority.FactoryAuthority, factory),
    );
    expect(requests.find((r) => r.path.endsWith("/gate/resolve"))).toMatchObject({
      path: "/v1/tasks/example/gate/resolve",
      body: { expected_revision: 5, task_revision: 5, option: "go" },
    });
    expect(yield* sql`SELECT source FROM thread_alerts`).toEqual([{ source: "liveness" }]);
    yield* runner.tick();
    expect((yield* engine.getThreadProjection(id)).runs).toMatchObject([
      { userMessageId: "factory:resume:example:6" },
    ]);
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, threadManagementLayer))),
);

it.effect("isolates a missing project while continuing other leases", () =>
  Effect.gen(function* () {
    const { factory, runner, sql, requests, launched } = yield* setup;
    yield* runner.tick();
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,lease_json)
      VALUES('missing',${environmentId},'broken','failed',3,1,'auto','work/broken','{}')`;
    let tries = 0;
    const retry = yield* Pull.make(
      factory,
      () => Effect.die("unexpected command"),
      () => {
        tries++;
        return Effect.fail(invalid("missing project"));
      },
    ).pipe(Effect.provideService(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }));
    yield* retry.tick();
    expect(factory.connected()).toBe(true);
    expect(yield* factory.canContinue(launched[0]!.thread_id)).toBe(true);
    expect(requests.some((r) => r.path === "/v1/tasks/broken/gate")).toBe(true);
    expect(requests.filter((r) => r.path.endsWith("/heartbeat"))).toHaveLength(2);
    yield* retry.tick();
    expect(tries).toBe(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("fences ownership loss before pulls, shutdown and another boot", () =>
  Effect.gen(function* () {
    const loss = yield* Deferred.make<void>();
    const { factory, runner, requests, client, sql } = yield* setup.pipe(
      Effect.provideService(OwnershipLoss, loss),
    );
    yield* runner.tick();
    const count = requests.length;
    yield* Deferred.succeed(loss, undefined);
    expect(factory.draining()).toBe(true);
    expect(factory.connected()).toBe(false);
    yield* runner.tick();
    yield* Effect.flip(factory.reconcile(true));
    yield* Effect.flip(
      Authority.make(client, environmentId).pipe(Effect.provideService(OwnershipLoss, loss)),
    );
    expect(requests).toHaveLength(count);
    expect(yield* sql`SELECT generation FROM factory_boots`).toEqual([{ generation: 1 }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("rejects late agent requests without disturbing run liveness", () =>
  Effect.gen(function* () {
    const { factory, runner, sql, launched } = yield* setup;
    yield* runner.tick();
    const id = ThreadId.make(launched[0]!.thread_id);
    yield* sql`INSERT INTO thread_alerts(thread_id,source,triggered_at) VALUES(${id},'liveness',${time})`;
    for (const state of ["cancelling", "revoked", "stopped", "completed", "shipped"]) {
      yield* sql`UPDATE factory_leases SET state=${state} WHERE thread_id=${id}`;
      yield* sql`INSERT INTO thread_alerts(thread_id,source,triggered_at) VALUES(${id},'agent',${time})`;
      const error = yield* Effect.flip(
        ThreadAlerts.update(id, "needs_human", "Late request").pipe(
          Effect.provideService(Authority.FactoryAuthority, factory),
        ),
      );
      expect(error).toMatchObject({
        _tag: "FactoryError",
        status: 409,
        message: "This Factory lease is no longer active.",
      });
      expect(yield* sql`SELECT source FROM thread_alerts WHERE thread_id=${id}`).toEqual([
        { source: "liveness" },
      ]);
    }
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "refuses a request Factory cannot record and allows only human followups on terminal leases",
  () =>
    Effect.gen(function* () {
      const { factory, runner, sql, launched } = yield* setup;
      yield* runner.tick();
      const id = ThreadId.make(launched[0]!.thread_id);
      factory.disconnect();
      expect((yield* Effect.flip(factory.operator)).status).toBe(403);
      const refused = yield* Effect.flip(
        ThreadAlerts.update(id, "needs_human", "Review").pipe(
          Effect.provideService(Authority.FactoryAuthority, factory),
        ),
      );
      expect(refused).toMatchObject({ status: 409 });
      expect(yield* sql`SELECT reason FROM thread_alerts`).toEqual([]);
      expect(yield* factory.canContinue(id, true)).toBe(false);
      for (const state of ["stopped", "shipped"]) {
        yield* sql`UPDATE factory_leases SET state=${state}, human_resumed_ordinal=NULL`;
        expect(yield* factory.canContinue(id, true)).toBe(true);
        expect(yield* factory.canContinue(id)).toBe(false);
        expect(yield* factory.canContinue(id, { continuationOrdinal: 10 })).toBe(false);
        yield* factory.markHumanResumed(id, 9);
        expect(yield* factory.canContinue(id, { continuationOrdinal: 8 })).toBe(false);
        expect(yield* factory.canContinue(id, { continuationOrdinal: 9 })).toBe(true);
        expect(yield* factory.canContinue(id, { continuationOrdinal: 10 })).toBe(true);
        expect(yield* factory.canContinue(id)).toBe(true);
        // Scheduled tasks must stay blocked even after human resume.
        expect(yield* factory.canContinue(id, false)).toBe(false);
        expect(yield* factory.canContinue(id, { allowHumanResumed: false })).toBe(false);
        // Factory MCP actions must remain fenced even after human resume.
        const stillFenced = yield* Effect.flip(
          ThreadAlerts.update(id, "needs_human", "Late after resume").pipe(
            Effect.provideService(Authority.FactoryAuthority, factory),
          ),
        );
        expect(stillFenced).toMatchObject({ status: 409 });
      }
      // Revoked leases must never allow continuations even if marked.
      yield* sql`UPDATE factory_leases SET state='revoked', human_resumed_ordinal=NULL`;
      yield* factory.markHumanResumed(id, 9);
      expect(yield* factory.canContinue(id, true)).toBe(false);
      expect(yield* factory.canContinue(id, { continuationOrdinal: 10 })).toBe(false);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps the connector dormant without a URL", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const factory = yield* Authority.FactoryAuthority.pipe(
      Effect.provide(Authority.layer),
      Effect.provideService(HostProcess.Environment, {}),
      Effect.provideService(ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(environmentId),
      }),
    );
    expect(factory).toBeUndefined();
    expect(yield* sql`SELECT * FROM factory_boots`).toHaveLength(0);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("never sends finish_linked to Check-In for a bound worker", () =>
  Effect.gen(function* () {
    const { runner, factory, launched } = yield* setup;
    yield* runner.tick();
    const worker = yield* FactoryWorker.makeWithDispatch(
      () => Effect.die("unexpected dispatch"),
      environmentId,
    ).pipe(
      Effect.provideService(Authority.FactoryAuthority, factory),
      Effect.provideService(ProcessRunner, {
        run: ({ command }) =>
          command === "git"
            ? Effect.succeed(successfulProcess)
            : Effect.die("unexpected Check-In write"),
      }),
    );
    yield* worker.settle(launched[0]!.thread_id, time, true);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it("includes immutable chat origin guidance in the worker prompt", () => {
  const prompt = Pull.originPrompt({
    kind: "chat",
    thread_id: "thread-1",
    environment_id: "env-1",
    pr_url: "https://github.com/org/repo/pull/1",
  });
  expect(prompt).toContain("Origin chat: thread thread-1 on environment env-1.");
  expect(prompt).toContain("Origin PR: https://github.com/org/repo/pull/1");
  expect(prompt).toContain("Read the origin chat with t3_thread_read");
});
