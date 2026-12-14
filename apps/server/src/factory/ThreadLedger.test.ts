import { it, expect } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  DecisionHits,
  FactoryLineage,
  FactoryOpsStrip,
  FactoryRecall,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { time, deadline, thread, threadLaunchLayer, successfulProcess } from "./factory.testkit.ts";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { AgentAwarenessRelay } from "../relay/AgentAwarenessRelay.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { layerEnvironmentAuth } from "../peer/PeerLinks.testkit.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerHttp from "../http.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import * as ReviewBudgetService from "./ReviewBudgetService.ts";
import * as SplitTools from "./SplitTools.ts";
import * as Queries from "./FactoryQueries.ts";

const isLineage = Schema.is(FactoryLineage);
const isRecall = Schema.is(FactoryRecall);
const message = (id: string, text: string, role = "user", actor = "user") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json,search_text)
    VALUES(${id},'root','r',${role},0,${time},${time},${JSON.stringify({ text, createdBy: actor })},${text})`;
  });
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
      const tree = yield* queries.lineage();
      expect(isLineage(tree)).toBe(true);
      expect(tree.totalThreads).toBe(5);
      expect(tree.roots).toHaveLength(1);
      expect(tree.roots[0]?.children.some((node) => node.settled)).toBe(true);
      yield* thread("unrelated");
      expect(yield* queries.lineage("two")).toEqual(tree);
      expect(yield* queries.lineage("absent")).toEqual({ roots: [], totalThreads: 0 });
      yield* thread("native-child");
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"lineage":{"parentThreadId":"two","rootThreadId":"two","relationshipToParent":"subagent"}}' WHERE thread_id='native-child'`;
      const nativeFamily = yield* queries.lineage("native-child");
      expect(nativeFamily.roots.map((root) => root.threadId)).toEqual(["root"]);
      expect(nativeFamily.totalThreads).toBe(6);
      expect(yield* queries.lineage("side")).toEqual(nativeFamily);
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
    yield* reviews.decide("root", "finish");
    expect(yield* reviews.reserve("root", "d")).toBe("exhausted");
    yield* reviews.release("root", "b");
    expect(yield* reviews.reserve("root", "d")).toBe("reserved");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const layer = Layer.mergeAll(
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
  Layer.succeed(ProcessRunner.ProcessRunner, { run: () => Effect.succeed(successfulProcess) }),
  layerEnvironmentAuth("factory-routes-"),
);
it.effect(
  "factory routes apply read and operate scopes, validate actions and return typed JSON",
  () =>
    Effect.gen(function* () {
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
        ["lineage", FactoryLineage],
        ["recall?q=search", FactoryRecall],
        ["decisions?q=search", DecisionHits],
      ] as const) {
        const response = yield* call(path);
        expect(response.status).toBe(200);
        expect(response.headers.get("cache-control")).toBe("private, no-store");
        expect(Schema.is(schema)(yield* Effect.promise(() => response.json()))).toBe(true);
      }
      const capsule = yield* call("thread/root/capsule");
      expect(yield* Effect.promise(() => capsule.json())).toMatchObject({
        latestCharter: "Search this.",
      });
      expect((yield* call("thread/missing/capsule")).status).toBe(404);
      expect((yield* call("ops-action", {})).status).toBe(403);
      expect((yield* call("ops-action", {}, "operate")).status).toBe(400);
      const reviews = yield* ReviewBudgetService.make;
      for (const key of ["a", "b", "c"]) yield* reviews.reserve("root", key);
      const strip = yield* call("ops-strip");
      const board = yield* Effect.promise(() => strip.json()).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(FactoryOpsStrip)),
      );
      const item = board.needsYou[0]!;
      const action = {
        environmentId: board.environmentId,
        threadId: item.threadId,
        id: item.id,
        revision: item.revision,
        optionId: "finish",
      };
      expect((yield* call("ops-action", action)).status).toBe(403);
      expect(
        (yield* call("ops-action", { ...action, environmentId: "other" }, "operate")).status,
      ).toBe(409);
      expect((yield* call("ops-action", { ...action, revision: "old" }, "operate")).status).toBe(
        409,
      );
      expect((yield* call("ops-action", action, "operate")).status).toBe(200);
      expect((yield* call("ops-action", action, "operate")).status).toBe(409);
    }).pipe(Effect.provide(layer)),
);
