import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { it, expect } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  CommandId,
  MessageId,
  ThreadId,
  ProjectId,
  ProviderInstanceId,
  AuthOrchestrationOperateScope,
  DecisionHits,
  FactoryGraphResponse,
  FactoryGetTaskResult,
  FactorySearchTasksResult,
  FactoryOpsStrip,
  FactoryRecall,
} from "@t3tools/contracts";
import * as ThreadAlerts from "./ThreadAlerts.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import {
  projectMessage,
  deadline,
  thread,
  threadManagementLayer,
  threadLaunchLayer,
  successfulProcess,
} from "./factory.testkit.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { AgentAwarenessRelay } from "../relay/AgentAwarenessRelay.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { layerEnvironmentAuth } from "../peer/PeerLinks.testkit.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerHttp from "../http.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ThreadStages from "./ThreadStages.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import { layerWithRegistry } from "../orchestration-v2/testkit/ProviderReplayHarness.ts";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../orchestration-v2/testkit/CapturingCodexAdapter.ts";
import { layerFromAdapters } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ReviewBudgetService from "./ReviewBudgetService.ts";
import * as SplitTools from "./SplitTools.ts";
import * as Queries from "./FactoryQueries.ts";

const isRecall = Schema.is(FactoryRecall);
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
      expect((yield* ledger.entries("root"))[0]).toMatchObject({
        kind: "charter",
        evidenceMessageId: "first",
      });
      yield* message("answer", "Acknowledged.", "assistant", "agent");
      yield* message("bot", "New scope", "user", "agent");
      expect((yield* ledger.read("root")).capsule.latestCharter).toEqual(goal);
      expect((yield* ledger.spine("root"))[0]?.answer?.messageId).toBe("answer");
      const old = yield* ledger.note("root", {
        kind: "constraint",
        text: "Keep the old scope.",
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

it.effect(
  "detours wait for a matching immutable artifact, spinoffs stay independent and recall includes settled family members",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* thread("root");
      yield* message("human", "Use SQLite.");
      const { ledger, split } = yield* SplitTools.make;
      yield* ledger.note("root", {
        kind: "constraint",
        text: "Use SQLite.",
        evidenceMessageId: "human",
      });
      const request = {
        title: "Report",
        task: "Write report",
        deadline,
        name: "benchmark",
        predicate: { verified: true },
      };
      for (const [parent, child] of [
        ["root", "one"],
        ["one", "two"],
        ["two", "three"],
      ] as const) {
        const result = yield* split(parent, request, () =>
          thread(child).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
        );
        expect(result.parked).toBe(true);
        expect(result.yakShaveCheckRequired).toBe(child === "three");
      }
      expect(yield* ledger.activeBindings("three")).toContain("Use SQLite.");
      const independent = yield* split("root", { title: "Research", task: "Find examples" }, () =>
        thread("side").pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
      );
      expect(independent.parked).toBe(false);
      expect(independent.relationship).toBe("spinoff");
      const artifact = {
        name: "benchmark",
        ref: "sha256:abc",
        fields: { verified: true, part: 1 },
      };
      const id = yield* ledger.publish("one", artifact);
      expect(yield* ledger.publish("one", artifact)).toBe(id);
      expect(
        yield* Effect.flip(ledger.publish("one", { ...artifact, ref: "other" })),
      ).toBeInstanceOf(ThreadLedger.FactoryError);
      expect((yield* ledger.read("one")).capsule.openLoops).toHaveLength(0);
      yield* ledger.publish("two", { ...artifact, fields: { verified: false } });
      expect((yield* ledger.read("two")).capsule.openLoops).toHaveLength(1);
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"settledOverride":"settled","settledAt":"2026-02-01"}' WHERE thread_id='one'`;
      const queries = yield* Queries.make;
      const recall = yield* queries.recall("benchmark");
      expect(isRecall(recall)).toBe(true);
      expect(recall.groups).toHaveLength(1);
      expect(recall.groups[0]?.rootThreadId).toBe("root");
      expect(recall.groups[0]?.matchingNodes.length).toBeGreaterThan(1);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("review rounds are serialized and receipt replays cost nothing", () =>
  Effect.gen(function* () {
    const reviews = yield* ReviewBudgetService.make;
    const results = yield* Effect.forEach(["a", "b", "c"], (key) => reviews.reserve("root", key), {
      concurrency: 3,
    });
    expect(results.filter((r) => r === "reserved")).toHaveLength(2);
    expect(yield* reviews.reserve("root", "a")).toBe("replay");
    expect(yield* reviews.reserve("root", "d")).toBe("exhausted");
    yield* reviews.release("root", "b");
    expect(yield* reviews.reserve("root", "d")).toBe("reserved");
    yield* reviews.release("root", "d");
    expect(yield* reviews.reserve("root", "e")).toBe("reserved");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const layer = Layer.mergeAll(
  threadManagementLayer,
  Layer.succeed(AgentAwarenessRelay, {
    publishThread: () => Effect.void,
    drain: Effect.void,
    requestCatchUp: () => Effect.void,
    start: () => Effect.void,
    syncFocus: () => Effect.void,
  }),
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
      const reviews = yield* ReviewBudgetService.make;
      yield* create("finish");
      for (const key of ["a", "b", "c"]) yield* reviews.reserve("finish", key);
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
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "starts a new review cycle only for human follow-ups, including before the cap opens",
  () =>
    Effect.gen(function* () {
      yield* thread("root");
      const reviews = yield* ReviewBudgetService.make;
      for (const key of ["a", "b", "c"]) yield* reviews.reserve("root", key);
      yield* message("bot", "Wake", "user", "agent");
      yield* message("agent", "Done", "assistant", "agent");
      expect(yield* reviews.reserve("root", "d")).toBe("exhausted");
      yield* message("human", "Try a new direction");
      expect(yield* reviews.reserve("root", "d")).toBe("reserved");
      expect(yield* reviews.reserve("root", "e")).toBe("reserved");
      yield* message("next", "Check one more thing");
      expect(yield* reviews.reserve("root", "f")).toBe("reserved");
      expect(yield* reviews.reserve("root", "g")).toBe("reserved");
      yield* message("next", "Edit the same message");
      expect(yield* reviews.reserve("root", "h")).toBe("exhausted");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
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
        expect(yield* stages.current(threadId)).toBeUndefined();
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
        const questions = sql`SELECT question_text FROM review_followups WHERE thread_id=${threadId} ORDER BY id`;
        yield* send("yes to 1 and 2");
        expect(yield* questions).toEqual([
          { question_text: "What changed?" },
          { question_text: "yes to 1 and 2" },
        ]);
        const approval = (yield* engine.getThreadProjection(threadId)).runs.at(-1)!;
        yield* stages.set(threadId, { stage: "shipping" }, approval.id);
        expect(yield* questions).toEqual([{ question_text: "What changed?" }]);
        const shipping = yield* send("Ship");
        expect(shipping).toContain("NEVER manage rollout");
        expect(shipping).not.toContain("Prod Release Train");
        expect(shipping).toContain('t3_factory_task(action:"complete"');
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
        // Failing the hook must also roll back the appended metadata event and projection.
        yield* sql`CREATE TEMP TRIGGER reject_rename BEFORE INSERT ON factory_pending_renames
          BEGIN SELECT RAISE(ABORT,'rename rejected'); END`;
        const rejected = yield* Effect.exit(
          engine.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make("chat:rejected"),
            threadId: chatId,
            title: "Rejected rename",
          }),
        );
        expect(rejected._tag).toBe("Failure");
        yield* sql`DROP TRIGGER reject_rename`;
        expect(
          yield* sql`SELECT title FROM orchestration_v2_projection_threads WHERE thread_id=${chatId}`,
        ).toEqual([{ title: "Normal chat" }]);
        expect(
          yield* sql`SELECT 1 FROM orchestration_events WHERE command_id='chat:rejected'`,
        ).toEqual([]);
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
