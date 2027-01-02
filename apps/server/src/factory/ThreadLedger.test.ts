import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { it, expect } from "@effect/vitest";
import {
  AuthEnvironmentMaintainScope,
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import { CommandId, MessageId, ThreadId, ProjectId, RunId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DecisionHits,
  FactoryGraphResponse,
  FactoryGetTaskResult,
  FactorySearchTasksResult,
  FactoryOpsStrip,
  FactoryRecall,
} from "@t3tools/contracts/factory";
import { SessionEnvironment } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Authority from "./FactoryAuthority.ts";
import { FactoryClient } from "./FactoryClient.ts";
import * as ThreadAlerts from "./ThreadAlerts.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  projectEvent,
  projectMessage,
  time,
  serveFactory,
  deadline,
  thread,
  threadManagementLayer,
  threadLaunchLayer,
  successfulProcess,
} from "./factory.testkit.ts";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { layerEnvironmentAuth } from "../peer/PeerLinks.testkit.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerHttp from "../http.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import * as Ref from "effect/Ref";
import * as DateTime from "effect/DateTime";
import * as TestClock from "effect/testing/TestClock";
import { makeRun, runEvent } from "../../testkit/PersistenceFixtures.ts";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as ThreadStages from "./ThreadStages.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { layerWithRegistry } from "../../testkit/ProviderReplayHarness.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../testkit/CapturingCodexAdapter.ts";
import { layerFromAdapters } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import {
  ARCHIVE_STALE_THREADS_PATH,
  DEFAULT_STALE_THREAD_THRESHOLDS,
  StaleThreadArchivalReport,
} from "../orchestration-v2/staleThreadArchivalSchema.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as Queries from "./FactoryQueries.ts";

const isRecall = Schema.is(FactoryRecall);
const isArchivalReport = Schema.is(StaleThreadArchivalReport);
const message = (
  id: string,
  text: string,
  role: "user" | "assistant" = "user",
  createdBy: "user" | "agent" = "user",
) => projectMessage(ThreadId.make("root"), id, text, { role, createdBy });
it.effect(
  "preserves v0, requires human evidence, pairs answers, supersedes constraints and bounds dense capsules",
  () =>
    Effect.gen(function* () {
      yield* thread("root");
      const ledger = yield* ThreadLedger.make;
      const goal = "Keep the old scope. Use v1. " + "🦊".repeat(900);
      yield* message("first", goal);
      yield* message("answer", "Acknowledged.", "assistant", "agent");
      yield* message("bot", "New scope", "user", "agent");
      expect((yield* ledger.read("root")).capsule.latestCharter).toEqual(goal);
      expect((yield* ledger.spine("root"))[0]?.answer?.messageId).toBe("answer");
      const old = yield* ledger.note("root", {
        kind: "constraint",
        text: "Keep the old scope.",
        evidenceMessageId: "first",
      });
      expect((yield* ledger.entries("root"))[0]).toMatchObject({
        kind: "charter",
        evidenceMessageId: "first",
      });
      const oldVersion = yield* ledger.note("root", {
        kind: "constraint",
        text: "Use v1.",
        evidenceMessageId: "first",
      });
      for (const evidenceMessageId of ["bot", "answer", undefined, "first"]) {
        expect(
          yield* Effect.flip(
            ledger.note("root", { kind: "charter", text: "New scope", evidenceMessageId }),
          ),
        ).toBeInstanceOf(ThreadLedger.FactoryError);
      }
      yield* message("second", "New scope. Keep tests.");
      yield* ledger.note("root", {
        kind: "charter",
        text: "New scope.",
        evidenceMessageId: "second",
        supersedes: [old, oldVersion],
      });
      yield* ledger.note("root", {
        kind: "constraint",
        text: "Keep tests.",
        evidenceMessageId: "second",
      });
      yield* ledger.note("root", { kind: "rejected", text: "Ignore guesses." });
      const { capsule } = yield* ledger.read("root");
      expect(capsule.charterVersion).toBe(1);
      expect(capsule.latestCharter).toBe("New scope.");
      expect(capsule.humanSpineCount).toBe(2);
      expect(capsule.bindingConstraints.map((e) => e.text)).toEqual(["Keep tests."]);
      expect((yield* ledger.entries("root"))[0]?.status).toBe("superseded");
      const pinned = yield* ledger.render("root", "🔄".repeat(2000));
      expect(Buffer.byteLength(pinned)).toBeLessThanOrEqual(1500);
      expect(pinned).toContain("Advisory");
      expect(pinned).toContain("Rejected · Ignore guesses.");
      expect(pinned).not.toContain(old + " Keep the old scope.");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps the original constraint and artifacts when a parent revises a fork's ledger", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(time));
    const { threadId } = yield* thread("root");
    const ledger = yield* ThreadLedger.make;
    const first = makeRun(threadId, RunId.make("first"), yield* DateTime.now);
    yield* projectEvent(runEvent("run", "run.created", first));
    yield* projectMessage(threadId, first.userMessageId, "Keep v1.", { runId: first.id });
    const constraint = yield* ledger.note(threadId, {
      kind: "constraint",
      text: "Keep v1.",
      evidenceMessageId: first.userMessageId,
    });
    yield* ledger.publish(threadId, { name: "before", ref: "v1" });
    yield* thread("fork");
    yield* TestClock.adjust("1 second");
    yield* message("revision", "Use v2.");
    yield* ledger.note(threadId, {
      kind: "constraint",
      text: "Use v2.",
      evidenceMessageId: "revision",
      supersedes: constraint,
    });
    yield* ledger.publish(threadId, { name: "after", ref: "v2" });
    // Rollback rewrites completed_at. An artifact written afterwards must not become
    // visible to recovery of the pre-rollback run.
    yield* sql`UPDATE orchestration_v2_projection_runs
      SET status='rolled_back', completed_at='2026-01-01T00:00:05.000Z'
      WHERE run_id=${first.id}`;
    yield* ledger.publish(threadId, { name: "after-rollback", ref: "v3" });
    const recovery = yield* ledger.render(threadId, "recovery", {
      messageIds: [first.userMessageId],
      runIds: [first.id],
      forkId: undefined,
    });
    expect(recovery).not.toContain("after-rollback");
    const pinned = yield* ledger.render(threadId, "fork", {
      messageIds: [first.userMessageId],
      runIds: [first.id],
      forkId: "fork",
    });
    expect(pinned).toContain(constraint + " Keep v1.");
    expect(pinned).toContain("before · v1");
    expect(pinned).not.toContain("v2");
    expect((yield* ledger.read(threadId)).capsule.bindingConstraints[0]?.text).toBe("Use v2.");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const projectRootRun = Effect.fnUntraced(function* (ordinal: number, text: string) {
  const root = ThreadId.make("root");
  const run = makeRun(root, RunId.make("run-" + ordinal), yield* DateTime.now, { ordinal });
  yield* projectEvent(runEvent(run.id, "run.created", run));
  yield* projectMessage(root, run.userMessageId, text, { runId: run.id });
  return run;
});

const forkRoot = Effect.fnUntraced(function* (runId: RunId, captured: readonly RunId[] | null) {
  const sql = yield* SqlClient.SqlClient;
  yield* thread("fork");
  yield* sql`UPDATE orchestration_v2_projection_threads SET
    payload_json=${JSON.stringify({
      lineage: { parentThreadId: "root", relationshipToParent: "fork" },
      forkedFrom: { type: "run", threadId: "root", runId },
    })},
    created_at=${yield* ThreadLedger.nowIso},
    fork_run_ids_json=${captured === null ? null : JSON.stringify(captured)}
    WHERE thread_id='fork'`;
});

it.effect("excludes a post-fork decision citing a visible pre-fork message", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse(time));
    yield* thread("root");
    const ledger = yield* ThreadLedger.make;
    const run = yield* projectRootRun(1, "Choose a version.");
    const evidenceMessageId = run.userMessageId;
    yield* ledger.note("root", { kind: "decision", text: "Before", evidenceMessageId });
    yield* forkRoot(run.id, [run.id]);
    yield* TestClock.adjust("1 second");
    yield* ledger.note("root", { kind: "decision", text: "After", evidenceMessageId });
    const { capsule } = yield* ledger.read("root", 0, {
      forkId: "fork",
      runIds: [run.id],
      messageIds: [evidenceMessageId],
    });
    expect(capsule.advisoryItems.map((item) => item.text)).toEqual(["Before"]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps a delegated child's binding when the source supersedes it after the fork", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(time));
    yield* thread("root");
    const ledger = yield* ThreadLedger.make;
    const first = yield* projectRootRun(1, "Keep v1.");
    const original = yield* ledger.note("root", {
      kind: "constraint",
      text: "Keep v1.",
      evidenceMessageId: first.userMessageId,
    });
    const second = yield* projectRootRun(2, "Use v2.");
    yield* forkRoot(second.id, [first.id, second.id]);
    yield* thread("child");
    yield* sql`UPDATE orchestration_v2_projection_threads SET
      payload_json='{"lineage":{"parentThreadId":"fork","relationshipToParent":"spinoff"}}'
      WHERE thread_id='child'`;
    yield* TestClock.adjust("1 second");
    yield* ledger.note("root", {
      kind: "constraint",
      text: "Use v2.",
      evidenceMessageId: second.userMessageId,
      supersedes: original,
    });
    // The child has its own L3, the same ID as the invisible revision on the source.
    yield* projectMessage(ThreadId.make("child"), "child-input", "Continue.");
    yield* ledger.note("child", { kind: "decision", text: "Local decision" });
    yield* ledger.note("child", { kind: "open", text: "Local question" });
    expect(yield* ledger.activeBindings("root")).toContain("Use v2.");
    const bindings = yield* ledger.activeBindings("child");
    expect(bindings).toContain("Keep v1.");
    expect(bindings).not.toContain("Use v2.");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("excludes runs rolled back before a historical fork without captured run IDs", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(time));
    yield* thread("root");
    const ledger = yield* ThreadLedger.make;
    const first = yield* projectRootRun(1, "Discard this.");
    yield* ledger.note("root", {
      kind: "constraint",
      text: "Discard this.",
      evidenceMessageId: first.userMessageId,
    });
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='rolled_back',
      completed_at=${time} WHERE run_id=${first.id}`;
    yield* TestClock.adjust("1 second");
    const second = yield* projectRootRun(2, "Keep this.");
    yield* ledger.note("root", {
      kind: "constraint",
      text: "Keep this.",
      evidenceMessageId: second.userMessageId,
    });
    yield* forkRoot(second.id, null);
    yield* TestClock.adjust("1 second");
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='rolled_back',
      completed_at=${yield* ThreadLedger.nowIso} WHERE run_id=${second.id}`;
    const bindings = yield* ledger.activeBindings("fork");
    expect(bindings).toContain("Keep this.");
    expect(bindings).not.toContain("Discard this.");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("resolves delegated constraints at a fork's captured run boundary", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* TestClock.setTime(Date.parse(time));
    const { threadId: rootId } = yield* thread("root");
    yield* thread("child");
    const first = makeRun(rootId, RunId.make("run:fork-boundary-1"), yield* DateTime.now, {
      ordinal: 1,
    });
    yield* projectEvent(runEvent("run:fork-boundary-1", "run.created", first));
    yield* projectMessage(rootId, first.userMessageId, "Use v1.", { runId: first.id });
    const ledger = yield* ThreadLedger.make;
    yield* ledger.note(rootId, {
      kind: "constraint",
      text: "Use v1.",
      evidenceMessageId: first.userMessageId,
    });
    yield* sql`UPDATE orchestration_v2_projection_threads SET
      payload_json='{"lineage":{"parentThreadId":"root","relationshipToParent":"spinoff"}}',
      fork_run_ids_json=${JSON.stringify([first.id])}
      WHERE thread_id='child'`;
    yield* TestClock.adjust("1 second");
    const second = makeRun(rootId, RunId.make("run:fork-boundary-2"), yield* DateTime.now, {
      ordinal: 2,
    });
    yield* projectEvent(runEvent("run:fork-boundary-2", "run.created", second));
    yield* projectMessage(rootId, second.userMessageId, "Use v2.", { runId: second.id });
    yield* ledger.note(rootId, {
      kind: "constraint",
      text: "Use v2.",
      evidenceMessageId: second.userMessageId,
    });
    const bindings = yield* ledger.activeBindings("child");
    expect(bindings).toContain("Use v1.");
    expect(bindings).not.toContain("Use v2.");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "publishes immutable artifacts, inherits parent constraints via lineage and recalls settled family members",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* thread("root");
      yield* thread("child");
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"lineage":{"parentThreadId":"root","relationshipToParent":"spinoff"}}'
        WHERE thread_id='child'`;
      yield* message("human", "Use SQLite.");
      const ledger = yield* ThreadLedger.make;
      yield* ledger.note("root", {
        kind: "constraint",
        text: "Use SQLite.",
        evidenceMessageId: "human",
      });
      expect(yield* ledger.activeBindings("child")).toContain("Use SQLite.");
      const artifact = {
        name: "benchmark",
        ref: "sha256:abc",
        fields: { verified: true, part: 1 },
      };
      const id = yield* ledger.publish("child", artifact);
      expect(yield* ledger.publish("child", artifact)).toBe(id);
      expect(
        yield* Effect.flip(ledger.publish("child", { ...artifact, ref: "other" })),
      ).toBeInstanceOf(ThreadLedger.FactoryError);
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"lineage":{"parentThreadId":"root","relationshipToParent":"spinoff"},"settledOverride":"settled","settledAt":"2026-02-01"}'
        WHERE thread_id='child'`;
      const queries = yield* Queries.make;
      const recall = yield* queries.recall("benchmark");
      expect(isRecall(recall)).toBe(true);
      expect(recall.groups).toHaveLength(1);
      expect(recall.groups[0]?.rootThreadId).toBe("root");
      expect(recall.groups[0]?.matchingNodes.length).toBeGreaterThanOrEqual(1);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

// The real relay of a server with no T3 Connect link, which publishes nothing.
const unlinkedRelayLayer = Layer.effect(
  AgentAwarenessRelay.AgentAwarenessRelay,
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService;
    return yield* AgentAwarenessRelay.makeWithSource({
      threads,
      projects: {
        snapshot: Effect.succeed({ projects: [], updatedAt: time }),
        getById: () => Effect.succeedNone,
      },
    });
  }),
).pipe(
  Layer.provide(
    Layer.mergeAll(
      threadManagementLayer,
      Sqlite.layerMemory,
      FetchHttpClient.layer,
      EnvironmentKeys.layer.pipe(Layer.provideMerge(layerEnvironmentAuth("factory-relay-"))),
    ),
  ),
);
const layer = Layer.mergeAll(
  threadManagementLayer,
  unlinkedRelayLayer,
  Sqlite.layerMemory,
  Layer.succeed(Workflows.Workflows, Workflows.disabled),
  threadLaunchLayer(() => Effect.die("No launch expected")),
  Layer.succeed(ProcessRunner.ProcessRunner, {
    run: ({ args }) =>
      Effect.succeed({
        ...successfulProcess,
        code:
          args[3] === "hub" && args[5] !== "/a" && args[5] !== "/api/dag/board?summary=1"
            ? ChildProcessSpawner.ExitCode(66)
            : successfulProcess.code,
        stdout:
          args[5] === "/a"
            ? JSON.stringify({ ok: true, todo: { id: "a", title: "First", status: "ready" } })
            : args[5] === "/api/dag/board?summary=1"
              ? JSON.stringify({ ok: true, owner: "alice" })
              : args[1] === "list"
                ? JSON.stringify({
                    ok: true,
                    todos: [
                      { id: "a", title: "First", kind: "lever", status: "ready" },
                      {
                        id: "b",
                        title: "Second",
                        kind: "goal",
                        priority: "p0",
                        status: "ready",
                        blocked_by: [{ id: "a", title: "First" }],
                      },
                    ],
                  })
                : "{}",
      }),
  }),
  layerEnvironmentAuth("factory-routes-"),
);
it.effect("archives stale threads only for the maintain scope and an explicit dryRun", () =>
  Effect.gen(function* () {
    const authService = yield* EnvironmentAuth.EnvironmentAuth;
    const route = yield* HttpRouter.toHttpEffect(ServerHttp.layerFactoryRoutes);
    const call = (body: unknown, token?: string) =>
      route.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          HttpServerRequest.fromWeb(
            new Request("https://test.example" + ARCHIVE_STALE_THREADS_PATH, {
              method: "POST",
              headers: {
                "content-type": "application/json",
                ...(token === undefined ? {} : { authorization: "Bearer " + token }),
              },
              body: JSON.stringify(body),
            }),
          ),
        ),
        Effect.map((response) => HttpServerResponse.toWeb(response)),
      );
    const input = { ...DEFAULT_STALE_THREAD_THRESHOLDS, dryRun: true };
    const agent = yield* authService.issueMcpClientSession({
      label: "agent",
      access: "full-access",
      peerLink: false,
      client: { deviceType: "bot" },
    });
    const operator = yield* authService.issueSession({ scopes: [AuthOrchestrationOperateScope] });
    const owner = yield* authService.issueSession({ scopes: [AuthEnvironmentMaintainScope] });
    expect((yield* call(input)).status).toBe(401);
    expect((yield* call(input, agent.token)).status).toBe(401);
    expect((yield* call(input, operator.token)).status).toBe(403);
    expect((yield* call(DEFAULT_STALE_THREAD_THRESHOLDS, owner.token)).status).toBe(400);
    const response = yield* call(input, owner.token);
    expect(response.status).toBe(200);
    expect(isArchivalReport(yield* Effect.promise(() => response.json()))).toBe(true);
  }).pipe(Effect.provide(Layer.merge(makeScheduledTaskServiceLayer(), layer))),
);
it.effect(
  "factory routes apply read and operate scopes, validate actions and return typed JSON",
  () =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService;
      const create = (id: string) =>
        threads.dispatch({
          type: "thread.create",
          commandId: CommandId.make("create:" + id),
          threadId: ThreadId.make(id),
          projectId: ProjectId.make("project"),
          title: id,
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
          runtimeMode: "full-access",
          interactionMode: "default",
          isFactory: true,
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
      yield* thread("root");
      yield* message("one", "Search this.");
      const authService = yield* EnvironmentAuth.EnvironmentAuth;
      const read = yield* authService.issueSession({ scopes: [AuthOrchestrationReadScope] });
      const operate = yield* authService.issueSession({ scopes: [AuthOrchestrationOperateScope] });
      const route = yield* HttpRouter.toHttpEffect(ServerHttp.layerFactoryRoutes);
      const call = (path: string, body?: unknown, auth: "read" | "operate" | null = "read") =>
        route.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("https://test.example/api/factory/" + path, {
                headers: {
                  ...(auth
                    ? {
                        authorization:
                          "Bearer " + (auth === "operate" ? operate.token : read.token),
                      }
                    : {}),
                  "content-type": "application/json",
                },
                ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
              }),
            ),
          ),
          Effect.map((r) => HttpServerResponse.toWeb(r)),
        );
      expect((yield* call("ops-strip", undefined, null)).status).toBe(401);
      for (const [path, schema] of [
        ["ops-strip", FactoryOpsStrip],
        ["graph", FactoryGraphResponse],
        ["recall?q=search", FactoryRecall],
        ["decisions?q=search", DecisionHits],
      ] as const) {
        const response = yield* call(path);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(Schema.is(schema)(yield* Effect.promise(() => response.json()))).toBe(true);
      }
      expect((yield* call("graph", undefined, null)).status).toBe(401);
      expect((yield* call("graph/action", {})).status).toBe(403);
      expect(
        (yield* call(
          "graph/action",
          { action: "promote", environmentId: "other", nodeId: "a", slot: 5 },
          "operate",
        )).status,
      ).toBe(400);
      expect(
        (yield* call(
          "graph/action",
          { action: "promote", environmentId: "other", nodeId: "a", slot: 1 },
          "operate",
        )).status,
      ).toBe(409);
      const graph = yield* call("graph");
      expect(yield* Effect.promise(() => graph.json())).toMatchObject({
        leverageRanking: ["a"],
        edges: [{ from: "a", to: "b", kind: "blocks" }],
      });
      const capsule = yield* call("thread/root/capsule");
      expect(yield* Effect.promise(() => capsule.json())).toMatchObject({
        latestCharter: "Search this.",
      });
      expect((yield* call("thread/missing/capsule")).status).toBe(404);
      expect((yield* call("ops-action", {})).status).toBe(403);
      expect((yield* call("ops-action", {}, "operate")).status).toBe(400);
      yield* create("finish");
      yield* ThreadAlerts.update(ThreadId.make("finish"), "needs_human", "Confirm the release");
      const strip = yield* call("ops-strip");
      const board = yield* Effect.promise(() => strip.json()).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(FactoryOpsStrip)),
      );
      const scope = "?environmentId=" + encodeURIComponent(board.environmentId);
      for (const [path, schema] of [
        ["graph/search" + scope + "&q=First&limit=1", FactorySearchTasksResult],
        ["graph/task" + scope + "&nodeId=a", FactoryGetTaskResult],
      ] as const) {
        expect((yield* call(path, undefined, null)).status).toBe(401);
        const response = yield* call(path);
        expect(response.status).toBe(200);
        expect(Schema.is(schema)(yield* Effect.promise(() => response.json()))).toBe(true);
      }
      expect((yield* call("graph/task" + scope + "&nodeId=..")).status).toBe(400);
      expect((yield* call("graph/search" + scope + "&limit=0")).status).toBe(400);
      for (const [flag, status] of [
        ["includeTelemetry=true", 200],
        ["include_telemetry=0", 200],
        ["includeTelemetry=maybe", 400],
      ] as const)
        expect((yield* call(`graph/search${scope}&${flag}`)).status).toBe(status);
      for (const hours of ["0", "169", "1.5", "day", ""])
        expect((yield* call("digest?window_hours=" + hours)).status).toBe(400);
      // Valid windows reach the operation, which has no Factory in this harness.
      for (const query of ["", "?window_hours=1", "?window_hours=168"])
        expect((yield* call("digest" + query)).status).toBe(404);
      expect((yield* call("digest", undefined, null)).status).toBe(401);
      const item = board.needsYou[0]!;
      const action = {
        environmentId: board.environmentId,
        threadId: item.threadId,
        id: item.id,
        revision: item.revision,
        optionId: "clear",
      };
      expect((yield* call("ops-action", action)).status).toBe(403);
      expect(
        (yield* call("ops-action", { ...action, environmentId: "other" }, "operate")).status,
      ).toBe(409);
      expect((yield* call("ops-action", { ...action, revision: "old" }, "operate")).status).toBe(
        409,
      );
      expect(
        (yield* call("ops-action", { ...action, note: "x".repeat(12001) }, "operate")).status,
      ).toBe(400);
      expect(item.kind).toBe("needs_human");
      expect((yield* call("ops-action", action, "operate")).status).toBe(200);
      expect((yield* call("ops-action", action, "operate")).status).toBe(409);
    }).pipe(Effect.provide(Layer.merge(makeScheduledTaskServiceLayer(), layer))),
);

it.effect(
  "enrolls a new Factory chat before opening the provider and keeps replies on turn one",
  () =>
    Effect.gen(function* () {
      const turns = yield* Ref.make<readonly CapturedTurn[]>([]);
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
      const agent = makeCapturingCodexAdapter(turns, { response: "Done", modelSelection });
      const opened: (Record<string, string> | undefined)[] = [];
      const creates: { auth?: string | undefined; body: unknown }[] = [];
      const url = yield* serveFactory((request, text) => {
        const send = HttpServerResponse.jsonUnsafe;
        if (request.url.endsWith("/reconcile"))
          return send({ draining: false, ownership_uncertain: false, leases: [] });
        if (request.url.endsWith("/validate"))
          return send({ ownership: "owned", lease_expires_at: deadline });
        if (request.method !== "POST" || request.url !== "/v1/tasks")
          return send({ message: "Unexpected request" }, { status: 400 });
        const body = JSON.parse(text);
        creates.push({ auth: request.headers.authorization, body });
        if (body.thread_id === "offline")
          return send({ message: "Factory unavailable" }, { status: 503 });
        const task = { id: "example", title: body.title, state: "running", autonomy: "human" };
        const turn = {
          id: "first",
          turn_seq: 1,
          task_id: task.id,
          role: "execute",
          state: "active",
          environment_id: "lab",
          thread_id: body.thread_id,
          thread_bookmark_msg_id: body.thread_bookmark_msg_id,
        };
        return send(
          {
            ...task,
            turns: [turn],
            lease: {
              lease_id: "lease",
              task,
              turn,
              attempt_num: 1,
              phase: "active",
              shipping_allowed: true,
              boot_generation: 1,
              fencing_token: 9,
              lease_expires_at: deadline,
              prior_turns: [],
              disallowed_tools: [],
              reuse_thread: true,
            },
          },
          { status: 201 },
        );
      });
      const worker = new FactoryClient(url, "worker");
      const authority = Layer.effect(
        Authority.FactoryAuthority,
        Authority.make(worker, "lab", 1, "tester", new FactoryClient(url, "operator")).pipe(
          Effect.tap((factory) => factory.reconcile()),
        ),
      ).pipe(Layer.provide(Sqlite.layerMemory));
      const layer = layerWithRegistry(
        { name: "factory-chat" },
        layerFromAdapters([
          {
            ...agent,
            openSession: (input) =>
              Effect.gen(function* () {
                opened.push(yield* SessionEnvironment);
                return yield* agent.openSession(input);
              }),
          },
        ]),
        { databaseLayer: Sqlite.layerMemory },
      ).pipe(Layer.provideMerge(authority));
      yield* Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        const factory = (yield* Authority.FactoryAuthority)!;
        const brief = "Check the build\nInclude the logs.";
        const send = Effect.fnUntraced(function* (name: string, first: boolean) {
          const threadId = ThreadId.make(name);
          const messageId = MessageId.make(name + (first ? "-start" : "-reply"));
          const common = {
            threadId,
            commandId: CommandId.make("send-" + messageId),
            createdBy: "user" as const,
            creationSource: first ? ("mobile" as const) : ("web" as const),
          };
          const sent = yield* engine.dispatch(
            first
              ? {
                  ...common,
                  type: "thread.create",
                  projectId: ProjectId.make("project"),
                  title: "New thread",
                  modelSelection,
                  runtimeMode: "full-access",
                  interactionMode: "default",
                  isFactory: true,
                  branch: null,
                  worktreePath: null,
                  initialMessage: { messageId, text: brief, attachments: [] },
                }
              : {
                  ...common,
                  type: "message.dispatch",
                  messageId,
                  text: "Continue",
                  attachments: [],
                  dispatchMode: { type: "start_immediately" },
                },
          );
          yield* engine.streamStoredEventsFrom({ threadId, afterSequence: sent.sequence }).pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.userMessageId === messageId &&
                (event.payload.status === "completed" || event.payload.status === "failed"),
            ),
            Stream.runHead,
          );
          return yield* engine.getThreadProjection(threadId);
        });
        const first = yield* send("new", true);
        expect(first.messages.find((message) => message.id === "new-start")?.text).toBe(brief);
        expect(creates).toEqual([
          {
            auth: "Bearer operator",
            body: expect.objectContaining({
              title: "Check the build",
              brief,
              autonomy: "human",
              role: "execute",
              claim_immediately: true,
              worker_id: "lab",
              environment_id: "lab",
              thread_id: "new",
              thread_bookmark_msg_id: "new-start",
              source_kind: "human",
              source_key: expect.any(String),
              created_by: "tester",
            }),
          },
        ]);
        const binding = yield* factory.binding("new");
        expect(binding).toMatchObject({
          state: "active",
          factory_task_id: "example",
          lease_id: "lease",
        });
        expect(yield* Authority.readClaim(binding!)).toMatchObject({
          shipping_allowed: true,
          turn: { turn_seq: 1, role: "execute", thread_bookmark_msg_id: "new-start" },
        });
        expect(worker.boardChanged.isOpen()).toBe(true);
        expect(opened).toEqual([
          expect.objectContaining({
            FACTORY_LEASE_ID: "lease",
            FACTORY_TASK_ID: "example",
            FACTORY_FENCING_TOKEN: "9",
          }),
        ]);
        expect(first.runs.at(-1)?.status).toBe("completed");
        expect((yield* send("new", false)).runs.at(-1)?.status).toBe("completed");
        expect(creates).toHaveLength(1);
        const prompts = (yield* Ref.get(turns)).map((turn) => turn.text);
        expect(prompts[0]).toContain(
          "[Factory Turn 1 · execute · task example · lease active — enrolled from new Factory chat. First call t3_factory_task_update",
        );
        expect(prompts[0]?.endsWith(brief)).toBe(true);
        expect(prompts[1]).toBe(
          "[Factory Turn 1 · execute · task example · lease active]\nContinue",
        );
        const failed = yield* send("offline", true);
        expect(failed.runs.at(-1)?.status).toBe("failed");
        expect(failed.turnItems.some((item) => item.title === "Factory enrollment failed")).toBe(
          true,
        );
        expect((yield* send("offline", false)).runs.at(-1)?.status).toBe("failed");
        expect(creates).toHaveLength(2);
        expect(yield* factory.binding("offline")).toBeUndefined();
        expect(opened).toHaveLength(1);
        expect(yield* Ref.get(turns)).toHaveLength(2);
      }).pipe(Effect.provide(layer));
    }),
);

it.effect(
  "injects the current stage on each provider prompt without modifying the human transcript",
  () =>
    Effect.gen(function* () {
      const turns = yield* Ref.make<readonly CapturedTurn[]>([]);
      const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "test" };
      const agent = makeCapturingCodexAdapter(turns, { response: "Acknowledged.", modelSelection });
      const layer = Layer.merge(
        Sqlite.layerMemory,
        layerWithRegistry({ name: "stage-contract" }, layerFromAdapters([agent]), {
          databaseLayer: Sqlite.layerMemory,
        }),
      );
      yield* Effect.gen(function* () {
        const engine = yield* Orchestrator.OrchestratorV2;
        const threadId = ThreadId.make("stage-thread");
        const stages = yield* ThreadStages.make;
        const sql = yield* SqlClient.SqlClient;
        yield* engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("stage:create"),
          threadId,
          projectId: ProjectId.make("project"),
          title: "Review report",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "plan",
          isFactory: true,
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* stages.initialize(threadId, "plan");
        const send = Effect.fnUntraced(function* (id: string) {
          const sent = yield* engine.dispatch({
            type: "message.dispatch",
            threadId,
            messageId: MessageId.make(id),
            commandId: CommandId.make("send:" + id),
            text: id,
            createdBy: "user",
            creationSource: "web",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });
          yield* engine.streamStoredEventsFrom({ threadId, afterSequence: sent.sequence }).pipe(
            Stream.filter(
              (s) =>
                s.event.type === "run.updated" &&
                s.event.payload.userMessageId === id &&
                (s.event.payload.status === "completed" || s.event.payload.status === "failed"),
            ),
            Stream.runHead,
          );
          const projection = yield* engine.getThreadProjection(threadId);
          expect(projection.runs.at(-1)?.status).toBe("completed");
          return (yield* Ref.get(turns)).at(-1)?.text;
        });
        const plan = yield* send("Discuss");
        expect(plan).toContain('stage="plan"');
        expect(plan).toContain('t3_thread_stage(stage:"working")');
        expect(plan).toContain("stay in plan");
        yield* stages.set(threadId, { stage: "working" });
        const working = yield* send("Proceed");
        expect(working).toContain('t3_thread_stage(stage:"review"');
        expect(working).toContain("NEVER manage rollout");
        expect(working).toContain("waitingOnKind");
        expect(working).toContain("opening this thread cold");
        expect(working).toContain("concrete Option A versus Option B behavior");
        expect(working).toContain("decisionNeeded");
        yield* stages.set(threadId, {
          stage: "waiting",
          waitingOn: "CI",
          waitingOnKind: "ci",
          waitingOnRef: "run-42",
        });
        expect(yield* send("Status")).toContain("Stay quiet");
        expect(yield* stages.current(threadId)).toMatchObject({
          stage: "waiting",
          waitingOn: "CI",
        });
        yield* stages.set(threadId, {
          stage: "review",
          verdict: "Ready",
          whatChanged: "Fixed the cache key",
          risk: "Cold start",
        });
        const review = yield* send("What changed?");
        expect(review).toContain("Wait for the human");
        expect(review).toContain("stay in review");
        expect(review).toContain("Do not edit code");
        expect(review).toContain("opening this thread cold");
        expect(review).toContain("concrete Option A versus Option B behavior");
        expect(review).toContain("whatChanged");
        expect(review).toContain('t3_thread_stage(stage:"shipping")');
        expect(review).toContain('t3_thread_stage(stage:"working")');
        yield* send("yes to 1 and 2");
        const approval = (yield* engine.getThreadProjection(threadId)).runs.at(-1)!;
        yield* stages.set(threadId, { stage: "shipping" }, approval.id);
        const shipping = yield* send("Ship");
        expect(shipping).toContain("NEVER manage rollout");
        expect(shipping).not.toContain("Prod Release Train");
        expect(shipping).not.toContain("t3_factory_turn_end");
        expect(shipping).not.toContain('t3_thread_organize(action:"settle")');
        // Non-factory chats must NEVER receive <t3_thread_stage> instructions.
        const chatId = ThreadId.make("plain-chat");
        yield* engine.dispatch({
          type: "thread.create",
          commandId: CommandId.make("chat:create"),
          threadId: chatId,
          projectId: ProjectId.make("project"),
          title: "Normal chat",
          modelSelection,
          runtimeMode: "full-access",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* stages.initialize(chatId, "working");
        expect(yield* stages.instructions(chatId)).toBe("");
        // A task can be linked after creation. Later thread events must keep its mode.
        const manager = yield* ThreadManagementService;
        yield* manager.promoteToFactory(chatId);
        yield* manager.promoteToFactory(chatId);
        expect(
          yield* sql`SELECT event_type,json_type(payload_json,'$.isFactory') mode
          FROM orchestration_events WHERE stream_id=${chatId} AND event_type='thread.metadata-updated'`,
        ).toEqual([{ event_type: "thread.metadata-updated", mode: "true" }]);
        yield* engine.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("chat:rename"),
          threadId: chatId,
          title: "Linked chat",
        });
        expect(
          yield* sql`SELECT is_factory, json_type(payload_json, '$.isFactory') mode FROM orchestration_v2_projection_threads WHERE thread_id=${chatId}`,
        ).toEqual([{ is_factory: 1, mode: "true" }]);
        expect(
          (yield* engine.getThreadProjection(threadId)).messages
            .filter((m) => m.role === "user")
            .map((m) => m.text),
        ).toEqual(["Discuss", "Proceed", "Status", "What changed?", "yes to 1 and 2", "Ship"]);
      }).pipe(Effect.provide(layer));
    }),
);
