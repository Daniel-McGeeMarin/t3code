import { it, expect } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  FactoryLineage,
  FactoryOpsStrip,
  FactoryRecall,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import { layerEnvironmentAuth } from "../peer/PeerLinks.testkit.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerHttp from "../http.ts";
import * as ThreadLedger from "./ThreadLedger.ts";
import * as FactoryWorker from "./FactoryWorker.ts";
import * as ReviewBudgetService from "./ReviewBudgetService.ts";
import * as SplitTools from "./SplitTools.ts";
import * as Operations from "./Operations.ts";
import * as Queries from "./FactoryQueries.ts";

const isLineage = Schema.is(FactoryLineage);
const isRecall = Schema.is(FactoryRecall);
const time = "2026-01-01T00:00:00.000Z";
const deadline = "2099-01-01T00:00:00.000Z";
const thread = (id: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,created_at,updated_at,payload_json)
    VALUES(${id},'project',${id},'codex','default','default',${time},${time},'{"worktreePath":"/sample"}')`;
    return { threadId: ThreadId.make(id) };
  });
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

const successfulProcess = {
  code: ChildProcessSpawner.ExitCode(0),
  stdout: "{}",
  stderr: "",
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
};
const layer = Layer.mergeAll(
  Sqlite.layerMemory,
  Layer.succeed(Workflows.Workflows, Workflows.disabled),
  Layer.succeed(ThreadLaunchService.ThreadLaunchService, {
    launch: () => Effect.die("No launch expected"),
    checkWorktreeBase: () => Effect.void,
    isNonGitProject: () => Effect.succeed(false),
    childWorktreeRepositories: () => Effect.undefined,
    resolveClientWorkspaceStrategy: (input) => Effect.succeed(input.workspaceStrategy),
    retryPreparation: () => Effect.die("No preparation expected"),
    prepareRun: () => Effect.void,
  }),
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
      const call = (path: string, body?: unknown, auth = "read") =>
        route.pipe(
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("https://test.example/api/factory/" + path, {
                headers: {
                  authorization: "Bearer " + (auth === "operate" ? operate.token : read.token),
                  "content-type": "application/json",
                },
                ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
              }),
            ),
          ),
          Effect.map((r) => HttpServerResponse.toWeb(r)),
        );
      for (const [path, schema] of [
        ["ops-strip", FactoryOpsStrip],
        ["lineage", FactoryLineage],
        ["recall?q=search", FactoryRecall],
      ] as const) {
        const response = yield* call(path);
        expect(response.status).toBe(200);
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
      expect(
        (yield* call(
          "ops-action",
          { action: "review_budget_decide", payload: { id: "root", optionId: "finish" } },
          "operate",
        )).status,
      ).toBe(200);
    }).pipe(Effect.provide(layer)),
);

it.effect("settle receipts include dirty state and export open loops just once", () =>
  Effect.gen(function* () {
    yield* thread("root");
    const sql = yield* SqlClient.SqlClient;
    const ledger = yield* ThreadLedger.make;
    yield* ledger.note("root", { kind: "open", text: "Follow up" });
    yield* ledger.note("root", { kind: "decision", text: "Ship" });
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"settledOverride":"settled","settledAt":"2099-01-01","worktreePath":"/repo"}'`;
    const exports: string[] = [];
    const worker = yield* FactoryWorker.makeWithDispatch(() =>
      Effect.die("No commands expected"),
    ).pipe(
      Effect.provide([
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: ({ command, args }) => {
            if (command === "hub") exports.push(args.join(" "));
            return Effect.succeed({
              ...successfulProcess,
              stdout: command === "git" ? " M file" : '{"todo":{"id":"td"}}',
            });
          },
        }),
      ]),
    );
    yield* worker.drain();
    yield* worker.drain();
    const [row] = yield* sql<{
      receipt_json: string;
    }>`SELECT receipt_json FROM factory_settlements`;
    expect(JSON.parse(row!.receipt_json)).toMatchObject({
      decisions: 1,
      warning: "Uncommitted workspace changes",
    });
    expect(exports).toHaveLength(1);
    expect(exports[0]).toContain("thread:root#L1");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("parks once, registers a blocking contract and wakes once on delivery", () =>
  Effect.gen(function* () {
    yield* thread("consumer");
    yield* thread("producer");
    const ledger = yield* ThreadLedger.make;
    const commands: string[] = [];
    const requests: string[] = [];
    const worker = yield* FactoryWorker.makeWithDispatch((cmd) => {
      commands.push(cmd.type);
      return Effect.succeed({ sequence: commands.length, storedEvents: [] });
    }).pipe(
      Effect.provide([
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: ({ args, stdin }) => {
            requests.push(typeof stdin === "string" ? stdin : args.join(" "));
            return Effect.succeed({ ...successfulProcess, stdout: '{"todo":{"id":"td"}}' });
          },
        }),
      ]),
    );
    const wait = {
      producerThreadId: "producer",
      name: "report",
      deadline,
      pinWant: true,
      predicate: { tests: true },
    };
    yield* ledger.register("consumer", wait);
    yield* worker.drain();
    yield* worker.drain();
    expect(commands).toEqual(["thread.snooze"]);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(requests[0]!)).toMatchObject({
      blocking_contract: {
        owner: "thread:producer",
        continuation_ref: { t3_thread_id: "consumer" },
        unblock_condition: { kind: "artifact_predicate", predicate: { tests: true } },
      },
    });
    yield* ledger.publish("producer", {
      name: "report",
      ref: "thread:producer#L3",
      fields: { tests: true },
    });
    yield* worker.drain();
    yield* worker.drain();
    expect(commands).toEqual(["thread.snooze", "message.dispatch"]);
    expect(requests[1]).toContain("todos done td");
    expect(yield* ledger.register("consumer", wait)).toMatchObject({ parked: false });
    expect(
      yield* Effect.flip(ledger.register("consumer", { ...wait, predicate: { tests: false } })),
    ).toBeInstanceOf(ThreadLedger.FactoryError);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("records a mitigation revert only after a supported, fenced undo succeeds", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    let undoFails = true;
    const handler = yield* Operations.make.pipe(
      Effect.provideService(ProcessRunner.ProcessRunner, {
        run: ({ command, args }) => {
          const path = args.at(-1);
          calls.push(command === "gcb-ops" ? args.join(" ") : String(path));
          const stdout =
            path === "ledger"
              ? JSON.stringify({
                  ledger: [
                    {
                      id: 4,
                      status: "applied",
                      action_kind: "host_drain",
                      target: "hst_test",
                      incident_id: 1,
                      fencing_token: "owner",
                      inverse_cmd: "ignored",
                    },
                  ],
                })
              : path === "incidents"
                ? JSON.stringify({ incidents: [{ id: 1, fencing_token: "owner" }] })
                : "{}";
          return Effect.succeed({
            ...successfulProcess,
            stdout,
            code: ChildProcessSpawner.ExitCode(command === "gcb-ops" && undoFails ? 1 : 0),
          });
        },
      }),
    );
    const action = { action: "ledger_revert", payload: { ledgerId: "4" } } as const;
    yield* handler.action(action).pipe(Effect.flip);
    expect(calls).toEqual(["ledger", "incidents", "host undrain hst_test"]);
    undoFails = false;
    yield* handler.action(action);
    expect(calls.slice(-2)).toEqual(["host undrain hst_test", "ledger/4/revert"]);
  }).pipe(Effect.provide(layer)),
);

it("shows every incident, overdue work and unlinked commitments using Check-In capacity", () => {
  const board = Operations.projectBoard(
    {
      slot_cap: {
        main_used: 4,
        main_cap: 4,
        incident_used: 4,
        incident_cap: 2,
        incident_borrowed: 1,
        incident_overflow: 1,
      },
      now_slots: ["a", "b", "c", "d"].map((id) => ({
        id,
        title: id,
        kind: "incident",
        t3_thread_id: id,
      })),
      next_ranked: [{ id: "task", title: "Unlinked" }],
      needs_you: [
        { id: "d", attention_reasons: ["incident_overflow"] },
        { id: "late", due_at: time, attention_reasons: ["deadline_breached"] },
      ],
    },
    new Set(["a"]),
  );
  expect(board.activeSlots).toMatchObject({
    used: 4,
    incidentUsed: 4,
    incidentBorrowed: 1,
    incidentOverflow: 1,
  });
  expect(board.activeSlots.items.map((i) => i.threadId)).toEqual(["a", null, null, null, null]);
  expect(board.needsYou.map((i) => i.id)).toEqual(["checkin:d", "checkin:late"]);
});

it.effect(
  "shows pager proof stages and carries required reasons through live workflow questions",
  () =>
    Effect.gen(function* () {
      const answers: unknown[] = [];
      const ops = yield* Operations.make.pipe(
        Effect.provideService(Workflows.Workflows, {
          ...Workflows.disabled,
          questions: Effect.succeed([
            {
              runId: "run",
              name: "triage",
              thread: null,
              askedAt: time,
              request: {
                title: "Triage",
                choices: ["hold", "ship"],
                choiceDetails: [{ value: "hold", requireReason: true }],
              },
            },
          ]),
          answer: (_, __, value) => {
            answers.push(value);
            return Effect.void;
          },
        }),
        Effect.provideService(ProcessRunner.ProcessRunner, {
          run: ({ command, args }) =>
            Effect.succeed({
              ...successfulProcess,
              stdout:
                command === "gcb-ops"
                  ? '{"incidents":[{"state":"PROVED"},{"state":"FIX_VERIFIED"},{"state":"OWNED","fault_class":"left","alarms":[{"alarm_id":"a"}]},{"state":"NOT_OURS"}],"alarms":[{"incident_id":"a","who":"Example","line":"Jobs moved"}]}'
                  : args.join(" ") === "handoffs list --from ben --status open --json"
                    ? '{"handoffs":[{"id":"received","unblocks_count":2}]}'
                    : args.join(" ") === "ben list --from dan --status open --json"
                      ? '{"todos":[{"id":"sent"}]}'
                      : args.join(" ") === "todos board --owner dan --json"
                        ? '{"ok":true,"slot_cap":{"main_used":2}}'
                        : "{}",
            }),
        }),
      );
      const view = yield* ops.strip();
      expect(view.incidents.map((i) => i.status)).toEqual([
        "contained",
        "resolved",
        "uncontained",
        "resolved",
      ]);
      expect(view.incidents[2]).toMatchObject({ title: "Example · left", whatBroke: "Jobs moved" });
      expect(view.handoffs).toMatchObject([
        { id: "received", direction: "from_ben", unblocks: 2 },
        { id: "sent", direction: "waiting_on_ben" },
      ]);
      expect(view.activeSlots.used).toBe(2);
      expect(view.degradedSources).not.toContain("checkin");
      const question = view.needsYou[0]!;
      expect(question.options.map((o) => o.requireReason)).toEqual([true, false]);
      const payload = { id: question.id, optionId: "hold" };
      yield* Effect.flip(
        ops.action({ action: "workflow_answer", payload: { ...payload, reason: "   " } }),
      );
      yield* ops.action({
        action: "workflow_answer",
        payload: { ...payload, reason: " Waiting for recovery " },
      });
      expect(answers).toEqual([{ choice: "hold", reason: "Waiting for recovery" }]);
    }).pipe(Effect.provide(layer)),
);
