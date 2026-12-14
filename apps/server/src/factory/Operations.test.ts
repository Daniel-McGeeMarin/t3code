import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  RunId,
  FactoryOpsStrip,
  ThreadId,
  type FocusItem,
  type WorkflowQuestion,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as Operations from "./Operations.ts";
import { generationOf } from "./PagerSource.ts";
import * as ThreadAlerts from "./ThreadAlerts.ts";
import { nowIso } from "./ThreadLedger.ts";
import {
  environmentId,
  successfulProcess,
  thread,
  threadLaunchLayer,
  time,
} from "./factory.testkit.ts";

const isBoard = Schema.is(FactoryOpsStrip);
const action = ({ threadId, id, revision }: FocusItem, optionId: string, reason?: string) => ({
  environmentId,
  threadId,
  id,
  revision,
  optionId,
  ...(reason === undefined ? {} : { reason }),
});

const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES('project','Project','/sample','[]',${time},${time})`;
  yield* thread("root");
  const launched: ThreadLaunchService.ThreadLaunchInput[] = [];
  const answers: unknown[] = [];
  const writes: string[] = [];
  const options = {
    revision: 7,
    sweep: undefined as string | undefined,
    detectorsOk: true,
    checkinExit: 0,
    undoExit: 0,
    pagerExit: 0,
    questions: [] as WorkflowQuestion[],
    token: "owner",
    generation: undefined as number | undefined,
    diagnosisThreads: [] as string[],
    state: "FIX_VERIFIED",
    link: "root" as string | null,
    owner: String(environmentId),
    status: "applied",
  };
  const ops = yield* Operations.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(environmentId),
        }),
        Layer.succeed(Workflows.Workflows, {
          ...Workflows.disabled,
          questions: Effect.sync(() => options.questions),
          answer: (run, name, value) => {
            answers.push({ run, name, value });
            return Effect.void;
          },
        }),
        threadLaunchLayer((input) =>
          Effect.gen(function* () {
            launched.push(input);
            const { threadId } = yield* thread("new" + launched.length).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
              Effect.orDie,
            );
            return {
              threadId,
              resumed: false,
              projection: idleThreadProjection(liveThreadShell(threadId)),
            };
          }),
        ),
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: ({ command, args, env }) =>
            Effect.gen(function* () {
              const now = yield* nowIso;
              const respond = (data: object, code = 0) => ({
                ...successfulProcess,
                stdout: JSON.stringify({ ok: true, ...data }),
                code: ChildProcessSpawner.ExitCode(code),
              });
              if (command === "hub") {
                if (args[0] === "todos")
                  return respond(
                    {
                      generated_at: now,
                      slot_cap: { main_used: 5, main_cap: 4 },
                      now_slots: [
                        {
                          id: "task",
                          title: "Investigate",
                          kind: "incident",
                          status: "active",
                          source_key: "pager:" + generationOf("one", options.token),
                          t3_thread_id: options.link,
                          t3_threads: options.diagnosisThreads.map((thread_id) => ({
                            thread_id,
                            environment_id: options.owner,
                          })),
                          t3_environment_id: options.owner,
                        },
                      ],
                      blocked_countdowns: [],
                      needs_you: [],
                    },
                    options.checkinExit,
                  );
                return respond({ todos: [], handoffs: [] });
              }
              if (command === "gcb-ops") {
                expect(env).toMatchObject({
                  GCB_INCIDENT_KEY: "one",
                  GCB_FENCING_TOKEN: "owner",
                  GCB_REVIEWED_REV: "7",
                });
                writes.push(args.join(" "));
                return respond({}, options.undoExit);
              }
              if (args.at(-1) === "health/freshness")
                return respond({
                  last_completed_sweep: options.sweep ?? now,
                  db_at: now,
                  detectors_ok: options.detectorsOk,
                });
              if (args.at(-1) === "incidents")
                return respond(
                  {
                    alarms: [{ incident_id: "a", who: "Test", line: "Late jobs" }],
                    incidents: [
                      {
                        id: 1,
                        state: options.state,
                        incident_key: "one",
                        fault_class: "Queue",
                        opened_at: 0,
                        closed_at: options.state === "CLOSED" ? 5 : null,
                        alarms: [{ alarm_id: "a" }],
                        fencing_token: options.token,
                        generation: options.generation,
                        evidence_rev: options.revision,
                        ledger: [
                          {
                            id: 4,
                            action_kind: "host_drain",
                            target: "hst_test",
                            status: options.status,
                            fencing_token: "owner",
                            inverse_cmd: "ignored",
                          },
                          {
                            id: 5,
                            action_kind: "host_drain",
                            target: "hst_new",
                            status: "intent",
                            fencing_token: "owner",
                          },
                        ],
                      },
                    ],
                  },
                  options.pagerExit,
                );
              writes.push(args.at(-1)!);
              return respond({});
            }),
        }),
      ),
    ),
  );
  return { ops, options, launched, answers, writes, sql };
});

it.effect(
  "joins pager and Check-In by generation, keeps proof distinct from closure and never exposes ownership tokens",
  () =>
    Effect.gen(function* () {
      const { ops, options, launched } = yield* setup;
      expect(generationOf("one", "owner")).toBe(
        "5bbf9e3ee802d5db2808b90340d90e41c59bd054e9c16e3b3cfeee11049ccd0a",
      );
      const board = yield* ops.sync();
      expect(isBoard(board)).toBe(true);
      expect(JSON.stringify(board)).not.toContain("owner");
      expect(board.activeSlots).toMatchObject({ used: 5, cap: 4, items: [{ threadId: "root" }] });
      expect(board.incidents).toMatchObject([
        {
          state: "FIX_VERIFIED",
          evidenceRev: 7,
          title: "Test · Queue",
          whatBroke: "Late jobs",
          mitigations: [
            { status: "applied", revertible: true },
            { status: "intent", revertible: false },
          ],
        },
      ]);
      expect(board.needsYou.map((i) => i.threadId)).toEqual(["root", "root"]);
      options.state = "CLOSED";
      yield* TestClock.adjust("31 seconds");
      expect((yield* ops.strip()).needsYou).toEqual([]);
      expect(launched).toEqual([]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("leaves a shared incident with its linked server when a local thread id collides", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.owner = "other";
    const board = yield* ops.sync();
    expect(board.needsYou).toEqual([]);
    expect(board.activeSlots.items).toEqual([]);
    expect(launched).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "binds a mitigation question on the linked diagnosis thread to the current pager evidence",
  () =>
    Effect.gen(function* () {
      const { ops, options, answers } = yield* setup;
      options.questions = [
        {
          runId: "ask",
          name: "public question",
          kind: "mitigation",
          askedAt: time,
          thread: { threadId: "root", environmentId },
          request: {
            title: "Continue?",
            choices: ["yes", "defer"],
            data: { diagnosis: "Recovery pending" },
          },
        },
      ];
      const q = (yield* ops.strip()).needsYou.find((i) => i.source === "workflows")!;
      expect(q.incidentId).toBe("one");
      expect(q.recommendation).toBe("Recovery pending");
      options.revision++;
      expect(yield* Effect.flip(ops.action(action(q, "yes")))).toMatchObject({ status: 409 });
      options.state = "CLOSED";
      yield* TestClock.adjust("31 seconds");
      options.questions.push({
        runId: "independent",
        name: "schedule",
        askedAt: time,
        thread: { threadId: "root", environmentId },
        request: { title: "Schedule?", choices: ["later"] },
      });
      const board = yield* ops.strip();
      const expired = board.needsYou.find((i) => i.id === q.id)!;
      expect(expired).toMatchObject({ staleEvidence: true, options: [] });
      expect(board.sources.workflows.status).toBe("fresh");
      expect(yield* Effect.flip(ops.action(action(q, "yes")))).toMatchObject({ status: 409 });
      const unaffected = board.needsYou.find((i) => i.title === "Schedule?")!;
      yield* ops.action(action(unaffected, "later"));
      expect(answers).toEqual([
        { run: "independent", name: "schedule", value: { choice: "later" } },
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "uses the current discussion when Check-In retains older diagnoses of the same incident",
  () =>
    Effect.gen(function* () {
      const { ops, options, launched, answers } = yield* setup;
      yield* thread("current");
      options.diagnosisThreads = ["root", "current"];
      options.generation = 3;
      const ask = (generation: number, revision: number | string): WorkflowQuestion => ({
        runId: "mitigate",
        name: "confirm",
        kind: "mitigation",
        askedAt: time,
        thread: { threadId: "current", environmentId },
        request: {
          title: "Continue?",
          choices: ["yes"],
          data: { incident_key: "one", incident_generation: generation, reviewed_rev: revision },
        },
      });
      options.questions = [ask(3, 7)];
      const board = yield* ops.sync();
      expect(board.activeSlots.items[0]?.threadId).toBe("current");
      expect(board.needsYou.map((i) => i.threadId)).toEqual(["current", "current", "current"]);
      const decision = board.needsYou.find((i) => i.source === "workflows")!;
      expect(decision.options[0]?.id).toBe("yes");
      expect(launched).toEqual([]);
      for (const invalid of [ask(2, 7), ask(3, "unknown")]) {
        options.questions = [invalid];
        const changed = (yield* ops.strip()).needsYou.find((i) => i.source === "workflows")!;
        expect(changed).toMatchObject({ staleEvidence: true, options: [] });
        expect(yield* Effect.flip(ops.action(action(decision, "yes")))).toMatchObject({
          status: 409,
        });
      }
      expect(answers).toEqual([]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("links a real local thread once, without a provider turn or a side effect on GET", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.link = null;
    const first = yield* ops.strip();
    expect(first.needsYou).toEqual([]);
    expect(first.sources.pager.status).toBe("stale");
    expect(launched).toEqual([]);
    for (const board of yield* Effect.all([ops.sync(), ops.sync()], { concurrency: 2 })) {
      expect(
        board.needsYou.every((i) => i.threadId === "new1" && i.environmentId === environmentId),
      ).toBe(true);
      expect(board.activeSlots.items[0]?.threadId).toBe("new1");
    }
    expect(launched).toHaveLength(1);
    expect(launched[0]?.initialMessage).toBeUndefined();
    expect(launched[0]?.title).toBe("Test · Queue");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "expires command revisions, refuses foreign servers and retains failed feeds as partial",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes } = yield* setup;
      const undo = action(
        (yield* ops.strip()).needsYou.find((i) => i.id === "mitigation:4")!,
        "undo",
        "Recovered",
      );
      expect(
        yield* Effect.flip(ops.action({ ...undo, environmentId: EnvironmentId.make("another") })),
      ).toMatchObject({ status: 409 });
      options.revision++;
      expect(yield* Effect.flip(ops.action(undo))).toMatchObject({ status: 409 });
      options.pagerExit = 1;
      options.checkinExit = 77;
      expect(yield* Effect.flip(ops.action(undo))).toMatchObject({ status: 409 });
      const last = yield* ops.strip();
      expect(last.needsYou).toHaveLength(2);
      expect(last.sources.pager.status).toBe("stale");
      expect(last.sources.checkin.status).toBe("unauthorized");
      expect(last.sources.threads.status).toBe("fresh");
      expect(writes).toEqual([]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "retains an incident but disallows a response when a healthy-looking sweep is old or incomplete",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes } = yield* setup;
      options.sweep = yield* nowIso;
      const undo = action(
        (yield* ops.strip()).needsYou.find((i) => i.id === "mitigation:4")!,
        "undo",
        "Recovered",
      );
      yield* TestClock.adjust("181 seconds");
      const old = yield* ops.strip();
      expect(old.sources.pager.status).toBe("stale");
      expect(old.needsYou).toHaveLength(2);
      expect(yield* Effect.flip(ops.action(undo))).toMatchObject({ status: 409 });
      options.sweep = undefined;
      options.detectorsOk = false;
      expect(yield* Effect.flip(ops.action(undo))).toMatchObject({ status: 409 });
      expect(writes).toEqual([]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("scopes uncertainty to its live run independently of a human request", () =>
  Effect.gen(function* () {
    const { ops, sql } = yield* setup;
    const threadId = ThreadId.make("root");
    const runId = RunId.make("active");
    const report = yield* ThreadAlerts.makeLivenessReporter;
    const kinds = () =>
      ops.strip().pipe(
        Effect.map((board) =>
          board.needsYou
            .filter((i) => i.source === "threads")
            .map((i) => i.kind)
            .sort(),
        ),
      );
    yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
      VALUES (${runId},${threadId},1,'codex','running',${time},'{}')`;
    yield* report(threadId, runId, "Unclear");
    yield* ThreadAlerts.update(threadId, "needs_human", "Check");
    yield* report(threadId, RunId.make("other"), null);
    expect(yield* kinds()).toEqual(["indeterminate", "needs_human"]);
    yield* ThreadAlerts.update(threadId, "clear");
    expect(yield* kinds()).toEqual(["indeterminate"]);
    yield* sql`UPDATE orchestration_v2_projection_runs SET status='completed' WHERE run_id=${runId}`;
    yield* report(threadId, runId, "Late probe");
    expect(yield* kinds()).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("authorizes the typed undo once and records success only after execution", () =>
  Effect.gen(function* () {
    const { ops, options, writes, sql } = yield* setup;
    const undo = action(
      (yield* ops.strip()).needsYou.find((i) => i.id === "mitigation:4")!,
      "undo",
      "Recovered",
    );
    yield* ops.action(undo);
    options.status = "reverted";
    yield* Effect.flip(ops.action(undo));
    expect(writes).toEqual(["revert 4", "ledger/4/revert"]);
    expect((yield* sql`SELECT * FROM focus_undo_receipts`)[0]).toMatchObject({
      reason: "Recovered",
      confirmed_at: expect.any(String),
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps an uncertain undo visible and refuses a second execution", () =>
  Effect.gen(function* () {
    const { ops, options, writes } = yield* setup;
    const undo = action(
      (yield* ops.strip()).needsYou.find((i) => i.id === "mitigation:4")!,
      "undo",
      "Recovered",
    );
    options.undoExit = 1;
    yield* Effect.flip(ops.action(undo));
    yield* Effect.flip(ops.action(undo));
    expect((yield* ops.strip()).incidents[0]?.mitigations[0]).toMatchObject({
      status: "unknown",
      revertible: false,
    });
    expect(writes).toEqual(["revert 4"]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "uses typed workflow questions without step names, validates reasons and clears only the matching ask",
  () =>
    Effect.gen(function* () {
      const { ops, options, answers } = yield* setup;
      options.questions = [
        {
          runId: "run",
          name: "any step",
          askedAt: time,
          thread: { threadId: "root", environmentId },
          request: {
            title: "Triage",
            choices: ["hold", "ship"],
            choiceDetails: [{ value: "hold", requireReason: true }],
            recommendedChoice: "hold",
          },
        },
      ];
      yield* ThreadAlerts.update(ThreadId.make("root"), "needs_human", "Review");
      const { needsYou } = yield* ops.strip();
      const q = needsYou.find((i) => i.source === "workflows")!;
      expect(q.options.map((o) => o.requireReason)).toEqual([true, false]);
      expect(q.options[0]?.recommended).toBe(true);
      expect(yield* Effect.flip(ops.action(action(q, "hold", "  ")))).toMatchObject({
        status: 400,
      });
      yield* ops.action(action(q, "hold", "  Waiting for recovery  "));
      expect(answers).toEqual([
        { run: "run", name: "any step", value: { choice: "hold", reason: "Waiting for recovery" } },
      ]);
      const ask = needsYou.find((i) => i.kind === "needs_human")!;
      yield* ops.action(action(ask, "clear"));
      yield* TestClock.adjust("1 second");
      yield* ThreadAlerts.update(ThreadId.make("root"), "needs_human", "Again");
      expect(yield* Effect.flip(ops.action(action(ask, "clear")))).toMatchObject({ status: 409 });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
