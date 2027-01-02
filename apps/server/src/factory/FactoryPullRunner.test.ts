import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as Layer from "effect/Layer";
import { ServerSettingsService } from "../serverSettings.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import {
  expandAssistantCitationsForProvider,
  serializeAssistantCitation,
} from "@t3tools/shared/assistantCitations";
import {
  EnvironmentId,
  MessageId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import { PROVIDER_SEND_TURN_MAX_INPUT_CHARS } from "@t3tools/contracts/chatAttachment";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import { OwnershipLoss } from "../serverActivation.ts";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import { invalid, nowIso } from "./ThreadLedger.ts";
import * as TestClock from "effect/testing/TestClock";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerBootGeneration from "../orchestration-v2/ServerBootGeneration.ts";
import { ThreadLaunchBaseRefError } from "../orchestration-v2/ThreadLaunchService.ts";
import * as Processes from "../processRunner.ts";
import { ProcessRunner } from "../processRunner.ts";
import * as Authority from "./FactoryAuthority.ts";
import {
  FactoryClient,
  type API,
  type Command,
  type ReviewPolicyClaimContext,
} from "./FactoryClient.ts";
import { needsStop } from "./FactoryLiveness.ts";
import { aggregate, latestIso, makeLive, parseGitHeadCommit } from "./FactoryProgress.ts";
import { SessionEnvironment } from "@t3tools/provider-core/server/ProviderAdapter";
import { sessionEnvironment } from "./FactorySession.ts";
import * as Pull from "./FactoryPullRunner.ts";
import * as ThreadAlerts from "./ThreadAlerts.ts";
import {
  projectMessage,
  serveFactory,
  threadLaunchLayer,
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
  phase: "active",
  turn: {
    id: "turn-2",
    task_id: "example",
    turn_seq: 2,
    state: "active",
    role: "execute",
    brief: "Apply the decision",
    reuse_thread: false,
  },
  prior_turns: [] as Record<string, unknown>[],
  reuse_thread: false,
  disallowed_tools: [] as string[],
  provider_hint: "",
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
  },
  previous_attempt: {
    transcript_ref: "private:first",
    last_verified_head: "a".repeat(40),
    branch_name: "work/example-1",
    checkpoint_ref: "private:checkpoint",
    failure_summary: "No progress",
  },
};

const stubProcess: ProcessRunner["Service"] = { run: () => Effect.succeed(successfulProcess) };

const makeSetup = Effect.fn("FactoryTest.setup")(function* (
  operator = false,
  slots = 1,
  launchProbe?: {
    started: Deferred.Deferred<void>;
    release: Deferred.Deferred<void>;
    current: { value: number; max: number };
  },
  processRunner = stubProcess,
) {
  const sql = yield* SqlClient.SqlClient;
  const requests: { path: string; body: Record<string, unknown>; auth: string | undefined }[] = [];
  const control = {
    claim: structuredClone(lease),
    ownership: "owned",
    receipt: {} as Pick<API["Ownership"], "accepted_seq" | "cancel_requested">,
    validate: "owned",
    validateStatus: 200,
    expires: deadline,
    heartbeatExpires: deadline,
    failHeartbeat: false,
    uncertain: false,
    noWork: false,
    claimLeaseId: lease.lease_id,
    claimLeaseIds: [] as string[],
    released: false,
    lane: "repair",
    sourceKind: "manual",
    sameTurn: false,
    commands: [] as Command[],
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
    if (path.endsWith("/claim")) {
      if (control.noWork) {
        return HttpServerResponse.empty({ status: 204 });
      }
      const id = control.claimLeaseIds.shift() ?? control.claimLeaseId;
      return send({
        ...control.claim,
        lease_id: id,
        turn: {
          ...control.claim.turn,
          id: control.sameTurn || id === lease.lease_id ? control.claim.turn.id : "turn-" + id,
        },
        task: { ...control.claim.task, lane: control.lane, source_kind: control.sourceKind },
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
        ...(control.released ? { task: { id: lease.task.id, state: "ready" } } : {}),
        lease_expires_at: control.heartbeatExpires,
      });
    }
    if (path.endsWith("/validate"))
      return send(
        { ownership: control.validate, lease_expires_at: control.expires },
        { status: control.validateStatus },
      );
    if (path.endsWith("/end"))
      return send({
        task: { ...lease.task, state: "done" },
        turn_id: path.split("/").at(-2),
        ending: body.ending,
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
        yield* thread(b.thread_id).pipe(Effect.provideService(SqlClient.SqlClient, sql));
        return undefined;
      }),
  ).pipe(Effect.provideService(ProcessRunner, processRunner));
  return { factory, runner, client, control, launched, commands, requests, sql };
});
const setup = makeSetup();

const worker = Effect.gen(function* () {
  const fixture = yield* makeSetup(true);
  const { runner, launched, control, sql } = fixture;
  yield* runner.tick();
  control.noWork = true;
  const id = ThreadId.make(launched[0]!.thread_id);
  const turn = (ordinal: number, status: string, completed: string | null = null) =>
    sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
      VALUES(${"turn-" + ordinal},${id},${ordinal},'codex',${status},${time},${completed},'{}')`;
  return { ...fixture, id, turn };
});

it("compares timestamps by instant and ignores malformed Git observations", () => {
  const head = "a".repeat(64);
  const offset = "2025-12-31T16:00:00-08:00";
  expect(latestIso("", undefined, null, "invalid", "2025-12-31T23:59:59Z", offset)).toBe(time);
  expect(parseGitHeadCommit(`${head} ${offset}`)).toEqual({ head, lastCommitAt: time });
  expect(parseGitHeadCommit(`abc ${time}`)).toEqual({});
  expect(parseGitHeadCommit(`${head} 123`)).toEqual({});
  expect(parseGitHeadCommit("{}")).toEqual({});
});

it.effect("counts only work on the current lease, including child activity and live output", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(time));
    const { runner, requests, sql, turn, id, control, factory } = yield* worker;
    const hub = yield* CommandOutputHub.CommandOutputHub;
    const runId = RunId.make("turn-1");
    yield* turn(1, "running");
    const beat = Effect.gen(function* () {
      yield* runner.wake(id);
      return requests.at(-1)!.body;
    });
    const advance = Effect.gen(function* () {
      yield* TestClock.adjust("1 second");
      return yield* nowIso;
    });
    expect(yield* beat).not.toHaveProperty("last_progress_at");
    for (const streaming of [true, false]) {
      const at = yield* advance;
      yield* projectMessage(id, "reply", streaming ? "start" : "done", {
        role: "assistant",
        createdBy: "agent",
        streaming,
        runId,
        updatedAt: DateTime.makeUnsafe(at),
      });
      expect(yield* beat).toMatchObject({ last_progress_at: at });
    }

    const itemAt = yield* advance;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
      VALUES('cmd',${id},${runId},1,'command_execution','running',${itemAt},'{}')`;
    expect(yield* beat).toMatchObject({ last_progress_at: itemAt });
    const streamAt = yield* advance;
    yield* hub.append({ threadId: id, itemId: TurnItemId.make("cmd"), chunk: "building" });
    expect(yield* beat).toMatchObject({ last_progress_at: streamAt });
    yield* TestClock.adjust("10 minutes");
    yield* projectMessage(id, "nudge", "Continue", { runId, updatedAt: yield* DateTime.now });
    for (const type of ["user_message", "error", "notification", "system_notice"]) {
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
        VALUES(${type},${id},${runId},2,${type},'completed',${yield* nowIso},'{}')`;
    }
    yield* runner.tick();
    expect(requests.at(-1)?.body).toMatchObject({
      run_status: "running",
      last_progress_at: streamAt,
    });
    expect((yield* factory.binding(id))?.progress).toBe(streamAt);

    const child = ThreadId.make("child");
    const agentAt = yield* advance;
    yield* sql`INSERT INTO orchestration_v2_projection_subagents
      (subagent_id,thread_id,run_id,parent_node_id,provider,child_thread_id,origin,status,updated_at,payload_json)
      VALUES('agent',${id},${runId},'node','codex',${child},'native','completed',${agentAt},'{}')`;
    expect(yield* beat).toMatchObject({ last_progress_at: agentAt });
    const messageAt = yield* advance;
    yield* projectMessage(child, "child-reply", "progress", {
      role: "assistant",
      createdBy: "agent",
      updatedAt: DateTime.makeUnsafe(messageAt),
    });
    expect(yield* beat).toMatchObject({ last_progress_at: messageAt });
    const childAt = yield* advance;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,ordinal,type,status,updated_at,payload_json)
      VALUES('tool',${child},1,'dynamic_tool','completed',${childAt},'{}')`;
    expect(yield* beat).toMatchObject({ last_progress_at: childAt });
    const captured = yield* advance;
    yield* sql`INSERT INTO orchestration_v2_projection_checkpoints
      (checkpoint_id,thread_id,scope_id,run_id,node_id,ordinal_within_scope,status,captured_at,payload_json)
      VALUES('checkpoint',${id},'scope',${runId},'node',1,'captured',${captured},'{}')`;
    expect(yield* beat).toMatchObject({ last_progress_at: captured });

    yield* sql`UPDATE orchestration_v2_projection_turn_items SET status='completed' WHERE turn_item_id='cmd'`;
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id=${runId}`;
    const binding = (yield* factory.binding(id))!;
    yield* factory.endTurn(binding, { ending: "sleep", duration_seconds: 30 });
    control.claim.prior_turns = [(yield* Authority.readClaim(binding)).turn];
    control.claim.reuse_thread = true;
    control.claim.attempt_num++;
    control.claimLeaseId = "next";
    control.noWork = false;
    yield* runner.tick();
    expect(requests.at(-1)?.body).not.toHaveProperty("last_progress_at");
    const requested = yield* advance;
    yield* turn(2, "running");
    yield* sql`UPDATE orchestration_v2_projection_runs SET requested_at=${requested} WHERE run_id='turn-2'`;
    yield* projectMessage(id, "unscoped", "old", { role: "assistant", createdBy: "agent" });
    yield* sql`UPDATE orchestration_v2_projection_turn_items SET updated_at=${requested} WHERE turn_item_id='cmd'`;
    yield* TestClock.adjust("1 minute");
    yield* runner.tick();
    expect(requests.at(-1)?.body).toMatchObject({ run_status: "running", cycles: [] });
    expect(requests.at(-1)?.body).not.toHaveProperty("last_progress_at");
    const newAt = yield* advance;
    yield* hub.append({ threadId: id, itemId: TurnItemId.make("next-cmd"), chunk: "working" });
    expect(yield* beat).toMatchObject({ last_progress_at: newAt });
  }).pipe(
    Effect.provide(
      CommandOutputHub.layer.pipe(
        Layer.provideMerge(EventSink.layer),
        Layer.provideMerge(Layer.merge(EventStore.layer, ProjectionStore.layer)),
        Layer.provideMerge(Layer.merge(Sqlite.layerMemory, NodeCrypto.layerDigest)),
      ),
    ),
  ),
);

it.effect("drains revoked idle leases before recounting slots", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, 1);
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

it.effect("reclaims the slot of a revoked lease that will not stop within 10 minutes", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(time));
    const { runner, control, sql, factory, turn, id, requests } = yield* worker;
    yield* turn(1, "running");
    yield* sql`UPDATE factory_leases SET state='revoked', pending_json='{}' WHERE thread_id=${id}`;
    control.noWork = false;
    control.claimLeaseId = "replacement";
    const claims = () => requests.filter((r) => r.path.endsWith("/claim")).length;
    const before = claims();
    yield* runner.tick();
    expect(yield* factory.binding(id)).toMatchObject({
      state: "revoked",
      revoked_at: Date.parse(time),
    });
    yield* TestClock.adjust("599 seconds");
    yield* runner.tick();
    expect((yield* factory.binding(id))?.state).toBe("revoked");
    expect(claims()).toBe(before);

    yield* TestClock.adjust("1 second");
    yield* runner.tick();
    expect(yield* factory.binding(id)).toMatchObject({ state: "stopped", pending_json: null });
    expect(claims()).toBe(before + 1);
    expect(yield* factory.inventory).toMatchObject([{ lease_id: "replacement" }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("holds a lease open for its own work only, and never for work of an earlier boot", () =>
  Effect.gen(function* () {
    const { sql, turn, id } = yield* worker;
    const boot = 2;
    const live = yield* makeLive.pipe(
      Effect.provideService(ServerBootGeneration.ServerBootGeneration, boot),
    );
    const untracked = yield* makeLive;
    yield* turn(1, "completed");
    yield* turn(2, "completed");
    yield* sql`UPDATE orchestration_v2_projection_runs SET provider_thread_id='shared'`;
    const sources = {
      tool: (run: string, stamp: number | null) =>
        sql`INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json,boot_generation)
          VALUES('row',${id},${run},1,'command_execution','running',${time},'{}',${stamp})`,
      continuation: (run: string) =>
        sql`INSERT INTO orchestration_v2_effect_outbox
          (effect_id,command_id,thread_id,effect_type,payload_json,status,available_at,created_at,updated_at)
          VALUES('row','row',${id},'provider-runtime.continue',${JSON.stringify({ sourceRunId: run })},
            'pending',${time},${time},${time})`,
      subagent: (run: string, stamp: number | null, origin = "provider_native") =>
        sql`INSERT INTO orchestration_v2_projection_subagents
          (subagent_id,thread_id,run_id,parent_node_id,provider,origin,status,updated_at,payload_json,boot_generation)
          VALUES('row',${id},${run},'node','codex',${origin},'running',${time},'{}',${stamp})`,
      background: (run: string | undefined, stamp: number | null) =>
        sql`INSERT INTO orchestration_v2_projection_provider_threads
          (provider_thread_id,thread_id,provider,status,updated_at,payload_json,boot_generation)
          VALUES('shared',${id},'codex','idle',${time},
            ${JSON.stringify({ pendingBackgroundTasks: [{ kind: "background_task", runId: run }] })},${stamp})`,
      request: (run: string, stamp: number | null, capability = "live") =>
        sql`INSERT INTO orchestration_v2_projection_nodes
          (node_id,thread_id,run_id,root_node_id,kind,status,payload_json)
          VALUES('row',${id},${run},'row','tool','waiting','{}')`.pipe(
          Effect.andThen(sql`INSERT INTO orchestration_v2_projection_runtime_requests
          (runtime_request_id,thread_id,node_id,kind,status,created_at,payload_json,boot_generation)
          VALUES('row',${id},'row','command','pending',${time},
            ${JSON.stringify({ responseCapability: { type: capability } })},${stamp})`),
        ),
    };
    const clear = Effect.forEach(
      ["turn_items", "subagents", "provider_threads", "nodes", "runtime_requests"],
      (table) => sql`DELETE FROM ${sql("orchestration_v2_projection_" + table)}`,
    ).pipe(Effect.andThen(sql`DELETE FROM orchestration_v2_effect_outbox`));
    const holds = Effect.fnUntraced(function* (
      insert: Effect.Effect<unknown, SqlError.SqlError>,
      previousRunOrdinal = 1,
      read: typeof live = live,
    ) {
      yield* insert;
      const held = needsStop(yield* read(id, previousRunOrdinal));
      yield* clear;
      return held;
    });

    expect(needsStop(yield* live(id, 1))).toBe(false);
    for (const [name, insert] of Object.entries(sources)) {
      expect(yield* holds(insert("turn-2", boot)), name).toBe(true);
      expect(yield* holds(insert("turn-1", boot)), `${name} of an earlier turn`).toBe(false);
    }
    for (const name of ["tool", "subagent", "background", "request"] as const) {
      expect(yield* holds(sources[name]("turn-2", boot - 1)), `${name} before restart`).toBe(false);
      expect(yield* holds(sources[name]("turn-2", null)), `${name} before upgrade`).toBe(false);
      expect(yield* holds(sources[name]("turn-2", null), 1, untracked), `${name} untracked`).toBe(
        true,
      );
    }
    // A message answers this request and a child thread runs this delegation: neither needs the
    // process that started it.
    for (const stamp of [boot - 1, null]) {
      expect(yield* holds(sources.request("turn-2", stamp, "message"))).toBe(true);
      expect(yield* holds(sources.subagent("turn-2", stamp, "app_owned"))).toBe(true);
    }
    // A job that names no run belongs to this lease only when no earlier lease used the thread.
    expect(yield* holds(sources.background(undefined, boot))).toBe(false);
    expect(yield* holds(sources.background(undefined, boot), 0)).toBe(true);
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='queued' WHERE run_id='turn-1'`;
    expect(needsStop(yield* live(id, 1))).toBe(false);
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='queued' WHERE run_id='turn-2'`;
    expect(needsStop(yield* live(id, 1))).toBe(true);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("drains a revoked lease whose thread row is absent", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, 1);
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

it.effect("counts a launching lease toward its slot", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, 1);
    const { runner, control, requests, sql, launched } = fixture;
    control.noWork = true;
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,lease_json)
      VALUES('launching',${environmentId},'example','lease-2',49,2,'auto','work/example-2',${JSON.stringify(lease)})`;
    yield* runner.tick();
    expect(launched).toHaveLength(1);
    expect(requests.filter((r) => r.path.endsWith("/claim"))).toHaveLength(0);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps an active lease enforcing its slot after restart", () =>
  Effect.gen(function* () {
    const fixture = yield* makeSetup(false, 1);
    const { runner, client, control, requests } = fixture;
    yield* runner.tick();
    control.noWork = true;
    const restart = yield* restartRunner(client);
    const before = requests.filter((r) => r.path.endsWith("/claim")).length;
    yield* restart.runner.tick();
    expect(requests.filter((r) => r.path.endsWith("/claim"))).toHaveLength(before);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("launches multiple claimed leases concurrently", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const current = { value: 0, max: 0 };
    const fixture = yield* makeSetup(false, 2, { started, release, current });
    fixture.control.claimLeaseIds = ["lease-a", "lease-b"];
    const fiber = yield* Effect.forkChild(fixture.runner.tick());
    yield* Deferred.await(started);
    expect(current.max).toBe(2);
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(fiber);
    expect(fixture.launched).toHaveLength(2);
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
    expect(requests.slice(4).map((r) => r.path)).toEqual([]);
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
    expect(requests.findLast((r) => r.path.endsWith("/reconcile"))?.body).toMatchObject({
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
      run_status: "stopped",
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

it.effect(
  "samples the active worktree, scopes cached wakes to its path and replays both times after restart",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse(time));
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const cwd = `${root}/work`;
      const processes = yield* ProcessRunner;
      const git = Effect.fn("FactoryTest.git")(function* (at: string, ...args: string[]) {
        const result = yield* processes.run({
          command: "git",
          cwd,
          args: ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
          env: { GIT_COMMITTER_DATE: at },
        });
        expect(result.code, result.stderr).toBe(0);
      });
      yield* fs.makeDirectory(cwd);
      yield* git(time, "init", "-b", "main");
      yield* fs.writeFileString(`${cwd}/file`, "base");
      yield* git(time, "add", "file");
      yield* git(time, "commit", "-m", "base");
      const linked = `${root}/linked`;
      yield* git(time, "worktree", "add", "--detach", linked);
      let calls = 0;
      const { runner, sql, launched, requests, control, factory, client } = yield* makeSetup(
        false,
        1,
        undefined,
        {
          run: (input: Processes.ProcessRunInput) => {
            calls++;
            return processes.run(input);
          },
        },
      );
      yield* runner.tick();
      const id = launched[0]!.thread_id;
      const setPath = (path: string | null) =>
        sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_object('worktreePath',${path})
        WHERE thread_id=${id}`;
      const tick = Effect.gen(function* () {
        yield* TestClock.adjust("1 minute");
        yield* runner.tick();
        return requests.at(-1)!.body;
      });
      yield* setPath(root);
      expect(yield* tick).not.toHaveProperty("last_commit_at");
      yield* setPath(cwd);
      expect(yield* tick).toMatchObject({ last_commit_at: time });
      const before = calls;
      yield* runner.wake(id);
      expect(requests.at(-1)?.body).toMatchObject({ last_commit_at: time });
      yield* setPath(null);
      yield* runner.wake(id);
      expect(requests.at(-1)?.body).not.toHaveProperty("last_commit_at");
      expect(calls).toBe(before);
      yield* setPath(cwd);
      yield* fs.writeFileString(`${cwd}/file`, "changed");
      const changed = yield* tick;
      expect(changed).toMatchObject({ last_progress_at: yield* nowIso, last_commit_at: time });
      expect((yield* tick).last_progress_at).toBe(changed.last_progress_at);

      const commitAt = yield* nowIso;
      yield* git(commitAt, "commit", "-am", "change");
      yield* setPath(linked);
      expect(yield* tick).toMatchObject({ last_commit_at: time });
      yield* setPath(cwd);
      yield* runner.wake(id);
      expect(requests.at(-1)?.body).not.toHaveProperty("last_commit_at");

      control.failHeartbeat = true;
      const pending = yield* tick;
      expect(pending).toMatchObject({ last_progress_at: yield* nowIso, last_commit_at: commitAt });
      expect(JSON.parse((yield* factory.binding(id))!.pending_json!)).toEqual(pending);
      control.failHeartbeat = false;
      yield* setPath(null);
      const restart = yield* restartRunner(client);
      yield* restart.runner.tick();
      expect(requests.at(-1)?.body).toEqual({ ...pending, boot_generation: 2 });
    }).pipe(
      Effect.provide(
        Layer.merge(
          Sqlite.layerMemory,
          Processes.layer.pipe(Layer.provideMerge(NodeServices.layer)),
        ),
      ),
    ),
);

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
      run_status: "stopped",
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
    expect(JSON.parse(row!.pending_json!)).toMatchObject({ run_status: "stopped", seq: 2 });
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

it.effect("denies a continuation only when Factory says the lease is gone", () =>
  Effect.gen(function* () {
    const { runner, client, control, launched, sql, factory: first } = yield* setup;
    yield* runner.tick();
    const id = launched[0]!.thread_id;
    const factory = yield* Authority.make(client, environmentId);
    const check = factory.checkContinuation(id);
    expect(yield* factory.checkContinuation("personal")).toBe("allow");
    expect(yield* check).toBe("retry");
    yield* factory.reconcile();
    expect(yield* check).toBe("allow");

    control.validate = "revoked";
    expect(yield* check).toBe("deny");
    for (const [status, verdict] of [
      [404, "deny"],
      [409, "deny"],
      [410, "deny"],
      [500, "retry"],
      [503, "retry"],
    ] as const) {
      yield* factory.reconcile();
      control.validateStatus = status;
      expect(yield* check, String(status)).toBe(verdict);
    }
    // An unanswered check suspends the lease until Factory confirms it again.
    control.validateStatus = 200;
    control.validate = "owned";
    expect(factory.uncertain(launched[0]!.lease_id)).toBe(true);
    expect(yield* check).toBe("retry");
    yield* factory.reconcile();
    expect(yield* check).toBe("allow");
    for (const state of ["cancelling", "revoked"]) {
      yield* sql`UPDATE factory_leases SET state=${state}`;
      expect(yield* check).toBe("deny");
    }
    yield* sql`UPDATE factory_leases SET state='stopped'`;
    expect(yield* check).toBe("deny");
    expect(yield* factory.checkContinuation(id, true)).toBe("allow");
    yield* first.markHumanResumed(id, 4);
    expect(yield* check).toBe("allow");
    expect(yield* factory.checkContinuation(id, { continuationOrdinal: 3 })).toBe("deny");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("publishes the new lease and ship permission before each reused turn dispatch", () =>
  Effect.gen(function* () {
    const { factory, runner, control, launched } = yield* setup;
    control.claim.turn.role = "plan";
    control.claim.disallowed_tools = ["ship"];
    yield* runner.tick();
    const threadId = launched[0]!.thread_id;
    const environments: (Record<string, string> | undefined)[] = [];
    const reused = yield* Pull.make(
      factory,
      (cmd) =>
        Effect.gen(function* () {
          if (cmd.type === "thread.metadata.update" && cmd.threadId === threadId) {
            return { sequence: environments.length, storedEvents: [] };
          }
          if (cmd.type !== "message.dispatch" || cmd.threadId !== threadId)
            return yield* Effect.die("Expected a turn on the same thread");
          const current = (yield* factory.binding(threadId).pipe(Effect.orDie))!;
          if (control.claim.turn.role === "execute") {
            expect(cmd.text).toContain("enabled and verified on real traffic or workloads");
            expect(cmd.text).toContain("wait_for.after_wait_items");
            expect(cmd.text).toContain('wait_for.after_wait_role to "rollout"');
            expect(cmd.text).toContain("follow_up_task_id");
          } else if (control.claim.turn.role === "rollout") {
            expect(cmd.text).toContain("Post-release rollout and verification turn");
            expect(cmd.text).toContain("enable the feature flag");
            expect(cmd.text).toContain("follow-up contract PR");
            expect(cmd.text).toContain('ending="ship") and a fresh wait_for');
            expect(cmd.text).toContain("end to end on live traffic or real workloads");
            expect(cmd.text).toContain('ending="done") with evidence');
          } else if (control.claim.turn.role === "emergency") {
            expect(cmd.text).toContain("incident_key: incident");
            expect(cmd.text).toContain("t3_factory_alarm");
            expect(cmd.text).toContain("t3_factory_turn_end");
            expect(cmd.text).not.toContain("FACTORY_FENCING_TOKEN");
          }
          environments.push(yield* Authority.sessionVariables(current, factory.client.url));
          return { sequence: environments.length, storedEvents: [] };
        }),
      () => Effect.die("Unexpected new thread"),
    ).pipe(Effect.provideService(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }));
    for (const role of ["execute", "emergency", "rollout", "plan"]) {
      const old = (yield* factory.binding(threadId))!;
      const prior = (yield* Authority.readClaim(old)).turn;
      yield* factory.endTurn(old, { ending: "sleep", duration_seconds: 30 });
      control.claimLeaseId = role;
      control.claim.fencing_token++;
      control.claim.attempt_num++;
      control.claim.turn.role = role;
      control.claim.turn.turn_seq++;
      control.claim.prior_turns = [prior];
      control.claim.reuse_thread = true;
      control.claim.disallowed_tools = [];
      control.claim.task = {
        ...lease.task,
        ...(role === "emergency" ? { incident_key: "incident" } : {}),
      };
      yield* reused.tick();
    }
    expect(environments).toEqual([
      expect.objectContaining({ FACTORY_LEASE_ID: "execute", FACTORY_FENCING_TOKEN: "50" }),
      expect.objectContaining({
        FACTORY_TASK_ID: "example",
        FACTORY_LEASE_ID: "emergency",
        FACTORY_FENCING_TOKEN: "51",
        FACTORY_INCIDENT_KEY: "incident",
      }),
      expect.objectContaining({ FACTORY_LEASE_ID: "rollout", FACTORY_FENCING_TOKEN: "52" }),
      undefined,
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const capturePrompt = Effect.fnUntraced(function* (
  binding: Authority.Binding,
  processRunner = stubProcess,
) {
  let prompt = "";
  const launcher = yield* Pull.makeLauncher.pipe(
    Effect.provide(
      Layer.mergeAll(
        ServerSettingsService.layerTest({}),
        NodeFileSystem.layer,
        Layer.succeed(ProcessRunner, processRunner),
        threadLaunchLayer((input) =>
          Effect.sync(() => {
            prompt = input.initialMessage!.text;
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
  yield* launcher(binding);
  return prompt;
});

it.effect("grants the one-approval runway from the claim, and typed pauses to every turn", () =>
  Effect.gen(function* () {
    const { runner, sql, launched } = yield* setup;
    yield* runner.tick();
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;
    const promptFor = (claim: { grant?: string; task?: object; role?: string; tools?: string[] }) =>
      capturePrompt({
        ...launched[0]!,
        lease_json: JSON.stringify({
          ...lease,
          ...(claim.grant ? { execution_grant: claim.grant } : {}),
          disallowed_tools: claim.tools ?? [],
          turn: { ...lease.turn, role: claim.role ?? "execute" },
          task: { ...lease.task, ...claim.task },
        }),
      });
    const runway = "One-Approval Autonomous Runway";
    const granted = { execution_grant: "autonomous_to_done" };
    const human = { autonomy: "human" };

    const autonomous = yield* promptFor({ grant: "autonomous_to_done", task: human });
    for (const part of [
      runway,
      "merge, deploy or canary",
      "review_soft_cap = 2",
      "review_hard_cap = 6",
      "extend_review_round: true",
      "constrained reduce turn",
      'pause_kind: "mess_report", what_broke, blast_radius, question',
      'pause_kind: "requested_checkin"',
      "mess_report, requested_checkin, plan_approval, customer_cost, founder_gate, blocked_external",
    ])
      expect(autonomous).toContain(part);
    expect(autonomous).not.toContain("maximum of 3");
    expect(autonomous).not.toContain("hard ceiling of 3");

    // The claim is what this turn may do now, so it outranks the stored grant and the autonomy.
    const withheld = yield* promptFor({ grant: "none", task: granted });
    expect(withheld).not.toContain(runway);
    expect(withheld).toContain("typed pause_kind: mess_report");
    expect(yield* promptFor({ task: { ...human, ...granted } })).toContain(runway);
    expect(yield* promptFor({ task: { execution_grant: "none" } })).not.toContain(runway);
    expect(yield* promptFor({})).toContain(runway);
    expect(yield* promptFor({ task: human })).not.toContain(runway);
    expect(yield* promptFor({ role: "emergency", task: granted })).not.toContain(runway);

    const plan = yield* promptFor({ role: "plan", grant: "autonomous_to_done" });
    expect(plan).toContain(runway);
    expect(plan).not.toContain("full autonomy to build");
    expect(plan).toContain("Shipping is disabled for this turn.");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const launchReview = Effect.fnUntraced(function* (
  binding: Authority.Binding,
  repo?: { root: string; head: string; runner: ProcessRunner["Service"] },
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES('repo','repo',${repo?.root ?? import.meta.dirname},'[]',${time},${time})`;
  let prompt = "";
  const launcher = yield* Pull.makeLauncher.pipe(
    Effect.provide(
      Layer.mergeAll(
        ServerSettingsService.layerTest({}),
        NodeFileSystem.layer,
        Layer.succeed(ProcessRunner, repo?.runner ?? stubProcess),
        threadLaunchLayer((input) =>
          Effect.sync(() => {
            expect(input.runtimeMode).toBe("full-access");
            if (repo)
              expect(input.workspaceStrategy).toMatchObject({
                type: "worktree",
                baseRef: repo.head,
                startFromOrigin: false,
              });
            prompt = input.initialMessage!.text;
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
  yield* launcher(binding);
  return prompt;
});

it.effect("keeps the builder and reviewer in separate chats across repairs and re-reviews", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const remote = `${root}/remote`;
    const repo = `${root}/repo`;
    const worktree = `${root}/review`;
    const processes = yield* ProcessRunner;
    const git = Effect.fnUntraced(function* (cwd: string, ...args: string[]) {
      const result = yield* processes.run({
        command: "git",
        cwd,
        args: ["-c", "user.name=Test", "-c", "user.email=test@example.test", ...args],
      });
      expect(result.code, result.stderr).toBe(0);
      return result.stdout.trim();
    });
    yield* git(root, "init", "-b", "main", remote);
    yield* git(remote, "commit", "--allow-empty", "-m", "base");
    yield* git(root, "clone", remote, repo);
    yield* git(remote, "switch", "-c", "change");
    const commit = Effect.fnUntraced(function* (text: string) {
      yield* fs.writeFileString(`${remote}/change.txt`, text);
      yield* git(remote, "add", "change.txt");
      yield* git(remote, "commit", "-m", "change");
      return yield* git(remote, "rev-parse", "HEAD");
    });
    const first = yield* commit("initial change\n" + "x".repeat(30_000));
    const { runner, factory, launched, control, commands, requests, sql } = yield* makeSetup(
      false,
      1,
      undefined,
      processes,
    );
    yield* runner.tick();
    const builder = (yield* factory.binding(launched[0]!.thread_id))!;
    const execute = (yield* Authority.readClaim(builder)).turn;
    yield* factory.endTurn(builder, { ending: "ship", pr_number: 7 });

    const policy: ReviewPolicyClaimContext = {
      mode: "shadow",
      depth: "deep",
      registry_role: "review",
      timeout_seconds: 600,
      matched_paths: ["src/check.ts"],
      is_rereview: false,
      round: 1,
      max_rounds: 2,
      redesign_count: 0,
      max_redesigns: 1,
      pr_number: 7,
      pr_url: "https://example.test/pull/7",
      reviewed_head_sha: first,
    };
    const advance = (id: string, role: string, reuse: boolean) => {
      control.claimLeaseId = id;
      control.claim.attempt_num++;
      control.claim.fencing_token++;
      control.claim.turn.turn_seq++;
      control.claim.turn.role = role;
      control.claim.reuse_thread = reuse;
      control.claim.turn.reuse_thread = reuse;
    };
    advance("first-review", "review", false);
    control.claim.prior_turns = [execute];
    Object.assign(control.claim, { review_policy: policy, read_only: true });
    yield* runner.tick();
    expect(launched).toHaveLength(2);
    const reviewer = (yield* factory.binding("factory-turn-turn-first-review"))!;
    const claim = yield* Authority.readClaim(reviewer);
    expect(Authority.canShip(claim)).toBe(false);
    expect(yield* Authority.sessionVariables(reviewer, factory.client.url)).toBeUndefined();
    expect(
      yield* Effect.flip(factory.endTurn(reviewer, { ending: "ship", pr_number: 7 })),
    ).toMatchObject({ message: "Shipping is disabled for this turn." });
    expect(requests.filter((request) => request.path.endsWith("/end"))).toHaveLength(1);
    const prompt = yield* launchReview(reviewer, { root: repo, head: first, runner: processes });
    expect(prompt).toContain("change.txt |");
    expect(prompt).toContain("+initial change");
    expect(prompt).toContain("[Truncated.");
    expect(prompt.length).toBeLessThan(29_000);
    yield* git(repo, "worktree", "add", "-b", "review", worktree, first);
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=${JSON.stringify({ worktreePath: worktree })}
      WHERE thread_id=${reviewer.thread_id}`;
    for (const part of [
      "read-only code review turn",
      "Do NOT edit files, commit, push, or ship",
      "PR #7",
      policy.pr_url!,
      policy.reviewed_head_sha!,
      "deep",
      "src/check.ts",
      "Round 1/2",
      "Shadow mode",
      "approve",
      "repair",
      "redesign",
      "escalate_human",
      "soft cap of 2 rounds",
      "review_soft_cap = 2",
      "review_hard_cap = 6",
      "root_cause_class",
      "versus_base",
      "disposition",
      "extend_review_round: true and review_extension_reason",
      "constrained reduce turn",
      `[${builder.thread_id}](`,
    ])
      expect(prompt).toContain(part);
    expect(prompt).not.toContain("hard ceiling of 3");
    expect(prompt).not.toContain("Re-review scope");
    expect(prompt).not.toContain("Use needs_human");
    expect(prompt).not.toContain("Autonomous Runway");
    yield* factory.endTurn(reviewer, {
      ending: "repair",
      finding: { file: "src/check.ts", line: 3, repro: "Run checks", fix_plan: "Restore guard" },
    });

    advance("fix", "repair", true);
    control.claim.prior_turns = [claim.turn, execute];
    Object.assign(control.claim.turn, { reuse_thread_role: "review" });
    Object.assign(control.claim, {
      reuse_thread_role: "execute",
      review_policy: undefined,
      read_only: false,
    });
    yield* runner.tick();
    expect(commands.at(-1)).toMatchObject({
      type: "message.dispatch",
      threadId: builder.thread_id,
    });
    const repair = (yield* factory.binding(builder.thread_id))!;
    expect(yield* Authority.sessionVariables(repair, factory.client.url)).toMatchObject({
      FACTORY_LEASE_ID: "fix",
    });
    const fixed = (yield* Authority.readClaim(repair)).turn;
    yield* factory.endTurn(repair, { ending: "ship", pr_number: 7 });

    advance("second-review", "review", true);
    control.claim.prior_turns = [execute, fixed, claim.turn];
    const second = yield* commit("revised change\n");
    Object.assign(control.claim, {
      reuse_thread_role: "review",
      read_only: true,
      review_policy: { ...policy, reviewed_head_sha: second },
    });
    yield* runner.tick();
    expect(yield* git(worktree, "rev-parse", "HEAD")).toBe(second);
    expect(yield* git(repo, "rev-parse", "review")).toBe(first);
    expect(yield* fs.readFileString(`${worktree}/change.txt`)).toBe("revised change\n");
    expect(commands.at(-1)).toMatchObject({ text: expect.stringContaining("+revised change") });
    expect(launched).toHaveLength(2);
    expect(commands.at(-2)).toMatchObject({
      type: "thread.runtime-mode.set",
      threadId: reviewer.thread_id,
      runtimeMode: "full-access",
    });
    expect(commands.at(-1)).toMatchObject({
      type: "message.dispatch",
      threadId: reviewer.thread_id,
      text: expect.stringContaining(
        "Re-review scope: verify whether the prior finding is fixed and whether the fix introduced any new P0/P1 regression. Do not move goalposts.",
      ),
    });

    const active = (yield* factory.binding(reviewer.thread_id))!;
    yield* factory.endTurn(active, { ending: "approve", reviewed_head_sha: second });
    yield* fs.writeFileString(`${worktree}/change.txt`, "local edit");
    const count = commands.length;
    advance("moved", "review", true);
    Object.assign(control.claim, { review_policy: { ...policy, reviewed_head_sha: first } });
    yield* runner.tick();
    expect(commands).toHaveLength(count);
    expect(requests.findLast((request) => request.path.endsWith("/heartbeat"))?.body).toMatchObject(
      {
        error_code: "launch_failed",
        error_message: "Could not switch a clean review worktree to the reviewed commit.",
      },
    );
    expect(yield* fs.readFileString(`${worktree}/change.txt`)).toBe("local edit");
  }).pipe(
    Effect.provide(
      Layer.merge(Sqlite.layerMemory, Processes.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
  ),
);

it.effect.each([
  { role: "repair", target: "builder", expected: "fix" },
  { role: "execute", target: "repair", expected: "fix" },
  { role: "review", target: null, expected: "review" },
  { role: "execute", target: "", expected: "plan" },
  { role: "custom", target: "execute", expected: "fix" },
  { role: "repair", target: "plan", expected: "plan" },
])(
  "resumes $role with nested target $target in the right local chat",
  ({ role, target, expected }) =>
    Effect.gen(function* () {
      const { runner, control, commands } = yield* setup;
      control.claim.turn.role = role;
      control.claim.turn.turn_seq = 8;
      control.claim.reuse_thread = true;
      Object.assign(control.claim.turn, { reuse_thread_role: target });
      control.claim.prior_turns = ["execute", "repair", "plan", "review", "repair"].map(
        (prior, i) => ({
          ...lease.turn,
          id: "prior-" + i,
          turn_seq: role === "review" && prior === "plan" ? 6 : i + 1,
          thread_id: ["original", "fix", "plan", "review", "remote"][i],
          environment_id: i === 4 ? "other" : environmentId,
          role: prior,
        }),
      );
      yield* runner.tick();
      expect(commands.at(-1)).toMatchObject({ type: "message.dispatch", threadId: expected });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("starts a scoped review in a fresh chat if only the builder is local", () =>
  Effect.gen(function* () {
    const { runner, control, launched, commands } = yield* setup;
    control.claim.turn.role = "review";
    control.claim.reuse_thread = true;
    Object.assign(control.claim.turn, { triggered_by: "head_moved" });
    control.claim.prior_turns = [
      {
        ...lease.turn,
        id: "builder",
        turn_seq: 1,
        thread_id: "builder",
        environment_id: environmentId,
      },
    ];
    yield* runner.tick();
    expect(commands).toHaveLength(0);
    expect(launched[0]?.thread_id).toBe("factory-turn-" + lease.turn.id);
    const prompt = yield* launchReview(launched[0]!);
    expect(prompt).toContain("Re-review scope");
    expect(prompt).toContain("[builder](");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("withholds worker credentials from plan turns", () =>
  Effect.gen(function* () {
    const { runner, launched, factory } = yield* setup;
    yield* runner.tick();
    const b = launched[0]!;
    const plan = { ...b, lease_json: JSON.stringify({ ...lease, disallowed_tools: ["ship"] }) };
    expect(yield* Authority.sessionVariables(plan, factory.client.url)).toBeUndefined();
    const noShip = { ...b, lease_json: JSON.stringify({ ...lease, shipping_allowed: false }) };
    expect(yield* Authority.sessionVariables(noShip, factory.client.url)).toBeUndefined();
    const vars = yield* Authority.sessionVariables(b, factory.client.url);
    const urlKey = Object.keys(vars ?? {}).find((key) => key.endsWith("FACTORY_URL"));
    expect(urlKey).toBeDefined();
    const prefix = urlKey!.slice(0, -3);
    const env = {
      [urlKey!]: factory.client.url,
      [prefix + "TOKEN"]: "worker-secret",
      PATH: "/bin",
    };
    const serverEnv = { ...env, [prefix + "OPERATOR_TOKEN"]: "operator-secret" };
    const inherited = { ...serverEnv, FACTORY_INCIDENT_KEY: "previous" };
    expect(yield* sessionEnvironment({ ...inherited, ...vars })).toEqual({ PATH: "/bin" });
    expect(
      yield* sessionEnvironment(inherited).pipe(Effect.provideService(SessionEnvironment, vars)),
    ).toEqual({ ...env, ...vars });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("gives a review a working shell that has no credentials and nowhere to push", () =>
  Effect.gen(function* () {
    const { runner, launched, factory, control } = yield* setup;
    control.claim.turn.role = "review";
    yield* runner.tick();
    const review = launched[0]!;
    expect(yield* Authority.sessionVariables(review, factory.client.url)).toBeUndefined();
    const vars = yield* Authority.leasedSessionVariables(review, factory.client.url);
    const env = yield* sessionEnvironment({
      HOME: "/home/user",
      FACTORY_LEASE_ID: "builder",
      [`${Authority.FACTORY_ENV_PREFIX}URL`]: factory.client.url,
      [`${Authority.FACTORY_ENV_PREFIX}TOKEN`]: "worker",
      [`${Authority.FACTORY_ENV_PREFIX}OPERATOR_TOKEN`]: "operator",
      GH_TOKEN: "a",
      GITHUB_TOKEN: "b",
      GITHUB_ENTERPRISE_TOKEN: "c",
      GH_ENTERPRISE_TOKEN: "d",
      GH_CONFIG_DIR: "/home/user/.config/gh",
      GIT_ASKPASS: "e",
      SSH_ASKPASS: "f",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "user.name",
      GIT_CONFIG_VALUE_0: "Reviewer",
    }).pipe(Effect.provideService(SessionEnvironment, vars));
    expect(Object.keys(env).filter((name) => /FACTORY|TOKEN|ASKPASS/.test(name))).toEqual([]);
    expect(env.GH_CONFIG_DIR).toBe("/nonexistent/t3-review-readonly");

    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const processes = yield* ProcessRunner;
    const git = (...args: string[]) => processes.run({ command: "git", cwd: root, args, env });
    yield* git("init", "-b", "main");
    expect((yield* git("config", "user.name")).stdout.trim()).toBe("Reviewer");
    for (const url of [
      "git@github.com:acme/repo.git",
      "https://github.com/acme/repo.git",
      "ssh://git@github.com/acme/repo.git",
    ]) {
      const { stdout } = yield* git("ls-remote", "--get-url", url);
      expect(stdout.trim()).toBe(url);
      yield* git("remote", "add", "fork", url);
      expect((yield* git("remote", "get-url", "--push", "fork")).stdout).toMatch(/^no_push:/);
      yield* git("remote", "remove", "fork");
    }
    // `origin` is refused whatever host it names, even one that would accept the push.
    yield* git("init", "--bare", "remote.git");
    yield* git("remote", "add", "origin", `${root}/remote.git`);
    yield* git("-c", "user.email=r@example.test", "commit", "--allow-empty", "-m", "sneak");
    const push = yield* git("push", "origin", "main").pipe(Effect.result);
    expect(push._tag === "Success" ? push.success.code : 1).not.toBe(0);
    expect((yield* git("ls-remote", `${root}/remote.git`)).stdout).toBe("");
  }).pipe(
    Effect.provide(
      Layer.merge(Sqlite.layerMemory, Processes.layer.pipe(Layer.provideMerge(NodeServices.layer))),
    ),
  ),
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

it.effect("preserves the attempt workspace and private references without a scratch fallback", () =>
  Effect.gen(function* () {
    const { runner, sql, launched, control } = yield* setup;
    control.claim.provider_hint = "fallback:model/v2";
    control.claim.disallowed_tools = ["ship"];
    control.claim.turn.role = "plan";
    control.claim.prior_turns = [
      {
        ...lease.turn,
        id: "previous",
        thread_id: "before",
        environment_id: "elsewhere",
        turn_seq: 1,
      },
    ];
    yield* runner.tick();
    const b = launched[0]!;
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          Layer.succeed(ProcessRunner, stubProcess),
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
              expect(input.modelSelection).toMatchObject({
                instanceId: "fallback",
                model: "model/v2",
              });
              expect(starter).toContain("Restore build");
              expect(starter).toContain("Tests pass");
              expect(starter).toContain("Apply the decision");
              expect(starter).toContain("Shipping is disabled");
              expect(starter).toContain("t3_thread_read");
              expect(starter).toContain("[before](");
              expect(starter).toContain(lease.previous_attempt.last_verified_head);
              expect(starter).not.toContain("FACTORY_FENCING_TOKEN");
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
    expect(yield* Effect.flip(launcher(b))).toMatchObject({
      _tag: "FactoryError",
      message: 'No registered local project matches workspace "repo".',
    });
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
     VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;
    yield* launcher(b);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("launches a repo-less human task in scratch without checking a worktree base", () =>
  Effect.gen(function* () {
    const { runner, launched } = yield* setup;
    yield* runner.tick();
    const binding = launched[0]!;
    let checked = false;
    let firstLine = "";
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          Layer.succeed(ProcessRunner, stubProcess),
          threadLaunchLayer(
            (input) =>
              Effect.sync(() => {
                expect(input.modelSelection).toEqual({
                  instanceId: "primary",
                  model: "chosen",
                  options: [
                    { id: "tools", value: true },
                    { id: "effort", value: "high" },
                  ],
                });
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
        provider_hint: "other:model",
        provider_chain: [
          { provider: "primary", model: "chosen", options: { tools: true, effort: "high" } },
        ],
        task: { ...lease.task, autonomy: "human", repo: null, project: null },
      }),
    };
    yield* launcher(repoLessHuman);
    expect(checked).toBe(false);
    expect(firstLine).toBe("[Factory Turn 2 · execute · task example · lease active]");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("preserves verified human work and starts autonomous retries at the remote default", () =>
  Effect.gen(function* () {
    const { runner, sql, launched } = yield* setup;
    yield* runner.tick();
    const binding = launched[0]!;
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;
    const checked: string[] = [];
    let reviewing = false;
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          Layer.succeed(ProcessRunner, stubProcess),
          threadLaunchLayer(
            (input) =>
              Effect.sync(() => {
                if (reviewing)
                  expect(input.initialMessage?.text).toContain(
                    "Do not approve from the fallback checkout",
                  );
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
    yield* launcher(retry);
    expect(checked).toEqual(["origin/HEAD"]);
    checked.length = 0;
    yield* launcher({ ...retry, autonomy: "human" });
    expect(checked).toEqual([previous_attempt.branch_name, "origin/HEAD"]);
    expect(yield* Effect.flip(launcher({ ...binding, autonomy: "human" }))).toMatchObject({
      _tag: "ThreadLaunchBaseRefError",
      baseRef: lease.previous_attempt.last_verified_head,
    });
    checked.length = 0;
    const head = "b".repeat(40);
    reviewing = true;
    yield* launcher({
      ...binding,
      lease_json: JSON.stringify({
        ...lease,
        turn: { ...lease.turn, role: "review" },
        review_policy: { reviewed_head_sha: head },
      }),
    });
    expect(checked).toEqual([head, "origin/HEAD"]);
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

it.effect("isolates a missing project while continuing other leases", () =>
  Effect.gen(function* () {
    const { factory, runner, sql, requests, launched } = yield* setup;
    yield* runner.tick();
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,lease_json)
      VALUES('missing',${environmentId},'broken','failed',3,1,'auto','work/broken',${JSON.stringify({ ...lease, lease_id: "failed", fencing_token: 3, turn: { ...lease.turn, task_id: "broken" } })})`;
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
    expect(requests.find((r) => r.path === "/v1/leases/failed/heartbeat")?.body).toMatchObject({
      run_status: "crashed",
      error_code: "launch_failed",
      error_message: "missing project",
    });
    expect(requests.filter((r) => r.path.endsWith("/heartbeat"))).toHaveLength(3);
    yield* retry.tick();
    expect(tries).toBe(1);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("distinguishes missing, ambiguous, and unavailable workspace projects on launch", () =>
  Effect.gen(function* () {
    const { runner, sql, launched } = yield* setup;
    yield* runner.tick();
    const binding = launched[0]!;
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          Layer.succeed(ProcessRunner, stubProcess),
          threadLaunchLayer((input) =>
            Effect.succeed({
              threadId: input.threadId!,
              resumed: false,
              projection: idleThreadProjection(liveThreadShell(input.threadId!)),
            }),
          ),
        ),
      ),
    );
    expect(yield* Effect.flip(launcher(binding))).toMatchObject({
      _tag: "FactoryError",
      message: 'No registered local project matches workspace "repo".',
    });
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('missing-dir','repo','/nonexistent/path/for/repo','[]',${time},${time})`;
    expect(yield* Effect.flip(launcher(binding))).toMatchObject({
      _tag: "FactoryError",
      message: 'Registered project directory for workspace "repo" is unavailable on disk.',
    });
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('duplicate','repo',${import.meta.dirname},'[]',${time},${time})`;
    expect(yield* Effect.flip(launcher(binding))).toMatchObject({
      _tag: "FactoryError",
      message: 'Multiple registered local projects match workspace "repo".',
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "forwards sanitized single-line launch errors on launch_failed heartbeats with fallback",
  () =>
    Effect.gen(function* () {
      const { factory, sql, requests } = yield* setup;
      const cases = [
        {
          leaseId: "unregistered",
          fail: () => Effect.fail(invalid('No registered local project matches workspace "repo".')),
          expected: 'No registered local project matches workspace "repo".',
        },
        {
          leaseId: "multiline-stack",
          fail: () =>
            Effect.die(
              new Error(
                "git worktree failed:\n\tfatal: invalid ref\n    at async Promise.all (index 0)\n    at provision (/srv/launch.ts:12:4)\n    at run (/srv/runner.ts:99:1)",
              ),
            ),
          expected: "git worktree failed: fatal: invalid ref",
        },
        {
          leaseId: "at-prose",
          fail: () => Effect.fail(invalid("at least one workspace is required")),
          expected: "at least one workspace is required",
        },
        {
          leaseId: "credential-redaction",
          fail: () =>
            Effect.fail(
              invalid(
                'git fetch failed for https://user:dummy@example.invalid/repo and https://example.invalid/repo?token=secret123 with Bearer abc GITHUB_TOKEN=dummyValue1234 password="dummy example value"',
              ),
            ),
          expected:
            "git fetch failed for [redacted] and https://example.invalid/repo?[redacted] with [redacted] [redacted] [redacted]",
        },
        {
          leaseId: "long-quoted-secret",
          fail: () => Effect.fail(invalid(`auth failed: password="${"s".repeat(5_000)}"`)),
          expected: "auth failed: [redacted]",
        },
        {
          leaseId: "overlong",
          fail: () => Effect.fail(invalid("x".repeat(650))),
          expected: `${"x".repeat(497)}...`,
        },
        {
          leaseId: "empty-message",
          fail: () => Effect.die(new Error("   \n  ")),
          expected: "Factory turn launch failed.",
        },
      ] as const;

      for (const [index, entry] of cases.entries()) {
        const threadId = `launch-err-${entry.leaseId}`;
        const leaseJson = JSON.stringify({
          ...lease,
          lease_id: entry.leaseId,
          fencing_token: index + 10,
          turn: { ...lease.turn, id: `turn-${entry.leaseId}`, task_id: `task-${entry.leaseId}` },
        });
        yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,lease_json)
          VALUES(${threadId},${environmentId},${`task-${entry.leaseId}`},${entry.leaseId},${index + 10},1,'auto',${`work/${entry.leaseId}`},${leaseJson})`;
        const runner = yield* Pull.make(
          factory,
          () => Effect.die("unexpected command"),
          () => entry.fail(),
        ).pipe(Effect.provideService(ProcessRunner, stubProcess));
        yield* runner.tick();
        const body = requests.find((r) => r.path === `/v1/leases/${entry.leaseId}/heartbeat`)?.body;
        expect(body).toMatchObject({
          run_status: "crashed",
          error_code: "launch_failed",
          error_message: entry.expected,
        });
        expect(String(body?.error_message ?? "")).not.toContain("\n");
        expect(String(body?.error_message ?? "").length).toBeLessThanOrEqual(500);
        yield* sql`DELETE FROM factory_leases WHERE lease_id=${entry.leaseId}`;
      }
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

it.effect(
  "queues a bookmarked message on the newest matching local thread and fences its old receipt",
  () =>
    Effect.gen(function* () {
      const { runner, control, commands, launched, requests, factory } = yield* setup;
      yield* runner.tick();
      const old = (yield* factory.binding(launched[0]!.thread_id))!;
      expect(old.thread_id).toBe("factory-turn-turn-2");
      yield* factory.endTurn(old, { ending: "sleep", duration_seconds: 30 });
      const prior = {
        ...(yield* Authority.readClaim(old)).turn,
        thread_id: old.thread_id,
        environment_id: environmentId,
      };
      control.claim.prior_turns = [
        { ...prior, id: "first", thread_id: "older", turn_seq: 1 },
        prior,
        { ...prior, id: "third", thread_id: "foreign", environment_id: "other", turn_seq: 3 },
      ];
      control.claim.reuse_thread = true;
      control.claim.turn.role = "emergency";
      control.claim.provider_hint = "backup:fast";
      control.claim.attempt_num = 3;
      control.claimLeaseId = "new";
      yield* runner.tick();
      expect(launched).toHaveLength(1);
      expect(commands).toMatchObject([
        {
          type: "thread.metadata.update",
          threadId: old.thread_id,
          commandId: "factory:turn:turn-new:3:title",
          title: "Restore build",
        },
        {
          type: "message.dispatch",
          threadId: old.thread_id,
          messageId: "factory:turn:turn-new:3",
          modelSelection: { instanceId: "backup", model: "fast" },
          text: expect.stringContaining("t3_factory_alarm"),
          dispatchMode: { type: "queue_after_active" },
        },
      ]);
      expect(requests.at(-1)?.body).toMatchObject({
        thread_id: old.thread_id,
        thread_bookmark_msg_id: "factory:turn:turn-new:3",
        seq: 1,
      });
      expect(yield* factory.binding(old.thread_id)).toMatchObject({
        lease_id: "new",
        state: "active",
        receipt_json: null,
      });
      expect(yield* factory.validate(old)).toBe(false);
      const history = yield* factory.locateTurns("example", [
        { ...prior, thread_id: null, environment_id: null, thread_bookmark_msg_id: null },
      ]);
      expect(history.turns[0]?.thread_bookmark_msg_id).toBe("factory:turn:turn-2:2");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("uses a fresh turn when the only prior thread belongs to a different environment", () =>
  Effect.gen(function* () {
    const { runner, control, launched, commands } = yield* setup;
    control.claim.reuse_thread = true;
    control.claim.prior_turns = [{ ...lease.turn, thread_id: "remote", environment_id: "other" }];
    yield* runner.tick();
    expect(launched[0]?.thread_id).toBe("factory-turn-turn-2");
    expect(commands).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "reports idle and provider failures from real projection rows without local intervention",
  () =>
    Effect.gen(function* () {
      const { runner, sql, turn, id, commands, requests, control, factory } = yield* worker;
      yield* turn(1, "completed", time);
      yield* projectMessage(id, "answer", "No changes. Quoted HTTP 429.", {
        role: "assistant",
        createdBy: "agent",
        runId: RunId.make("turn-1"),
      });
      yield* TestClock.adjust("20 minutes");
      yield* runner.tick();
      expect(requests.at(-1)?.body).toMatchObject({
        run_status: "idle",
        last_assistant_snippet: "No changes. Quoted HTTP 429.",
        error_message: null,
      });
      yield* turn(2, "failed", time);
      yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json=${JSON.stringify({ providerInstanceId: "main", modelSelection: { model: "slow" }, error: "HTTP 429 quota exceeded" })} WHERE run_id='turn-2'`;
      control.released = true;
      control.commands = [{ kind: "wake", reason: "stale", command_id: "late" }];
      yield* TestClock.adjust("60 seconds");
      yield* runner.tick();
      expect(requests.findLast((r) => r.path.endsWith("/heartbeat"))?.body).toMatchObject({
        run_status: "provider_error",
        provider_id: "main:slow",
        model_id: "slow",
        error_code: "429",
        error_message: "HTTP 429 quota exceeded",
        last_assistant_snippet: null,
      });
      expect(commands).toEqual([]);
      expect(yield* factory.inventory).toHaveLength(0);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("executes only server nudge, wake and steer commands against the current run", () =>
  Effect.gen(function* () {
    const { runner, turn, control, commands } = yield* worker;
    yield* turn(1, "running");
    control.commands = [
      { kind: "nudge", reason: "continue", command_id: "n" },
      { kind: "wake", reason: "resume", command_id: "w" },
      { kind: "steer", reason: "redirect", command_id: "s" },
    ];
    yield* TestClock.adjust("60 seconds");
    yield* runner.tick();
    expect(commands).toMatchObject([
      { text: "continue", dispatchMode: { type: "queue_after_active" } },
      { text: "resume", dispatchMode: { type: "queue_after_active" } },
      { text: "redirect", dispatchMode: { type: "steer_active", targetRunId: "turn-1" } },
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "reclaims a failed provider turn in its deterministic thread with a new model and bookmark",
  () =>
    Effect.gen(function* () {
      const { runner, control, commands, launched, requests, turn, sql, id } = yield* worker;
      yield* turn(1, "failed", time);
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
      VALUES('failure',${id},'turn-1',1,'error','failed',${time},${JSON.stringify({ failure: { code: "service_error", message: "HTTP 503 unavailable" } })})`;
      control.released = true;
      yield* TestClock.adjust("60 seconds");
      yield* runner.tick();
      expect(requests.findLast((r) => r.path.endsWith("/heartbeat"))?.body).toMatchObject({
        run_status: "provider_error",
        error_code: "service_error",
        error_message: "HTTP 503 unavailable",
      });
      control.released = false;
      control.noWork = false;
      control.sameTurn = true;
      control.claimLeaseId = "retry";
      control.claim.attempt_num = 3;
      control.claim.provider_hint = "other:small";
      yield* runner.tick();
      expect(requests.at(-1)?.body).toMatchObject({ run_status: "idle", error_message: null });
      expect(launched).toHaveLength(1);
      expect(commands).toMatchObject([
        {
          threadId: id,
          messageId: "factory:turn:turn-2:3",
          modelSelection: { instanceId: "other", model: "small" },
        },
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("frees the slot on a confirmed crash even when the released lease has expired", () =>
  Effect.gen(function* () {
    const { runner, requests, turn, commands, id, sql, control, factory } = yield* worker;
    yield* turn(1, "running");
    yield* runner.wake(id);
    expect(requests.at(-1)?.body.run_status).toBe("running");
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id='turn-1'`;
    yield* runner.wake(id);
    expect(requests.at(-1)?.body.run_status).toBe("idle");
    yield* turn(2, "failed", time);
    yield* sql`UPDATE orchestration_v2_projection_runs SET payload_json='{"modelSelection":{"instanceId":"codex","model":"small"}}'
      WHERE run_id='turn-2'`;
    yield* sql`INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
      VALUES('retry',${id},'turn-2',1,'error','failed',${time},'{"failure":{"class":"transport_error","retryable":true}}')`;
    yield* runner.wake(id);
    expect(requests.at(-1)?.body.run_status).toBe("retrying");
    yield* turn(3, "failed", time);
    control.heartbeatExpires = "1969-12-31T23:59:59Z";
    yield* runner.wake(id);
    const crashed = requests.at(-1)!.body;
    expect(crashed).toMatchObject({ run_status: "crashed", error_message: null });
    expect(factory.uncertain(lease.lease_id)).toBe(true);
    expect(yield* factory.inventory).toHaveLength(1);
    control.released = true;
    yield* TestClock.adjust("5 seconds");
    yield* runner.tick();
    expect(requests.at(-2)?.body).toEqual(crashed);
    expect(requests.at(-1)?.path).toBe("/v1/leases/claim");
    expect(yield* factory.inventory).toHaveLength(0);
    expect(commands).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "fills missing local locators by exact turn ID and honors explicit foreign locations",
  () =>
    Effect.gen(function* () {
      const { factory, runner, control, commands, launched } = yield* setup;
      yield* runner.tick();
      const old = (yield* factory.inventory)[0]!;
      const claim = yield* Authority.readClaim(old);
      const incomplete = {
        ...claim.turn,
        thread_id: "",
        environment_id: "",
        thread_bookmark_msg_id: null,
      };
      const local = yield* factory.locateTurns("example", [incomplete], {
        ...claim.turn,
        turn_id: claim.turn.id,
        thread_id: "",
        environment_id: "",
      });
      expect(local.active).toMatchObject({
        thread_bookmark_msg_id: "factory:turn:turn-2:2",
        environment_id: environmentId,
        thread_id: old.thread_id,
      });
      expect(local.turns[0]?.thread_bookmark_msg_id).toBe("factory:turn:turn-2:2");
      const foreign = { ...incomplete, environment_id: "other" };
      expect((yield* factory.locateTurns("example", [foreign])).turns).toEqual([foreign]);
      yield* factory.endTurn(old, { ending: "needs_human", question: "Proceed?" });
      control.claim.prior_turns = [incomplete];
      control.claim.reuse_thread = true;
      control.claim.attempt_num = 3;
      control.claimLeaseId = "reply";
      yield* runner.tick();
      expect(launched).toHaveLength(1);
      expect(commands).toMatchObject([
        { threadId: old.thread_id, text: expect.stringContaining("[factory-turn-turn-2](") },
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "launches emergency turns on Astra 6.3 High priority while keeping non-emergency turns off priority",
  () =>
    Effect.gen(function* () {
      const { runner, sql, launched } = yield* setup;
      yield* runner.tick();
      const baseBinding = launched[0]!;
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;

      const defaultNeonSelection = {
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "high" }],
      } satisfies ModelSelection;

      const launchWith = (
        overrides: {
          role?: string;
          isEmergency?: boolean;
          providerHint?: string;
        },
        settingsOverrides: Parameters<typeof ServerSettingsService.layerTest>[0] = {
          defaultModelSelection: defaultNeonSelection,
        },
      ) =>
        Effect.gen(function* () {
          let captured: ModelSelection | undefined;
          const launcher = yield* Pull.makeLauncher.pipe(
            Effect.provide(
              Layer.mergeAll(
                ServerSettingsService.layerTest(settingsOverrides),
                NodeFileSystem.layer,
                Layer.succeed(ProcessRunner, stubProcess),
                threadLaunchLayer((input) =>
                  Effect.sync(() => {
                    captured = input.modelSelection;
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
          const customBinding = {
            ...baseBinding,
            lease_json: JSON.stringify({
              ...lease,
              provider_hint: overrides.providerHint ?? "",
              turn: { ...lease.turn, role: overrides.role ?? "execute" },
              task: {
                ...lease.task,
                ...(overrides.isEmergency === undefined
                  ? {}
                  : { is_emergency: overrides.isEmergency }),
              },
            }),
          };
          yield* launcher(customBinding);
          return captured;
        });

      const astraPriority: ModelSelection = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "serviceTier", value: "priority" },
        ],
      };

      expect(yield* launchWith({ role: "emergency", providerHint: "codex:gpt-6.3-astra" })).toEqual(
        astraPriority,
      );

      expect(yield* launchWith({ role: "emergency", providerHint: "codex:gpt-6-luna" })).toEqual(
        astraPriority,
      );

      expect(yield* launchWith({ role: "execute", isEmergency: true, providerHint: "" })).toEqual(
        astraPriority,
      );

      expect(
        yield* launchWith(
          { role: "emergency", providerHint: "" },
          {
            defaultModelSelection: defaultNeonSelection,
            providerInstances: {
              [ProviderInstanceId.make("codex")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: false,
                config: {},
              },
            },
          },
        ),
      ).toEqual(defaultNeonSelection);

      const customCodexId = ProviderInstanceId.make("codex-alt");
      expect(
        yield* launchWith(
          { role: "emergency", providerHint: "" },
          {
            defaultModelSelection: {
              instanceId: customCodexId,
              model: "gpt-6-luna",
              options: [{ id: "serviceTier", value: "default" }],
            },
            providerInstances: {
              [ProviderInstanceId.make("codex")]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: false,
                config: {},
              },
              [customCodexId]: {
                driver: ProviderDriverKind.make("codex"),
                enabled: true,
                config: {},
              },
            },
          },
        ),
      ).toEqual({
        ...astraPriority,
        instanceId: customCodexId,
      });

      expect(
        yield* launchWith({ role: "emergency", providerHint: "claudeAgent:claude-opus-5-5" }),
      ).toEqual({
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-5-5",
        options: [{ id: "effort", value: "high" }],
      });

      expect(
        yield* launchWith({ role: "emergency", providerHint: "antigravity:gemini-4-neon" }),
      ).toEqual({
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "gemini-4-neon",
        options: [{ id: "thought_level", value: "high" }],
      });

      expect(
        yield* launchWith({
          role: "execute",
          isEmergency: false,
          providerHint: "codex:gpt-6.3-astra",
        }),
      ).toEqual({
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
        options: [{ id: "serviceTier", value: "default" }],
      });

      expect(
        yield* launchWith(
          { role: "execute", isEmergency: false, providerHint: "" },
          { defaultModelSelection: astraPriority },
        ),
      ).toEqual({
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-6.3-astra",
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "serviceTier", value: "default" },
        ],
      });

      expect(yield* launchWith({ role: "execute", isEmergency: false, providerHint: "" })).toEqual(
        defaultNeonSelection,
      );
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "applies emergency model options on reused-thread turns without leaking priority to normal turns",
  () =>
    Effect.gen(function* () {
      const { factory, runner, control, commands, launched, sql } = yield* makeSetup().pipe(
        Effect.provide(ServerSettingsService.layerTest({})),
      );
      yield* runner.tick();
      const first = (yield* factory.binding(launched[0]!.thread_id))!;

      const queueNext = (input: {
        leaseId: string;
        role: string;
        providerHint: string;
        isEmergency?: boolean;
      }) =>
        Effect.gen(function* () {
          const current = (yield* factory.binding(first.thread_id))!;
          const prior = {
            ...(yield* Authority.readClaim(current)).turn,
            thread_id: first.thread_id,
            environment_id: environmentId,
          };
          yield* factory.endTurn(current, { ending: "sleep", duration_seconds: 30 });
          control.claimLeaseId = input.leaseId;
          control.claim.fencing_token++;
          control.claim.attempt_num++;
          control.claim.turn.role = input.role;
          control.claim.turn.turn_seq++;
          control.claim.provider_hint = input.providerHint;
          control.claim.prior_turns = [prior];
          control.claim.reuse_thread = true;
          control.claim.task = {
            ...lease.task,
            ...(input.isEmergency === undefined ? {} : { is_emergency: input.isEmergency }),
          };
          yield* runner.tick();
          return commands.at(-1);
        });

      const astraPriority = {
        instanceId: "codex",
        model: "gpt-6.3-astra",
        options: [
          { id: "reasoningEffort", value: "high" },
          { id: "serviceTier", value: "priority" },
        ],
      };

      expect(
        yield* queueNext({
          leaseId: "em-codex",
          role: "emergency",
          providerHint: "codex:gpt-6.3-astra",
        }),
      ).toMatchObject({
        type: "message.dispatch",
        modelSelection: astraPriority,
      });

      // Persist the emergency priority selection on the thread projection to verify normal reuse resets it.
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json = json_set(payload_json, '$.modelSelection', json(${JSON.stringify(astraPriority)}))
        WHERE thread_id = ${first.thread_id}`;

      expect(
        yield* queueNext({
          leaseId: "normal-unhinted-after-em",
          role: "execute",
          isEmergency: false,
          providerHint: "",
        }),
      ).toMatchObject({
        type: "message.dispatch",
        modelSelection: {
          instanceId: "codex",
          model: "gpt-6.3-astra",
          options: [
            { id: "reasoningEffort", value: "high" },
            { id: "serviceTier", value: "default" },
          ],
        },
      });

      expect(
        yield* queueNext({
          leaseId: "em-unset",
          role: "execute",
          isEmergency: true,
          providerHint: "",
        }),
      ).toMatchObject({
        type: "message.dispatch",
        modelSelection: astraPriority,
      });

      expect(
        yield* queueNext({
          leaseId: "em-claude",
          role: "emergency",
          providerHint: "claudeAgent:claude-opus-5-5",
        }),
      ).toMatchObject({
        type: "message.dispatch",
        modelSelection: {
          instanceId: "claudeAgent",
          model: "claude-opus-5-5",
          options: [{ id: "effort", value: "high" }],
        },
      });

      expect(
        yield* queueNext({
          leaseId: "normal-codex",
          role: "execute",
          isEmergency: false,
          providerHint: "codex:gpt-6.3-astra",
        }),
      ).toMatchObject({
        type: "message.dispatch",
        modelSelection: {
          instanceId: "codex",
          model: "gpt-6.3-astra",
          options: [{ id: "serviceTier", value: "default" }],
        },
      });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "filters superseded turns and caps launch prompts below the 120k input limit while preserving mandatory instructions and recent context",
  () =>
    Effect.gen(function* () {
      const { factory, runner, control, commands, launched, sql } = yield* setup;
      yield* runner.tick();
      const baseBinding = launched[0]!;
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;

      const launchPrompt = (
        claimOverride: Record<string, unknown>,
        processOverride: ProcessRunner["Service"] = stubProcess,
      ) =>
        capturePrompt(
          { ...baseBinding, lease_json: JSON.stringify(claimOverride) },
          processOverride,
        );

      const supersededTurns = Array.from({ length: 320 }, (_, index) => ({
        id: `turn-sup-${index + 1}`,
        task_id: lease.task.id,
        turn_seq: index + 1,
        role: "review",
        state: "ended",
        ending: "superseded",
        brief: `Superseded review brief ${index + 1} ${"s".repeat(1_000)}`,
        thread_id: `factory-turn-sup-${index + 1}`,
        environment_id: environmentId,
        reuse_thread: false,
      }));
      const activeTurns = Array.from({ length: 20 }, (_, index) => {
        const seq = 321 + index;
        return {
          id: `turn-act-${seq}`,
          task_id: lease.task.id,
          turn_seq: seq,
          role: index % 2 === 0 ? "execute" : "review",
          state: "ended",
          ending: index % 2 === 0 ? "ship" : "repair",
          brief: `Active turn ${seq} marker ${"a".repeat(4_000)}`,
          thread_id: `factory-turn-act-${seq}`,
          environment_id: environmentId,
          reuse_thread: false,
        };
      });
      const currentTurnBrief = "Apply the final fix and verify all server tests pass.";
      // Interleave and reverse active turns to verify sorting keeps the latest non-superseded turns.
      const mixedPriorTurns = [...activeTurns.toReversed(), ...supersededTurns];

      const mixedPrompt = yield* launchPrompt({
        ...lease,
        task: {
          ...lease.task,
          brief: `Task overview start. ${"T".repeat(90_000)}`,
        },
        turn: {
          ...lease.turn,
          turn_seq: 341,
          brief: currentTurnBrief,
        },
        prior_turns: mixedPriorTurns,
      });

      expect(mixedPrompt.length).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(mixedPrompt).length).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(mixedPrompt).length).toBeLessThan(
        PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
      );
      expect(mixedPrompt).toContain(currentTurnBrief);
      expect(mixedPrompt).toContain(
        "- Omitted 320 superseded turns and 8 older turns (showing latest 12). Use t3_thread_read or t3_factory_task_inspect for older turns.",
      );
      expect(mixedPrompt).not.toContain("superseded)");
      expect(mixedPrompt).not.toContain("Active turn 321 marker");
      expect(mixedPrompt).not.toContain("Active turn 328 marker");
      for (let seq = 329; seq <= 340; seq += 1) {
        expect(mixedPrompt).toContain(`- Turn ${seq} (`);
        expect(mixedPrompt).toContain(`Active turn ${seq} marker`);
        expect(mixedPrompt).toContain(`[factory-turn-act-${seq}](`);
      }
      expect(mixedPrompt.indexOf("- Turn 329 (")).toBeLessThan(mixedPrompt.indexOf("- Turn 340 ("));

      // The current brief fits, but keeping all 12 recent turns would exceed the total budget.
      const longBrief = `${"C".repeat(72_000)}\n${currentTurnBrief}`;
      const tightPrompt = yield* launchPrompt({
        ...lease,
        turn: { ...lease.turn, turn_seq: 341, brief: longBrief },
        prior_turns: mixedPriorTurns,
      });
      expect(tightPrompt.length).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(tightPrompt).length).toBeLessThanOrEqual(80_000);
      expect(tightPrompt).toContain(longBrief);
      const kept = Array.from(tightPrompt.matchAll(/^- Turn (\d+) \(/gm), (m) => Number(m[1]));
      expect(kept.length).toBeGreaterThan(0);
      expect(kept.length).toBeLessThan(12);
      expect(kept).toEqual(activeTurns.slice(-kept.length).map((turn) => turn.turn_seq));
      const omitted = activeTurns.length - kept.length;
      expect(tightPrompt).toContain(`320 superseded turns and ${omitted} older turns`);
      expect(tightPrompt).toContain("t3_thread_read or t3_factory_task_inspect for older turns");
      expect(tightPrompt).toContain("[factory-turn-act-340](");

      // Reused-thread dispatch with only superseded turns collapses history to a single summary line.
      const activeBinding = (yield* factory.binding(baseBinding.thread_id))!;
      yield* factory.endTurn(activeBinding, { ending: "sleep", duration_seconds: 30 });
      control.claimLeaseId = "reused-superseded";
      control.claim.fencing_token += 1;
      control.claim.attempt_num += 1;
      control.claim.reuse_thread = true;
      control.claim.turn = {
        ...lease.turn,
        id: "turn-reused",
        turn_seq: 350,
        brief: "Resume after superseded loop",
      };
      control.claim.prior_turns = [
        ...supersededTurns.slice(0, 300),
        {
          ...(yield* Authority.readClaim(activeBinding)).turn,
          turn_seq: 349,
          state: "ended",
          ending: "superseded",
          thread_id: baseBinding.thread_id,
          environment_id: environmentId,
        },
      ];
      yield* runner.tick();
      const reusedCommand = commands.at(-1) as { type?: string; text?: string };
      expect(reusedCommand.type).toBe("message.dispatch");
      expect(reusedCommand.text).toBeDefined();
      expect(reusedCommand.text!.length).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(reusedCommand.text!).length).toBeLessThanOrEqual(
        80_000,
      );
      expect(reusedCommand.text).toContain("Resume after superseded loop");
      expect(reusedCommand.text).toContain(
        "- Omitted 301 superseded turns. Use t3_thread_read or t3_factory_task_inspect for older turns.",
      );
      expect(reusedCommand.text).not.toContain("Superseded review brief");

      // Review turn with 1,500 matched paths, 90k task brief, and unavailable head preserves mandatory instructions and fallback warning.
      const failingGit: ProcessRunner["Service"] = {
        run: () =>
          Effect.succeed({
            ...successfulProcess,
            code: ChildProcessSpawner.ExitCode(1),
            stdout: "",
            stderr: "missing commit",
          }),
      };
      const matchedPaths = Array.from(
        { length: 1_500 },
        (_, index) => `apps/server/src/factory/deeply/nested/module-${index}/file-${index}.ts`,
      );
      const reviewPolicy: ReviewPolicyClaimContext = {
        mode: "enforce",
        depth: "deep",
        timeout_seconds: 600,
        registry_role: "review",
        matched_paths: matchedPaths,
        is_rereview: false,
        round: 1,
        max_rounds: 3,
        redesign_count: 0,
        max_redesigns: 1,
        pr_number: 642,
        pr_url: "https://github.com/GraphideHQ/graphide-ci-base/pull/642",
        reviewed_head_sha: "a".repeat(40),
      };
      const reviewPrompt = yield* launchPrompt(
        {
          ...lease,
          task: {
            ...lease.task,
            brief: `Oversized review task brief. ${"R".repeat(90_000)}`,
          },
          turn: {
            ...lease.turn,
            id: "turn-review-huge",
            turn_seq: 351,
            role: "review",
            brief: "Review PR #642 changes carefully.",
          },
          review_policy: reviewPolicy,
          prior_turns: mixedPriorTurns,
        },
        failingGit,
      );
      expect(reviewPrompt.length).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(reviewPrompt).length).toBeLessThanOrEqual(80_000);
      expect(reviewPrompt).toContain("Matched paths: ");
      expect(reviewPrompt).toContain("more)");
      expect(reviewPrompt).toContain("End with t3_factory_turn_end using one of these endings:");
      expect(reviewPrompt).toContain("Review PR #642 changes carefully.");
      expect(reviewPrompt).toContain(
        "The reviewed commit is unavailable. Do not approve from the fallback checkout.",
      );

      // Review turn with 75k current brief, 8k diff stat, and failed patch retrieval preserves the unavailable-diff warning.
      const missingPatchGit: ProcessRunner["Service"] = {
        run: (input) => {
          if (input.args.includes("--patch")) {
            return Effect.succeed({
              ...successfulProcess,
              code: ChildProcessSpawner.ExitCode(1),
              stdout: "",
              stderr: "patch failed",
            });
          }
          if (input.args.includes("--stat")) {
            return Effect.succeed({
              ...successfulProcess,
              stdout: `diff stat\n${"S".repeat(8_000)}`,
            });
          }
          return Effect.succeed({ ...successfulProcess, stdout: "" });
        },
      };
      const missingPatchPrompt = yield* launchPrompt(
        {
          ...lease,
          task: { ...lease.task, brief: "Compact task overview." },
          turn: {
            ...lease.turn,
            id: "turn-review-no-patch",
            turn_seq: 352,
            role: "review",
            brief: `Large review brief ${"M".repeat(75_000)}`,
          },
          review_policy: {
            ...reviewPolicy,
            matched_paths: ["apps/server/src/factory/FactoryPullRunner.ts"],
          },
          prior_turns: [],
        },
        missingPatchGit,
      );
      expect(missingPatchPrompt.length).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(missingPatchPrompt).length).toBeLessThanOrEqual(
        80_000,
      );
      expect(missingPatchPrompt).toContain(
        "Diff unavailable. Do not approve without verifying the changes.",
      );

      // Deeply nested citations (4+ levels) and citation-heavy briefs stay strictly within the 80k expanded cap.
      const makeCitation = (text: string, index: number) =>
        serializeAssistantCitation({
          version: 1,
          environmentId: EnvironmentId.make(environmentId),
          threadId: ThreadId.make(`thread-${index}`),
          messageId: MessageId.make(`msg-${index}`),
          text,
          start: 0,
          end: Math.min(text.length, 500),
          prefix: "before",
          suffix: "after",
          comment: `Review note ${index}`,
        });
      let nestedCitation = makeCitation(`Innermost quote ${"n".repeat(40)}`, 999);
      for (let depth = 0; depth < 4; depth += 1) {
        nestedCitation = makeCitation(nestedCitation, 1000 + depth);
      }
      const citations = Array.from({ length: 120 }, (_, index) =>
        makeCitation(`Quoted excerpt ${index} ${"q".repeat(500)}`, index),
      ).join("\n");
      const citationPrompt = yield* launchPrompt({
        ...lease,
        task: { ...lease.task, brief: `${citations}\n${"B".repeat(50_000)}` },
        turn: {
          ...lease.turn,
          turn_seq: 352,
          brief: `${nestedCitation}\n${citations}\n${"C".repeat(130_000)}`,
        },
        prior_turns: activeTurns.slice(-3),
      });
      expect(citationPrompt.length).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(citationPrompt).length).toBeLessThanOrEqual(
        80_000,
      );
      expect(expandAssistantCitationsForProvider(citationPrompt).length).toBeLessThan(
        PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
      );
      expect(citationPrompt).toContain("- Turn 340 (");

      // Specifically verify 4-level nested citation right near the 80k boundary cannot expand past 80k.
      const boundaryPrompt = yield* launchPrompt({
        ...lease,
        task: { ...lease.task, brief: `${nestedCitation}\n${"P".repeat(79_200)}` },
        turn: { ...lease.turn, turn_seq: 353, brief: "Check nested citation cap." },
        prior_turns: [],
      });
      expect(boundaryPrompt.length).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(boundaryPrompt).length).toBeLessThanOrEqual(
        80_000,
      );
      expect(boundaryPrompt).toContain("Check nested citation cap.");

      // Prior turn with an un-environmented raw thread_id embedding a literal-angle-bracket citation (<20k raw, >48k expanded) stays <= 80k.
      const literalAngleCitation = `[Assistant quote](t3-citation://v1/lab/thread-angle/msg-angle?text=${"<".repeat(8_000)}&start=0&end=8000&prefix=&suffix=)`;
      expect(literalAngleCitation.length).toBeLessThan(10_000);
      expect(expandAssistantCitationsForProvider(literalAngleCitation).length).toBeGreaterThan(
        48_000,
      );
      const rawThreadCitationPrompt = yield* launchPrompt({
        ...lease,
        task: { ...lease.task, brief: `Large brief ${"X".repeat(90_000)}` },
        turn: { ...lease.turn, turn_seq: 354, brief: "Keep raw thread citation bounded." },
        prior_turns: [
          {
            id: "turn-raw-cite",
            task_id: lease.task.id,
            turn_seq: 353,
            role: "execute",
            state: "ended",
            ending: "ship",
            brief: "Prior turn with citation in raw thread_id",
            thread_id: literalAngleCitation,
            environment_id: null,
            reuse_thread: false,
          },
        ],
      });
      expect(rawThreadCitationPrompt.length).toBeLessThanOrEqual(80_000);
      expect(
        expandAssistantCitationsForProvider(rawThreadCitationPrompt).length,
      ).toBeLessThanOrEqual(80_000);
      expect(expandAssistantCitationsForProvider(rawThreadCitationPrompt).length).toBeLessThan(
        PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
      );
      expect(rawThreadCitationPrompt).toContain("Keep raw thread citation bounded.");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "syncs cleaned emergency titles on reused turns while preserving ordinary task thread titles",
  () =>
    Effect.gen(function* () {
      const { runner, control, commands, launched, factory, sql } = yield* setup;
      yield* runner.tick();
      const first = (yield* factory.binding(launched[0]!.thread_id))!;
      yield* factory.endTurn(first, { ending: "sleep", duration_seconds: 30 });
      const prior = {
        ...(yield* Authority.readClaim(first)).turn,
        thread_id: first.thread_id,
        environment_id: environmentId,
      };
      // Ordinary execute reuse must NOT overwrite the existing thread title.
      control.claim.prior_turns = [prior];
      control.claim.reuse_thread = true;
      control.claim.turn.role = "execute";
      control.claim.attempt_num = 3;
      control.claimLeaseId = "ordinary-reuse";
      control.claim.task = { ...lease.task, title: "Updated ordinary task title" };
      yield* runner.tick();
      expect(commands).toMatchObject([
        {
          type: "message.dispatch",
          threadId: first.thread_id,
        },
      ]);

      // Emergency reuse syncs the cleaned plain-English title when stale.
      const second = (yield* factory.binding(first.thread_id))!;
      yield* factory.endTurn(second, { ending: "sleep", duration_seconds: 30 });
      commands.length = 0;
      control.claim.turn.role = "emergency";
      control.claim.attempt_num = 4;
      control.claimLeaseId = "emergency-reuse";
      control.claim.task = {
        ...lease.task,
        title: "Production incident: Queue pickup stalled (pickup_stall)",
      };
      yield* runner.tick();
      expect(commands).toMatchObject([
        {
          type: "thread.metadata.update",
          threadId: first.thread_id,
          title: "Queue pickup stalled",
        },
        {
          type: "message.dispatch",
          threadId: first.thread_id,
        },
      ]);

      // Human renames, AI-written titles, and active or pending refinement outlive a stale task title.
      let attempt = 5;
      for (const [label, payload] of [
        ["renamed", `json_object('titleRenamed', json('true'))`],
        ["ai", `json_object('titleRenamed', json('false'))`],
        ["inflight", `json_object('titleRegeneration', json_object('requestId', 'req'))`],
        ["pending", `json_object('needsRefinement', json('true'))`],
      ] as const) {
        yield* sql`UPDATE orchestration_v2_projection_threads
          SET title=${`Kept ${label}`}, payload_json=${sql.unsafe(payload)}
          WHERE thread_id=${first.thread_id}`;
        const priorLease = (yield* factory.binding(first.thread_id))!;
        yield* factory.endTurn(priorLease, { ending: "sleep", duration_seconds: 30 });
        commands.length = 0;
        control.claim.attempt_num = attempt++;
        control.claimLeaseId = `${label}-reuse`;
        yield* runner.tick();
        expect(commands).toMatchObject([{ type: "message.dispatch", threadId: first.thread_id }]);
      }
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("generates titles only for emergency launches", () =>
  Effect.gen(function* () {
    const { runner, sql, launched } = yield* setup;
    yield* runner.tick();
    yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
      VALUES('repo','repo',${import.meta.dirname},'[]',${time},${time})`;
    const inputs: object[] = [];
    const launcher = yield* Pull.makeLauncher.pipe(
      Effect.provide(
        Layer.mergeAll(
          ServerSettingsService.layerTest({}),
          NodeFileSystem.layer,
          Layer.succeed(ProcessRunner, stubProcess),
          threadLaunchLayer((input) =>
            Effect.sync(() => {
              inputs.push(input);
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
    const title = "Production incident: Queue pickup stalled (pickup_stall)";
    for (const [role, is_emergency] of [
      ["emergency", false],
      ["execute", true],
      ["review", true],
      ["execute", false],
    ] as const)
      yield* launcher({
        ...launched[0]!,
        lease_json: JSON.stringify({
          ...lease,
          turn: { ...lease.turn, role },
          task: { ...lease.task, title, is_emergency },
        }),
      });
    const generated = { title: "Queue pickup stalled", generateTitle: true, titleRenamed: false };
    expect(inputs).toMatchObject([
      generated,
      generated,
      { title, titleRenamed: true },
      { title, titleRenamed: true },
    ]);
    expect(inputs[2]).not.toHaveProperty("generateTitle");
    expect(inputs[3]).not.toHaveProperty("generateTitle");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
