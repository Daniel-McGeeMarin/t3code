import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as Context from "effect/Context";
import * as NetAddress from "effect/net/NetAddress";
import * as Authority from "./FactoryAuthority.ts";
import { FactoryClient } from "./FactoryClient.ts";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId, ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  FactoryOpsStrip,
  FactoryGraphResponse,
  FactorySearchTasksResult,
  FactoryGraphAction,
  UnifiedIncidentFeed,
  incidentPhase,
  type FocusItem,
} from "@t3tools/contracts/factory";
import { type WorkflowQuestion } from "@t3tools/contracts/workflow";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../orchestration-v2/ThreadSearch.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as WorkflowStore from "../workflows/WorkflowStore.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as AgentTools from "./AgentTools.ts";
import { digest } from "./BoardProjection.ts";
import * as Operations from "./Operations.ts";
import { generationOf } from "./PagerSource.ts";
import * as WorkflowSource from "./WorkflowSource.ts";
import * as ThreadStages from "./ThreadStages.ts";
import * as ThreadAlerts from "./ThreadAlerts.ts";
import { nowIso } from "./ThreadLedger.ts";
import {
  environmentId,
  successfulProcess,
  projectEvent,
  projectMessage,
  thread,
  serveFactory,
  threadLaunchLayer,
  threadManagementLayer,
  time,
} from "./factory.testkit.ts";

const isGraph = Schema.is(FactoryGraphResponse);
const isSearchResult = Schema.is(FactorySearchTasksResult);
const isBoard = Schema.is(FactoryOpsStrip);
const action = ({ threadId, id, revision }: FocusItem, optionId: string, reason?: string) => ({
  environmentId,
  threadId,
  id,
  revision,
  optionId,
  ...(reason === undefined ? {} : { reason }),
});

const globalModel = { instanceId: ProviderInstanceId.make("codex"), model: "global-model" };
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem.pipe(Effect.provide(NodeFileSystem.layer));
  const root = yield* fs.makeTempDirectoryScoped();
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES('project','Project',${root},'[]',${time},${time})`;
  yield* thread("root");
  const launched: ThreadLaunchService.ThreadLaunchInput[] = [];
  const answers: unknown[] = [];
  const writes: string[] = [];
  const external: string[] = [];
  const options = {
    teammate: false,
    taskOverride: {} as object,
    project: null as string | null,
    taskPriority: "p3",
    notes: "Retain prior context.",
    patches: [] as object[],
    threadLinks: [] as object[],
    revision: 7,
    sweep: undefined as string | undefined,
    detectorsOk: true,
    detectors: undefined as Record<string, unknown> | undefined,
    checkinExit: 0,
    undoExit: 0,
    pagerExit: 0,
    beforePager: Effect.void,
    questions: [] as WorkflowQuestion[],
    active: [] as object[],
    needs: [] as object[],
    token: "owner",
    generation: undefined as number | undefined,
    diagnosisThreads: [] as string[],
    state: "OPEN",
    priority: "p0",
    incidentStatus: "active",
    graphParent: null as string | null,
    searchPage: null as object | null,
    peers: [] as object[],
    rich: false,
    legacyTodos: undefined as object[] | undefined,
    capacity: { main_used: 5, main_cap: 4 } as {
      main_used: number;
      main_cap: number;
      incident_borrowed?: number;
    },
    activationError: "",
    activations: [] as object[],
    startExit: 0,
    patchExit: 0,
    execution: null as Record<string, unknown> | null,
    report: null as Record<string, unknown> | null,
    starter: "Check the budget" as string | null,
    incidents: [] as object[],
    blocks: ["b"],
    dependsOn: [] as string[],
    supportDetach: true,
    overflow: false,
    link: "root" as string | null,
    owner: String(environmentId),
    status: "applied",
    mitigation: { action_kind: "host_drain", target: "hst_test" },
    pipelineHealth: null as object | null,
  };
  const management = yield* Layer.build(threadManagementLayer);
  const settings = yield* Layer.build(
    ServerSettingsService.layerTest({ defaultModelSelection: globalModel }),
  );
  const [ops, tools] = yield* Effect.all([Operations.make, AgentTools.make]).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeedContext(management),
        Layer.succeedContext(settings),
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(environmentId),
        }),
        Layer.succeed(Workflows.Workflows, {
          ...Workflows.disabled,
          questions: Effect.sync(() => options.questions),
          start: (name, _input, config) => {
            writes.push(name + " " + config.idempotencyKey);
            return Effect.succeed({ runId: "triage-run" });
          },
          answer: (run, name, value) => {
            answers.push({ run, name, value });
            return Effect.void;
          },
        }),
        threadLaunchLayer((input) =>
          Effect.gen(function* () {
            launched.push(input);
            const { threadId } = yield* thread(input.threadId ?? "new" + launched.length).pipe(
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
        Path.layer,
        FileSystem.layerNoop({
          stat: fs.stat,
          readFileString: (path) =>
            options.pipelineHealth
              ? Effect.succeed(JSON.stringify(options.pipelineHealth))
              : FileSystem.makeNoop({}).readFileString(path),
        }),
        Layer.succeed(ProcessRunner.ProcessRunner, {
          run: ({ command, args, env, stdin }) =>
            Effect.gen(function* () {
              external.push(args.at(-1) ?? command);
              const now = yield* nowIso;
              const respond = (data: object, code = 0) => ({
                ...successfulProcess,
                stdout: JSON.stringify({ ok: true, ...data }),
                code: ChildProcessSpawner.ExitCode(code),
              });
              if (args[5] === "/api/dag/board?summary=1")
                return respond(
                  {
                    owner: "alice",
                    generated_at: now,
                    slot_cap: options.capacity,
                    now_slots: [
                      ...options.active,
                      {
                        id: "task",
                        title: "Investigate",
                        kind: "incident",
                        active_slot: "incident",
                        incident_capacity: options.overflow ? "overflow" : "reserved",
                        priority: options.priority,
                        status: options.incidentStatus,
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
                    needs_you: options.needs,
                  },
                  options.checkinExit,
                );
              if (command === "hub") {
                if (args[0] === "todos" && args[1] === "list")
                  return respond({ todos: options.legacyTodos ?? [] });
                return respond({
                  todos: [],
                  handoffs: Array.from({ length: 22 }, (_, i) => ({
                    id: "hand" + i,
                    title: "Handoff",
                    status: "queued",
                  })),
                });
              }
              if (args[3] === "hub") {
                const [method, path] = args.slice(4);
                const a = {
                  id: "a",
                  title: "First",
                  landmark: "Build cache",
                  domain: "factory",
                  ...(options.teammate ? { owner: "teammate" } : {}),
                  notes: options.notes,
                  priority: options.taskPriority,
                  kind: "lever",
                  status: "ready",
                  blocks: options.blocks,
                  parent_todo_id: options.graphParent,
                  t3_thread_id: "root",
                  t3_environment_id: environmentId,
                  ...options.taskOverride,
                  ...(options.rich
                    ? {
                        mode: "probe",
                        revision: 3,
                        icon: "cache",
                        description: "Keep build artifacts",
                        acceptance: "Check cache hit",
                        report_ref: options.report ? "ref" : null,
                        proposed_prereqs: [
                          { id: "p", title: "Measure", starter_prompt: "Compute size" },
                        ],
                      }
                    : {}),
                };
                const b = {
                  id: "b",
                  title: "Second",
                  landmark: "  Test plan  ",
                  domain: "factory",
                  project: options.project,
                  parent_todo_id: options.peers.length ? "parent" : null,
                  kind: "goal",
                  status: "ready",
                  priority: "p0",
                  triage_state: "intake",
                  depends_on: options.dependsOn,
                  ...(options.rich
                    ? {
                        revision: options.execution ? 4 : 3,
                        mode: "ship",
                        execution: options.execution,
                        starter_prompt: options.starter,
                        context_packet: "Queued work",
                      }
                    : {}),
                };
                if (path?.startsWith("/search?"))
                  return options.searchPage ? respond(options.searchPage) : respond({}, 66);
                if (path?.endsWith("&completed_cursor=older%2Fpage")) {
                  return respond({
                    nodes: [],
                    edges: [],
                    completed: [{ id: "task-1", title: "Old task", status: "done" }],
                    completed_cursor: "older/next",
                  });
                }
                if (path?.startsWith("/graph")) {
                  expect(path).toContain(
                    "/graph?include_parked=1&include_trashed=1&summary=1&open_limit=500&completed_limit=50",
                  );
                  if (options.legacyTodos) return respond({}, 66);
                  return respond({
                    generated_at: now,
                    nodes: [a, b, ...options.peers, { ...b, id: "c", triage_state: "parked" }],
                    edges: [{ from: "a", to: "b", kind: "blocks" }],
                    ...(options.rich
                      ? {
                          completed: [
                            {
                              ...a,
                              id: "past",
                              status: "done",
                              done_at: time,
                              blocks: [],
                              t3_thread_id: null,
                            },
                          ],
                          completed_edges: [{ from: "past", to: "a", kind: "blocks" }],
                        }
                      : {}),
                    intake_count: 1,
                    leverage_ranking: [{ id: "a" }],
                    active_slots: { used: 2, cap: 4 },
                  });
                }
                if (method === "GET" && path === "/a/report")
                  return options.report
                    ? respond({ report: options.report, report_ref: "ref" })
                    : respond({}, 66);
                const findPeer = (peerId: string | undefined) =>
                  options.peers.find(
                    (p) => "id" in p && typeof p.id === "string" && p.id === peerId,
                  );
                if (method === "GET") {
                  const id = path?.slice(1);
                  const peer = findPeer(id);
                  return respond({ todo: path === "/b" ? b : (peer ?? a) });
                }
                writes.push(method + " " + path);
                const payload = JSON.parse(stdin ?? "{}") as object;
                if (path === "/b/start" || path?.endsWith("/start")) {
                  const id = path.slice(1, -"/start".length);
                  const target = id === "b" ? b : (findPeer(id) ?? b);
                  expect(payload).toMatchObject({
                    expected_revision: 3,
                    environment_id: environmentId,
                    idempotency_key: expect.any(String),
                  });
                  if (options.startExit) return respond({}, options.startExit);
                  options.execution = {
                    attempt_id: "attempt",
                    environment_id: environmentId,
                    phase: "starting",
                  };
                  return respond({
                    attempt_id: "attempt",
                    todo: {
                      ...target,
                      status: "active",
                      revision: 4,
                      execution: options.execution,
                    },
                  });
                }
                if (path === "/a/threads" || path === "/b/threads") {
                  options.threadLinks.push(payload);
                  return respond({
                    todo: {
                      ...(path === "/a/threads" ? a : b),
                      t3_threads: [payload],
                      revision: 8,
                    },
                  });
                }
                if (path === "/a/report") {
                  options.report = { ...payload };
                  return respond({ todo: { ...a, report_ref: "ref" } });
                }
                if (path === "" || path === "/a/add-followup")
                  return respond({ todo: { ...payload, id: "created", status: "ready" } });
                if (path === "/a/accept-prereqs")
                  return respond({ todo: { ...a, proposed_prereqs: [] } });
                if (path === "/a/activate") {
                  options.activations.push(payload);
                  if (options.activationError)
                    return { ...respond({}, 75), stdout: options.activationError + "\n" };
                  return respond({ todo: { ...a, status: "active", ...payload } });
                }
                if (path === "/a/done") return respond({ todo: { ...a, status: "done" } });
                if (path === "/a/trash") return respond({ todo: { ...a, status: "trashed" } });
                if (path === "/a/restore") return respond({ todo: { ...a, status: "open" } });
                if (method === "PATCH") {
                  options.patches.push(payload);
                  if ("priority" in payload && typeof payload.priority === "string")
                    options.taskPriority = payload.priority;
                  if ("notes" in payload && typeof payload.notes === "string")
                    options.notes = payload.notes;
                  if ("queue_top_at" in payload)
                    options.taskOverride = {
                      ...options.taskOverride,
                      queue_top_at: payload.queue_top_at,
                    };
                  if ("crammed_at" in payload)
                    options.taskOverride = {
                      ...options.taskOverride,
                      crammed_at: payload.crammed_at,
                    };
                  if ("triage_state" in payload)
                    options.taskOverride = {
                      ...options.taskOverride,
                      triage_state: payload.triage_state,
                    };
                  if (path === "/b") {
                    if (options.patchExit) return respond({}, options.patchExit);
                    if ("execution" in payload && payload.execution)
                      options.execution = { ...payload.execution };
                    return respond({ todo: { ...b, ...payload } });
                  }
                  const peerTarget = findPeer(path?.slice(1));
                  if (peerTarget) {
                    if (options.patchExit) return respond({}, options.patchExit);
                    return respond({ todo: { ...peerTarget, ...payload } });
                  }
                  if ("parent_todo_id" in payload) {
                    if (payload.parent_todo_id === null && !options.supportDetach)
                      return respond({ todo: a });
                    if (options.rich) expect(payload).toHaveProperty("expected_revision", 3);
                    if (payload.parent_todo_id === null)
                      expect(payload).toHaveProperty("blocks", options.blocks);
                    options.graphParent =
                      typeof payload.parent_todo_id === "string" ? payload.parent_todo_id : null;
                  }
                  if ("blocks" in payload && Array.isArray(payload.blocks))
                    options.blocks = payload.blocks;
                  return respond({ todo: { ...a, ...payload } });
                }
                return respond({}, 66);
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
                  detectors: options.detectors,
                });
              if (args.at(-1)?.endsWith("/silence")) {
                writes.push(args.at(-1)!);
                options.patches.push(JSON.parse(String(stdin)));
                return respond({ silenced: true });
              }
              if (args.at(-1)?.endsWith("/close")) {
                const body = JSON.parse(String(stdin));
                writes.push(args.at(-1)!);
                options.patches.push(body);
                return respond({
                  phase: "closed",
                  close_outcome: body.outcome,
                  closed_at: 0,
                  evidence_rev: body.reviewed_rev + 1,
                });
              }
              if (args.at(-1) === "incidents") {
                yield* options.beforePager;
                return respond(
                  {
                    alarms: [{ incident_id: "a", who: "Test", line: "Late jobs" }],
                    incidents: [
                      ...options.incidents,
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
                            ...options.mitigation,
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
              }
              writes.push(args.at(-1)!);
              return respond({});
            }),
        }),
      ),
    ),
  );
  const manager = yield* ThreadManagementService.pipe(Effect.provide(management));
  const config = yield* ServerSettingsService.pipe(Effect.provide(settings));
  return {
    ops,
    tools,
    options,
    launched,
    answers,
    writes,
    external,
    sql,
    manager,
    config,
    fs,
    root,
  };
});

it.effect(
  "joins pager and Check-In by generation, keeps proof distinct from closure and never exposes ownership tokens",
  () =>
    Effect.gen(function* () {
      const { ops, options, launched } = yield* setup;
      expect(generationOf("one", "owner")).toBe(
        "5bbf9e3ee802d5db2808b90340d90e41c59bd054e9c16e3b3cfeee11049ccd0a",
      );
      options.state = "FIX_VERIFIED";
      const board = yield* ops.sync();
      expect(isBoard(board)).toBe(true);
      expect(JSON.stringify(board)).not.toContain("owner");
      expect(board.activeSlots).toMatchObject({ used: 5, cap: 4, items: [] });
      expect(board.incidents).toMatchObject([
        {
          state: "FIX_VERIFIED",
          evidenceRev: 7,
          title: "Test · Queue",
          whatBroke: "Late jobs",
          mitigations: [
            { status: "applied", revertible: false },
            { status: "intent", revertible: false },
          ],
        },
      ]);
      expect(board.needsYou).toEqual([]);
      options.state = "CLOSED";
      yield* TestClock.adjust("31 seconds");
      expect((yield* ops.strip()).needsYou).toEqual([]);
      expect(launched).toEqual([]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("carries pipeline health on the board only while it is degraded or stale", () =>
  Effect.gen(function* () {
    const { ops, options } = yield* setup;
    const report = (items: readonly object[]) => ({
      updated_at: "1970-01-01T00:00:00Z",
      ok: items.length === 0,
      degraded_count: items.length,
      items,
    });
    expect(yield* ops.strip()).not.toHaveProperty("pipelineHealth");
    options.pipelineHealth = report([]);
    expect(yield* ops.strip()).not.toHaveProperty("pipelineHealth");
    options.pipelineHealth = report([
      { key: "dev_replay", title: "Dev replay failing", severity: "critical", summary: "8 runs" },
    ]);
    const degraded = yield* ops.strip();
    expect(isBoard(degraded)).toBe(true);
    expect(degraded.pipelineHealth).toMatchObject({
      ok: false,
      stale: false,
      degradedCount: 1,
      items: [{ key: "dev_replay", severity: "critical", actionUrl: null }],
    });
    options.pipelineHealth = report([]);
    yield* TestClock.adjust("31 minutes");
    expect((yield* ops.strip()).pipelineHealth).toMatchObject({ ok: true, stale: true, items: [] });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps passive notices, overflow and intake out of Focus without creating threads", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.link = null;
    options.questions = [
      {
        runId: "backlog",
        thread: null,
        name: "later",
        askedAt: time,
        request: { title: "Later?", choices: ["yes"] },
      },
    ];
    for (const [status, priority, overflow, incidentStatus] of [
      ["intent", "p0", false, "active"],
      ["applied", "p2", false, "active"],
      ["applied", "p0", true, "active"],
      ["applied", "p0", false, "ready"],
    ] as const) {
      Object.assign(options, { status, priority, overflow, incidentStatus });
      yield* TestClock.adjust("31 seconds");
      const board = yield* ops.sync();
      expect(board.needsYou).toEqual([]);
      expect(board.incidents).toHaveLength(1);
      expect(board.intakeCount).toBe(22);
      expect(board.sources.checkin.status).toBe("fresh");
    }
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
      expect(board.activeSlots.items).toEqual([]);
      expect(board.needsYou.map((i) => i.threadId)).toEqual(["current", "current"]);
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

it.effect("never launches ghost chats on concurrent sync, refresh or an unlinked escalation", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.link = null;
    options.state = "ESCALATED";
    for (const board of yield* Effect.all([ops.strip(), ops.sync(), ops.sync()], {
      concurrency: 3,
    })) {
      expect(board.needsYou).toEqual([]);
      expect(board.incidents[0]).toMatchObject({ state: "ESCALATED", nodeId: "task" });
      expect(board.sources.pager.status).toBe("fresh");
    }
    expect(launched).toEqual([]);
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
      expect(last.needsYou).toHaveLength(0);
      expect(last.sources.pager.status).toBe("stale");
      expect(last.sources.checkin.status).toBe("unauthorized");
      expect(last.sources.threads.status).toBe("fresh");
      expect(writes).toEqual([]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "disallows a response to an old sweep and keeps responding while one detector is blind",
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
      expect(old.needsYou).toHaveLength(0);
      expect(yield* Effect.flip(ops.action(undo))).toMatchObject({ status: 409 });
      expect(writes).toEqual([]);
      options.sweep = undefined;
      options.detectorsOk = false;
      options.detectors = { ours: { ok: false }, pickup: { ok: true }, mq: "degraded" };
      const partial = yield* ops.strip();
      expect(partial.sources.pager).toMatchObject({
        status: "fresh",
        detectors: { total: 3, degraded: ["ours", "mq"] },
      });
      expect(partial.needsYou.map((i) => i.id)).toContain("mitigation:4");
      options.detectors = { ours: "degraded", pickup: "degraded", mq: "degraded" };
      yield* TestClock.adjust("31 seconds");
      const blind = yield* ops.strip();
      expect(blind.sources.pager).toMatchObject({
        status: "fresh",
        detectors: { total: 3, degraded: ["ours", "pickup", "mq"] },
      });
      expect(blind.incidents).toMatchObject([{ state: "OPEN", title: "Test · Queue" }]);
      expect(blind.needsYou.map((i) => i.id)).toContain("mitigation:4");
      options.detectors = undefined;
      yield* TestClock.adjust("31 seconds");
      expect((yield* ops.strip()).sources.pager.detectors).toEqual({
        total: 1,
        degraded: ["unreported"],
      });
      options.detectorsOk = true;
      options.detectors = { ours: "ok", pickup: "ok", mq: "ok" };
      yield* TestClock.adjust("31 seconds");
      expect((yield* ops.strip()).sources.pager).toMatchObject({
        status: "fresh",
        detectors: { total: 3, degraded: [] },
      });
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
    const now = DateTime.makeUnsafe(time);
    yield* projectEvent({
      id: EventId.make("complete"),
      threadId,
      runId,
      occurredAt: now,
      type: "run.updated",
      payload: {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId: globalModel.instanceId,
        modelSelection: globalModel,
        providerThreadId: null,
        userMessageId: MessageId.make("input"),
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId: null,
        contextHandoffId: null,
      },
    });
    yield* report(threadId, runId, "Late probe");
    expect(yield* kinds()).toEqual([]);
    expect(yield* sql`SELECT source FROM thread_alerts WHERE thread_id=${threadId}`).toEqual([]);

    for (const type of ["thread.archived", "thread.deleted"] as const) {
      const { threadId: id } = yield* thread(type);
      yield* ThreadAlerts.update(id, "needs_human", "Check");
      yield* projectEvent({
        type,
        id: EventId.make(type),
        threadId: id,
        occurredAt: now,
        payload: {
          ...idleThreadProjection(liveThreadShell(id)).thread,
          ...(type === "thread.archived" ? { archivedAt: now } : { deletedAt: now }),
        },
      });
      expect(yield* sql`SELECT source FROM thread_alerts WHERE thread_id=${id}`).toEqual([]);
    }
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("answers local questions and alerts without refetching external feeds", () =>
  Effect.gen(function* () {
    const { ops, options, external, answers } = yield* setup;
    options.questions = [
      {
        runId: "local",
        name: "plan",
        askedAt: time,
        thread: { threadId: "root", environmentId },
        request: { title: "Choose a plan", choices: ["undo"] },
      },
    ];
    yield* ThreadAlerts.update(ThreadId.make("root"), "needs_human", "Check plan");
    const { needsYou } = yield* ops.strip();
    const clear = action(
      needsYou.find((i) => i.kind === "needs_human")!,
      "clear",
    );
    const answer = action(
      needsYou.find((i) => i.source === "workflows")!,
      "undo",
    );
    external.length = 0;
    yield* ops.action(clear);
    expect(yield* Effect.flip(ops.action(clear))).toMatchObject({ status: 409 });
    expect((yield* ops.strip()).needsYou.some((i) => i.id === clear.id)).toBe(false);
    expect(external).toEqual([]);
    // Even after both HTTP caches expire, submission only needs the current question.
    yield* TestClock.adjust("31 seconds");
    yield* ops.action(answer);
    expect(answers).toHaveLength(1);
    options.questions = [];
    expect(yield* Effect.flip(ops.action(answer))).toMatchObject({ status: 409 });
    expect(external).toEqual([]);
    yield* ops.strip();
    expect(external).toContain("incidents");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("clears a local alert while the background Pager read is still pending", () =>
  Effect.gen(function* () {
    const { ops, options } = yield* setup;
    yield* ThreadAlerts.update(ThreadId.make("root"), "needs_human", "A local question");
    const request = (yield* ops.strip()).needsYou.find((i) => i.kind === "needs_human")!;
    const started = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    options.beforePager = Deferred.succeed(started, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
    );
    yield* TestClock.adjust("31 seconds");
    const reading = yield* Effect.forkChild(ops.strip());
    yield* Deferred.await(started);
    yield* ops.action(action(request, "clear"));
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(reading);
    expect((yield* ops.strip()).needsYou.some((i) => i.id === request.id)).toBe(false);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps plans, reviews and waits visible without synthesizing composer actions", () =>
  Effect.gen(function* () {
    const { ops, manager, options, sql } = yield* setup;
    const threadId = ThreadId.make("gate");
    yield* manager.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create:gate"),
      threadId,
      projectId: ProjectId.make("project"),
      title: "Report",
      modelSelection: globalModel,
      runtimeMode: "full-access",
      interactionMode: "default",
      isFactory: true,
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    options.taskOverride = { t3_thread_id: threadId, revision: 3, owner: "alice" };
    options.active = [
      {
        id: "a",
        title: "Report",
        domain: "factory",
        kind: "task",
        active_slot: 1,
        status: "active",
        t3_thread_id: threadId,
      },
    ];
    const stages = yield* ThreadStages.make;
    yield* stages.initialize(threadId, "working");
    expect((yield* ops.strip()).planning).toEqual([]);
    expect(yield* stages.instructions(threadId)).toContain('stage="working"');
    yield* stages.set(threadId, { stage: "plan" });
    const before = yield* ops.strip();
    expect(before.planning).toEqual([threadId]);
    expect(before).not.toHaveProperty("planActions");
    expect(yield* stages.instructions(threadId)).toContain('stage="plan"');
    const packet = {
      stage: "review",
      verdict: "Ready for release",
      whatChanged: "Rebuilt the cache",
      verified: "Unit tests passed",
      risk: "Cold starts",
      decisionNeeded: "Release today?",
    } as const;
    yield* stages.set(threadId, packet);
    const board = yield* ops.strip();
    expect(board.stages).toMatchObject([{ ...packet, threadId }]);
    expect(board.reviews).toMatchObject([
      {
        threadId,
        verdict: packet.verdict,
        whatChanged: packet.whatChanged,
        verifiedStatus: packet.verified,
        sharpestRisk: packet.risk,
        decisionNeeded: packet.decisionNeeded,
      },
    ]);
    expect(board).not.toHaveProperty("reviewActions");
    expect(board.needsYou.filter((r) => r.threadId === threadId)).toEqual([]);
    yield* stages.set(threadId, { stage: "working" });
    expect((yield* ops.strip()).reviews).toEqual([]);
    const checkAfter = "2028-02-29T11:30:00.000Z";
    yield* stages.set(threadId, { stage: "waiting", waitingOn: " CI ", checkAfter });
    expect(yield* (yield* ThreadStages.make).current(threadId)).toMatchObject({
      stage: "waiting",
      waitingOn: "CI",
      checkAfter,
    });
    const waiting = yield* ops.strip();
    expect(waiting.stages).toMatchObject([{ checkAfter }]);
    expect(waiting.needsYou.filter((r) => r.threadId === threadId)).toEqual([]);
    yield* stages.set(threadId, packet);
    yield* stages.set(threadId, { stage: "shipping" });
    expect((yield* stages.current(threadId))?.stage).toBe("shipping");
    expect((yield* ops.strip()).shipping).toEqual([threadId]);
    expect(yield* stages.instructions(threadId)).toContain("NEVER manage rollout");
    expect(
      yield* sql`SELECT verdict,waiting_on,check_after FROM thread_stages WHERE thread_id=${threadId}`,
    ).toEqual([{ verdict: null, waiting_on: null, check_after: null }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const reviewPacket = {
  stage: "review",
  verdict: "Ready for release",
  whatChanged: "Rebuilt the cache",
  verified: "Unit tests passed",
  risk: "Cold starts",
  decisionNeeded: "Release today?",
} as const;

const decisionThread = Effect.gen(function* () {
  const services = yield* setup;
  const threadId = ThreadId.make("decision");
  yield* services.manager.dispatch({
    type: "thread.create",
    commandId: CommandId.make("create:decision"),
    threadId,
    projectId: ProjectId.make("project"),
    title: "Report",
    modelSelection: globalModel,
    runtimeMode: "full-access",
    interactionMode: "default",
    isFactory: true,
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  const stages = yield* ThreadStages.make;
  return { ...services, stages, threadId };
});

it.effect("keeps explicit plans and errands out of reviews", () =>
  Effect.gen(function* () {
    const { ops, sql, options } = yield* setup;
    options.peers = [
      { id: "e", kind: "errand", title: "Quick task", status: "active", t3_thread_id: "quick" },
    ];
    yield* thread("quick");
    yield* sql`UPDATE orchestration_v2_projection_threads SET interaction_mode='plan' WHERE thread_id='root'`;
    yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"tags":["errand"]}' WHERE thread_id='quick'`;
    const stages = yield* ThreadStages.make;
    yield* stages.initialize(ThreadId.make("root"), "plan");
    for (const id of ["root", "quick"]) {
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
        VALUES(${id},${id},1,'test','completed',${time},'2026-01-01T00:03:00.000Z','{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json)
        VALUES(${id},${id},${id},'assistant',0,${time},${time},'{"text":"What changed: Checked the release settings."}')`;
    }
    const board = yield* ops.strip();
    expect(board).toMatchObject({
      stages: [{ threadId: "root", stage: "plan" }],
      planning: ["root"],
      reviews: [],
    });
    expect(board).not.toHaveProperty("planActions");
    expect(yield* stages.instructions("root")).toContain('stage="plan"');
    expect(yield* stages.instructions("quick")).toContain('stage="working"');
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "writes queue_top_at and crammed_at directly to Check-In, drops focus_overrides, and surfaces threadless readyTasks",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes, sql } = yield* setup;
      expect(
        yield* sql`SELECT name FROM sqlite_master WHERE type='table' AND name IN ('focus_overrides','thread_checkin_links')`,
      ).toEqual([]);
      options.taskOverride = {
        revision: 9,
        owner: "alice",
        priority: "p1",
        effective_priority: "p0",
        unlocks_count: 8,
      };
      options.peers = [
        {
          id: "threadless-ready",
          title: "Unstarted high-leverage task",
          landmark: "Ready task",
          owner: "alice",
          domain: "factory",
          kind: "task",
          priority: "p1",
          effective_priority: "p0",
          status: "ready",
          triage_state: "placed",
          mode: "ship",
          starter_prompt: "Run end-to-end",
          unlocks_count: 4,
          revision: 2,
          crammed_at: "2026-12-14T10:05:00.000Z",
        },
        {
          id: "threadless-blocked",
          title: "Blocked threadless task",
          owner: "alice",
          kind: "task",
          priority: "p0",
          status: "ready",
          triage_state: "placed",
          depends_on: ["a"],
        },
      ];
      const input = { action: "promote", nodeId: "a", environmentId, expectedRevision: 9 } as const;
      const cram = { ...input, action: "cram" } as const;
      const uncram = { ...input, action: "uncram" } as const;
      const clearQueue = { ...input, action: "clear_queue" } as const;
      yield* ops.graphAction(input);
      const queuedAt = yield* nowIso;
      expect(options.patches.at(-1)).toEqual({ expected_revision: 9, queue_top_at: queuedAt });
      const stripAfterQueue = yield* ops.strip();
      expect(stripAfterQueue.taskLinks).toContainEqual(
        expect.objectContaining({
          nodeId: "a",
          priority: "p0",
          unlocksCount: 8,
          coreLever: true,
          queueTopAt: queuedAt,
        }),
      );
      expect(stripAfterQueue.readyTasks).toEqual([
        expect.objectContaining({
          nodeId: "threadless-ready",
          landmark: "Ready task",
          priority: "p0",
          unlocksCount: 4,
          mode: "ship",
          starterReady: true,
          crammedAt: "2026-12-14T10:05:00.000Z",
        }),
      ]);
      expect((yield* ops.graph(false)).nodes[0]).toMatchObject({ queueTopAt: queuedAt });
      yield* ops.graphAction(cram);
      const crammedAt = yield* nowIso;
      expect(options.patches.at(-1)).toEqual({ expected_revision: 9, crammed_at: crammedAt });
      expect((yield* ops.strip()).taskLinks?.find((t) => t.nodeId === "a")).toMatchObject({
        crammedAt,
        queueTopAt: queuedAt,
      });
      expect((yield* ops.graph(false)).nodes[0]).toMatchObject({ crammedAt, queueTopAt: queuedAt });
      expect(options.activations).toEqual([]);
      expect(writes).toEqual(["PATCH /a", "PATCH /a"]);
      yield* ops.graphAction(uncram);
      expect(options.patches.at(-1)).toEqual({ expected_revision: 9, crammed_at: null });
      yield* ops.graphAction(clearQueue);
      expect(options.patches.at(-1)).toEqual({ expected_revision: 9, queue_top_at: null });
      yield* ops.graphAction({ ...input, action: "park" });
      expect(options.patches.at(-1)).toEqual({
        expected_revision: 9,
        triage_state: "parked",
        crammed_at: null,
        queue_top_at: null,
      });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("persists externally linked Factory primaries when the worker syncs", () =>
  Effect.gen(function* () {
    const { ops, options, manager, sql } = yield* setup;
    const threadId = ThreadId.make("adopted");
    for (const id of [threadId, "related", "personal", "remote"]) {
      yield* manager.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:" + id),
        threadId: ThreadId.make(id),
        projectId: ProjectId.make("project"),
        title: "Build",
        modelSelection: globalModel,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "server",
      });
    }
    options.taskOverride = {
      t3_thread_id: threadId,
      t3_threads: [
        { thread_id: threadId, role: "primary", environment_id: environmentId },
        { thread_id: "related", role: "related", environment_id: environmentId },
      ],
    };
    options.peers = [
      {
        id: "personal",
        domain: "personal",
        title: "Notes",
        status: "ready",
        t3_thread_id: "personal",
      },
      {
        id: "remote",
        domain: "factory",
        title: "Elsewhere",
        status: "ready",
        t3_thread_id: "remote",
        t3_environment_id: "other",
      },
    ];
    yield* ops.strip();
    expect((yield* manager.getThreadProjection(threadId)).thread.isFactory).not.toBe(true);
    yield* ops.sync();
    yield* ops.sync();
    expect((yield* manager.getThreadProjection(threadId)).thread.isFactory).toBe(true);
    expect(
      yield* sql`SELECT stream_id FROM orchestration_events
      WHERE event_type='thread.metadata-updated' AND json_extract(payload_json,'$.isFactory')=1`,
    ).toEqual([{ stream_id: threadId }]);
    options.taskOverride = { t3_thread_id: null };
    yield* TestClock.adjust("31 seconds");
    const board = yield* ops.strip();
    expect(board.taskLinks?.some((link) => link.threadId === threadId)).toBe(false);
    expect(board.factoryThreadIds).toContain(threadId);
    options.taskOverride = { domain: "personal", t3_thread_id: "personal", revision: 3 };
    yield* ops.graphAction({
      action: "set_domain",
      environmentId,
      nodeId: "a",
      domain: "factory",
      expectedRevision: 3,
    });
    expect((yield* manager.getThreadProjection(ThreadId.make("personal"))).thread.isFactory).toBe(
      true,
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("renames only the linked primary chat on Graph edits", () =>
  Effect.gen(function* () {
    const { ops, options, manager } = yield* setup;
    const threadId = ThreadId.make("primary");
    yield* manager.dispatch({
      type: "thread.create",
      commandId: CommandId.make("create:primary"),
      threadId,
      projectId: ProjectId.make("project"),
      title: "Original",
      modelSelection: globalModel,
      runtimeMode: "full-access",
      interactionMode: "default",
      isFactory: true,
      branch: null,
      worktreePath: null,
      createdBy: "user",
      creationSource: "web",
    });
    options.taskOverride = { t3_thread_id: threadId, revision: 3, owner: "alice" };
    const input = {
      environmentId,
      nodeId: "a",
      action: "rename",
      landmark: "Cache builds",
      expectedRevision: 3,
    } as const;
    yield* ops.graphAction(input);
    expect((yield* manager.getThreadProjection(threadId)).thread.title).toBe("Cache builds");
    expect(options.patches).toEqual([{ landmark: "Cache builds", expected_revision: 3 }]);
    options.taskOverride = { ...options.taskOverride, t3_environment_id: "remote" };
    yield* ops.graphAction({ ...input, landmark: "Remote name" });
    expect((yield* manager.getThreadProjection(threadId)).thread.title).toBe("Cache builds");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("rejects stale composer actions after retirement of review decisions", () =>
  Effect.gen(function* () {
    const { ops, threadId } = yield* decisionThread;
    const board = yield* ops.strip();
    expect(board.needsYou.filter((item) => item.threadId === threadId)).toEqual([]);
    expect(
      yield* Effect.flip(
        ops.action({
          environmentId,
          threadId,
          id: "review:" + threadId,
          revision: "pending",
          optionId: "finish",
        }),
      ),
    ).toMatchObject({ status: 409 });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("authorizes the typed undo once and records success only after execution", () =>
  Effect.gen(function* () {
    const { ops, options, writes, sql, external } = yield* setup;
    const undo = action(
      (yield* ops.strip()).needsYou.find((i) => i.id === "mitigation:4")!,
      "undo",
      "Recovered",
    );
    external.length = 0;
    yield* ops.action(undo);
    expect(external).toEqual(expect.arrayContaining(["incidents", "health/freshness"]));
    options.status = "reverted";
    yield* Effect.flip(ops.action(undo));
    expect(writes).toEqual(["revert 4", "ledger/4/revert"]);
    expect((yield* sql`SELECT * FROM focus_undo_receipts`)[0]).toMatchObject({
      reason: "Recovered",
      confirmed_at: expect.any(String),
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "restores a confirmed kill-feature override through the same fenced undo as a drain",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes } = yield* setup;
      options.mitigation = { action_kind: "flag_revert", target: "kill:global:global:cache" };
      options.status = "verified";
      const board = yield* ops.strip();
      expect(board.incidents[0]?.mitigations[0]).toMatchObject({ revertible: true });
      const undo = board.needsYou.find((item) => item.id === "mitigation:4")!;
      expect(undo.options).toMatchObject([{ label: "Restore feature", requireReason: true }]);
      yield* ops.action(action(undo, "undo", "Recovered"));
      expect(writes).toEqual(["revert 4", "ledger/4/revert"]);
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

it.effect("keeps main slots separate from waiting, overdue backlog and a fresh unblock", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.status = "intent";
    const task = {
      id: "placed",
      status: "active",
      domain: "factory",
      title: "Placed",
      active_slot: 1,
      t3_thread_id: "root",
    };
    options.active = [
      task,
      { ...task, id: "unlinked", active_slot: 2, t3_thread_id: null },
      { ...task, id: "obsolete", active_slot: 3, t3_thread_id: "deleted" },
    ];
    options.needs = [
      { ...task, attention_reasons: ["newly_unblocked"] },
      { ...task, id: "late", active_slot: null, attention_reasons: ["deadline_breached"] },
    ];
    const board = yield* ops.sync();
    expect(board.needsYou).toEqual([]);
    expect(board.activeSlots.items).toMatchObject([{ threadId: "root", activeSlot: 1 }]);
    expect(board.sources.checkin.status).toBe("fresh");
    expect(launched).toEqual([]);
    options.needs = [{ ...task, attention_reasons: ["deadline_breached"] }];
    yield* TestClock.adjust("31 seconds");
    expect((yield* ops.sync()).needsYou).toMatchObject([{ kind: "deadline", threadId: "root" }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "projects canonical tasks only, filters parked nodes and confirms Check-In mutations",
  () =>
    Effect.gen(function* () {
      const { ops, sql, writes } = yield* setup;
      yield* thread("child");
      yield* thread("/root/worker");
      yield* thread("scratch");
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"worktreePath":"/home/dev/.t3/scratch/job"}' WHERE thread_id='scratch'`;
      yield* sql`UPDATE orchestration_v2_projection_threads SET title='Live title' WHERE thread_id='root'`;
      yield* (yield* ThreadStages.make).set(ThreadId.make("root"), {
        stage: "waiting",
        waitingOn: "Build",
      });
      const graph = yield* ops.graph(false);
      expect(isGraph(graph)).toBe(true);
      expect(graph.intakeCount).toBe(23);
      expect(graph.nodes.map((n) => n.id)).toEqual(["a", "b"]);
      expect(graph.nodes[0]).toMatchObject({
        threadId: "root",
        threadStatus: "idle",
        threadStage: "waiting",
        title: "First",
        revision: null,
        mode: "probe",
        proposedPrereqs: [],
      });
      expect(graph.completedNodes).toEqual([]);
      expect(graph.edges).toEqual([{ from: "a", to: "b", kind: "blocks" }]);
      const all = yield* ops.graph(true);
      expect(all.nodes.map((n) => n.id)).toEqual(["a", "b", "c"]);
      expect(all.nodes.find((n) => n.triageState === "parked")?.id).toBe("c");
      const target = { nodeId: "a", environmentId };
      expect(
        yield* Effect.flip(
          ops.graphAction({ ...target, action: "unlink", edgeKind: "blocks", targetNodeId: "a" }),
        ),
      ).toMatchObject({ status: 400 });
      expect(
        yield* Effect.flip(ops.graphAction({ ...target, action: "done", nodeId: "thread:root" })),
      ).toMatchObject({ status: 400 });
      for (const cmd of [
        { action: "promote", slot: 1 },
        { action: "park" },
        { action: "unpark" },
        { action: "link", targetNodeId: "b", edgeKind: "parent" },
        { action: "unlink", targetNodeId: "b", edgeKind: "parent" },
        { action: "unlink", targetNodeId: "b", edgeKind: "blocks" },
        { action: "link", targetNodeId: "b", edgeKind: "blocks" },
        { action: "done" },
      ] as const)
        expect(yield* ops.graphAction({ ...target, ...cmd })).toEqual(target);
      expect(writes).toEqual([
        "PATCH /a",
        "PATCH /a",
        "PATCH /a",
        "PATCH /a",
        "PATCH /a",
        "PATCH /a",
        "PATCH /a",
        "POST /a/done",
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("never uses local seats when Factory is unavailable", () =>
  Effect.gen(function* () {
    const { ops, tools, config } = yield* setup;
    const caller = ThreadId.make("root");
    yield* config.updateSettings({
      factoryRoster: { size: 3, locked: ["node:a"], benched: [], emptySlots: 0 },
    });
    yield* Effect.flip(tools.lineup(caller, { action: "read" }));
    yield* Effect.flip(tools.lineup(caller, { action: "add", taskId: "b" }));
    yield* Effect.flip(
      ops.graphAction({ action: "set_lineup", environmentId, before: [], after: ["b"] }),
    );
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "enriches search summaries and hydrates an off-page neighborhood without promoting on read",
  () =>
    Effect.gen(function* () {
      const { ops, options } = yield* setup;
      const sql = yield* SqlClient.SqlClient;
      yield* thread("chat", false);
      const task = {
        id: "task-older",
        title: "Older task",
        status: "done",
        t3_thread_id: "chat",
        thread_title: "Previous name",
        has_starter_prompt: true,
        detail_loaded: false,
        blocks: ["task-next"],
        parent_todo_id: "task-parent",
      };
      options.peers = [{ ...task, description: "Detail" }];
      options.searchPage = { items: [task], total: 10000, query: "chat", next_cursor: "next" };
      expect(yield* ops.searchTasks({ environmentId, status: "done", q: "chat" })).toMatchObject({
        items: [{ id: task.id, threadTitle: "chat", detailLoaded: false, hasStarterPrompt: true }],
        nextCursor: "next",
        total: 10000,
      });
      expect(yield* ops.getTask({ environmentId, nodeId: task.id })).toMatchObject({
        node: { id: task.id, threadTitle: "chat", description: "Detail", detailLoaded: true },
        edges: [
          { kind: "blocks", from: task.id, to: "task-next" },
          { kind: "parent", from: task.id, to: "task-parent" },
        ],
      });
      options.searchPage = null;
      expect(
        yield* ops.searchTasks({ environmentId, status: "done", cursor: "older/page" }),
      ).toMatchObject({
        items: [{ id: "task-1" }],
        nextCursor: "older/next",
      });
      yield* ops.strip();
      expect(
        yield* sql`SELECT is_factory FROM orchestration_v2_projection_threads WHERE thread_id='chat'`,
      ).toEqual([{ is_factory: 0 }]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("rebuilds the DAG from legacy Check-In lists until the graph endpoint is available", () =>
  Effect.gen(function* () {
    const { ops, options, launched, writes } = yield* setup;
    options.capacity = { main_used: 4, main_cap: 4, incident_borrowed: 2 };
    options.legacyTodos = [
      { id: "proved", title: "Proof", status: "done", updated_at: time, blocks: ["lever"] },
      {
        id: "lever",
        title: "Cache",
        status: "active",
        kind: "lever",
        active_slot: "2",
        t3_threads: null,
        proposed_prereqs: null,
        attention_reasons: null,
        depends_on: null,
      },
      {
        id: "goal",
        title: "Ship",
        status: "ready",
        kind: "goal",
        priority: "p0",
        blocked_by: [{ id: "lever" }],
        triage_state: "intake",
      },
      { id: "alone", title: "Alone", status: "ready", kind: "errand", active_slot: 2 },
    ];
    const graph = yield* ops.graph(false);
    expect(isGraph(graph)).toBe(true);
    expect(graph.completedNodes).toMatchObject([{ id: "proved", doneAt: time }]);
    expect(graph.nodes).toMatchObject([
      { id: "lever", activeSlot: 2, blockedBy: [], unlocksIds: ["goal"], proposedPrereqs: [] },
      { id: "goal", blockedBy: ["lever"] },
      {
        id: "alone",
        kind: "errand",
        activeSlot: null,
        mode: "probe",
        threadId: null,
        blockedBy: [],
        unlocksCount: 0,
      },
    ]);
    expect(graph.leverageRanking).toEqual(["lever"]);
    expect(graph.activeSlots).toEqual({ used: 4, cap: 4, incidentBorrowed: 2 });
    expect(graph.intakeCount).toBe(23);
    expect(graph.edges).toEqual([
      { from: "lever", to: "goal", kind: "blocks" },
      { from: "proved", to: "lever", kind: "blocks" },
    ]);
    expect(launched).toEqual([]);
    expect(writes).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "changes the structural parent with the child's revision, preserving independent blocks",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes } = yield* setup;
      options.rich = true;
      options.execution = {
        attempt_id: "a",
        phase: "working",
        thread_id: "other",
        environment_id: environmentId,
      };
      const target = {
        environmentId,
        nodeId: "a",
        targetNodeId: "b",
        edgeKind: "parent",
        expectedRevision: 3,
      } as const;
      expect(
        yield* Effect.flip(ops.graphAction({ ...target, action: "link", expectedRevision: 2 })),
      ).toMatchObject({ status: 409 });
      yield* ops.graphAction({ ...target, action: "link" });
      expect(options.graphParent).toBe("b");
      yield* ops.graphAction({ ...target, action: "unlink" });
      expect(options.graphParent).toBeNull();
      expect(options.blocks).toEqual(["b"]);
      expect(writes).toEqual(["PATCH /a", "PATCH /a"]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "unlinks inverse dependencies and rejects a parent detach ignored by legacy Check-In",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes } = yield* setup;
      options.blocks = [];
      options.dependsOn = ["a", "other"];
      options.graphParent = "b";
      options.supportDetach = false;
      const input = { environmentId, nodeId: "a", action: "unlink", targetNodeId: "b" } as const;
      expect(yield* ops.graphAction({ ...input, edgeKind: "blocks" })).toEqual({
        environmentId,
        nodeId: "a",
      });
      expect(yield* Effect.flip(ops.graphAction({ ...input, edgeKind: "parent" }))).toMatchObject({
        status: 409,
      });
      expect(writes).toEqual(["PATCH /b", "PATCH /a"]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("offers Check-In completion only for an open owned primary link on this server", () =>
  Effect.gen(function* () {
    const { ops, options } = yield* setup;
    const task = { title: "Example", status: "ready", kind: "task", owner: "alice", revision: 4 };
    options.peers = [
      { ...task, id: "old", t3_threads: [{ thread_id: "current", role: "related" }] },
      {
        ...task,
        id: "owned",
        landmark: "Launch",
        t3_threads: [
          { thread_id: "related", role: "related" },
          { thread_id: "current", role: "primary", environment_id: environmentId },
        ],
      },
      { ...task, id: "related", t3_threads: [{ thread_id: "related", role: "related" }] },
      { ...task, id: "unowned", owner: null, t3_thread_id: "unowned" },
      { ...task, id: "theirs", owner: "other", t3_thread_id: "theirs" },
      { ...task, id: "closed", status: "done", t3_thread_id: "closed" },
      {
        ...task,
        id: "moved",
        t3_thread_id: "previous",
        execution: { thread_id: "remote", environment_id: "other", phase: "working" },
      },
      {
        ...task,
        id: "remote",
        t3_thread_id: "remote",
        t3_threads: [{ thread_id: "remote", role: "primary", environment_id: "other" }],
      },
      { ...task, id: "incident", kind: "incident", t3_thread_id: "incident" },
      { ...task, id: "errand", kind: "errand", t3_thread_id: "quick" },
    ];
    const stages = yield* ThreadStages.make;
    yield* stages.set((yield* thread("related")).threadId, reviewPacket);
    yield* stages.set((yield* thread("current")).threadId, { stage: "working" });
    const { nodes } = yield* ops.graph(false);
    expect(nodes.find((n) => n.id === "owned")).toMatchObject({
      threadId: "current",
      threadStage: "working",
    });
    expect(nodes.find((n) => n.id === "related")).not.toHaveProperty("threadStage");
    const board = yield* ops.strip();
    expect(isBoard(board)).toBe(true);
    expect(board.taskLinks?.find((link) => link.threadId === "related")?.primary).toBe(false);
    expect(board.taskLinks?.filter((t) => t.settlement)).toMatchObject([
      { threadId: "current", nodeId: "owned", settlement: { landmark: "Launch", revision: 4 } },
      {
        threadId: "quick",
        nodeId: "errand",
        errand: true,
        settlement: { landmark: "Example", revision: 4 },
      },
    ]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "treats lead, prep, agent, and legacy-owned thread links as primary while excluding related links",
  () =>
    Effect.gen(function* () {
      const { ops, options } = yield* setup;
      const base = {
        title: "Example",
        status: "blocked",
        kind: "task",
        domain: "factory",
        owner: "alice",
        revision: 4,
      };
      options.peers = [
        {
          ...base,
          id: "lead-task",
          landmark: "Lead work",
          t3_thread_id: "lead-thread",
          t3_environment_id: environmentId,
          t3_threads: [
            {
              thread_id: "lead-thread",
              environment_id: environmentId,
              role: "lead",
              thread_title: "Lead Chat Title",
            },
          ],
        },
        {
          ...base,
          id: "prep-task",
          landmark: "Prep work",
          t3_thread_id: "prep-thread",
          t3_environment_id: environmentId,
          t3_threads: [{ thread_id: "prep-thread", environment_id: environmentId, role: "prep" }],
        },
        {
          ...base,
          id: "agent-task",
          landmark: "Agent work",
          t3_threads: [{ thread_id: "agent-thread", environment_id: environmentId, role: "agent" }],
        },
        {
          ...base,
          id: "source-task",
          landmark: "Source work",
          t3_thread_id: "source-thread",
          t3_environment_id: environmentId,
          t3_threads: [
            { thread_id: "source-thread", environment_id: environmentId, role: "source" },
          ],
        },
        {
          ...base,
          id: "source-and-lead-task",
          landmark: "Source and lead",
          t3_thread_id: "source-legacy-thread",
          t3_environment_id: environmentId,
          thread_title: "Source Chat",
          t3_threads: [
            {
              thread_id: "source-legacy-thread",
              environment_id: environmentId,
              role: "source",
              thread_title: "Source Chat",
            },
            {
              thread_id: "lead-beats-source-thread",
              environment_id: environmentId,
              role: "lead",
              thread_title: "Lead Chat Wins",
            },
          ],
        },
        {
          ...base,
          id: "cross-env-related-task",
          landmark: "Local owner",
          t3_thread_id: "shared-id",
          t3_environment_id: environmentId,
          thread_title: "Remote Related Title",
          t3_threads: [
            {
              thread_id: "shared-id",
              environment_id: "other-env",
              role: "related",
              thread_title: "Remote Related Title",
            },
          ],
        },
        {
          ...base,
          id: "related-only-task",
          landmark: "Related only",
          t3_thread_id: "related-only-thread",
          t3_environment_id: environmentId,
          t3_threads: [
            {
              thread_id: "related-only-thread",
              environment_id: environmentId,
              role: "related",
            },
          ],
        },
      ];
      const { nodes } = yield* ops.graph(false);
      expect(nodes.find((n) => n.id === "lead-task")?.threadTitle).toBe("Lead Chat Title");
      expect(nodes.find((n) => n.id === "source-and-lead-task")).toMatchObject({
        threadId: "lead-beats-source-thread",
        threadTitle: "Lead Chat Wins",
      });
      expect(nodes.find((n) => n.id === "cross-env-related-task")?.threadTitle).toBeNull();
      const board = yield* ops.strip();
      const linkFor = (threadId: string) =>
        board.taskLinks?.find((link) => link.threadId === threadId && !link.environmentId);
      expect(linkFor("lead-thread")).toBeDefined();
      expect(linkFor("lead-thread")?.primary).toBeUndefined();
      expect(linkFor("lead-thread")?.settlement).toMatchObject({ landmark: "Lead work" });
      expect(linkFor("prep-thread")).toBeDefined();
      expect(linkFor("prep-thread")?.primary).toBeUndefined();
      expect(linkFor("agent-thread")).toBeDefined();
      expect(linkFor("agent-thread")?.primary).toBeUndefined();
      expect(linkFor("source-thread")).toBeDefined();
      expect(linkFor("source-thread")?.primary).toBeUndefined();
      expect(linkFor("lead-beats-source-thread")).toBeDefined();
      expect(linkFor("lead-beats-source-thread")?.primary).toBeUndefined();
      expect(linkFor("source-legacy-thread")?.primary).toBe(false);
      expect(linkFor("shared-id")).toBeDefined();
      expect(linkFor("shared-id")?.primary).toBeUndefined();
      expect(linkFor("related-only-thread")).toBeDefined();
      expect(linkFor("related-only-thread")?.primary).toBe(false);
      expect(linkFor("related-only-thread")?.settlement).toBeUndefined();
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each(["errand", "lever", "task", "goal", "commitment"] as const)(
  "revalidates settlement, primary link, revision and kind before completing a linked %s",
  (kind) =>
    Effect.gen(function* () {
      const { ops, options, sql, writes } = yield* setup;
      options.rich = true;
      options.taskOverride = { owner: "alice", kind };
      const input = {
        action: "done",
        environmentId,
        nodeId: "a",
        expectedRevision: 3,
        settlement: { threadId: ThreadId.make("root"), errand: kind === "errand" },
      } as const;
      expect(yield* Effect.flip(ops.graphAction(input))).toMatchObject({ status: 409 });
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json='{"settledOverride":"settled","settledAt":"2099-01-01"}' WHERE thread_id='root'`;
      for (const change of [
        { expectedRevision: 2 },
        { settlement: { ...input.settlement, errand: !input.settlement.errand } },
      ]) {
        expect(yield* Effect.flip(ops.graphAction({ ...input, ...change }))).toMatchObject({
          status: 409,
        });
      }
      for (const change of [
        { owner: "other" },
        { status: "done" },
        { t3_thread_id: "new" },
        { t3_environment_id: "another" },
      ]) {
        options.taskOverride = { owner: "alice", kind, ...change };
        expect(yield* Effect.flip(ops.graphAction(input))).toBeDefined();
      }
      expect(writes).toEqual([]);
      options.taskOverride = { owner: "alice", kind };
      yield* ops.graphAction(input);
      expect(writes).toEqual(["POST /a/done"]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("moves a Personal task through the recycle bin endpoints", () =>
  Effect.gen(function* () {
    const { ops, options, writes } = yield* setup;
    options.taskOverride = { domain: "personal", kind: "task", revision: 3 };
    yield* ops.graphAction({ action: "trash", environmentId, nodeId: "a", expectedRevision: 3 });
    yield* ops.graphAction({ action: "restore", environmentId, nodeId: "a", expectedRevision: 3 });
    expect(writes).toEqual(["POST /a/trash", "POST /a/restore"]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([
  { workspace: "missing", override: undefined, expected: "scratch" },
  { workspace: "Release Ops", override: undefined, expected: "scratch" },
  { workspace: "removed", override: undefined, expected: "scratch" },
  { workspace: "file", override: undefined, expected: "scratch" },
  { workspace: "extra", override: undefined, expected: "second" },
  { workspace: "other", override: undefined, expected: "second" },
  { workspace: "other", override: "project", expected: "project" },
] as const)(
  "launches in $expected for $workspace with override $override using its defaults",
  ({ workspace, override, expected }) =>
    Effect.gen(function* () {
      const { ops, options, launched, sql, root, fs } = yield* setup;
      yield* fs.makeDirectory(root + "/extra");
      yield* fs.writeFileString(root + "/file", "");
      options.rich = true;
      options.project = workspace;
      const model = { instanceId: "codex", model: "project-model" };
      yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at,default_model_selection_json,archived_at)
        VALUES('removed','Removed',${root + "/removed"},'[]',${time},${time},NULL,NULL),
              ('file','File',${root + "/file"},'[]',${time},${time},NULL,NULL),
              ('second','Other',${root + "/extra"},'[]',${time},${time},${JSON.stringify(model)},NULL),
              ('archived','Missing','/old','[]',${time},${time},NULL,${time})`;
      yield* ops.graphAction({
        action: "start",
        environmentId,
        nodeId: "b",
        ...(override ? { projectId: ProjectId.make(override) } : {}),
      });
      expect(launched[0]).toMatchObject({
        projectId: expected,
        modelSelection: expected === "second" ? model : globalModel,
        runtimeMode: "full-access",
      });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("rejects a deleted explicit workspace before reserving or launching", () =>
  Effect.gen(function* () {
    const { ops, options, launched, writes, fs, root } = yield* setup;
    options.rich = true;
    yield* fs.remove(root, { recursive: true });
    const result = yield* Effect.flip(
      ops.graphAction({
        action: "start",
        environmentId,
        nodeId: "b",
        projectId: ProjectId.make("project"),
      }),
    );
    expect(result).toMatchObject({
      status: 400,
      message: expect.stringContaining("existing project directory"),
    });
    expect(launched).toEqual([]);
    expect(writes).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "reserves a start once, resumes a lost link write and never sends the starter twice",
  () =>
    Effect.gen(function* () {
      const { ops, options, launched, writes } = yield* setup;
      options.rich = true;
      const start = {
        action: "start",
        environmentId,
        nodeId: "b",
        expectedRevision: 3,
        starterPrompt: "Run the check",
      } as const;
      options.startExit = 75;
      expect(yield* Effect.flip(ops.graphAction(start))).toMatchObject({ status: 409 });
      expect(launched).toHaveLength(0);
      options.startExit = 0;
      options.patchExit = 1;
      expect(yield* Effect.flip(ops.graphAction(start))).toMatchObject({ status: 503 });
      options.patchExit = 0;
      const results = yield* Effect.all([ops.graphAction(start), ops.graphAction(start)], {
        concurrency: 2,
      });
      expect(results.map((r) => r.threadId)).toEqual([
        launched[0]!.threadId,
        launched[0]!.threadId,
      ]);
      expect((yield* (yield* ThreadStages.make).current(launched[0]!.threadId!))?.stage).toBe(
        "working",
      );
      expect(writes).toEqual(["POST /b/start", "POST /b/start", "PATCH /b", "PATCH /b"]);
      expect(launched).toHaveLength(1);
      expect(launched[0]).toMatchObject({
        title: "Test plan",
        projectId: "scratch",
        modelSelection: globalModel,
        runtimeMode: "full-access",
        initialMessage: { text: "Run the check\n\nQueued work" },
      });
      expect(options.execution).toMatchObject({
        phase: "working",
        thread_id: launched[0]!.threadId,
        environment_id: environmentId,
      });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([
  { enabled: true, domain: "factory", model: "gpt-6.3-astra" },
  { enabled: false, domain: "factory", model: globalModel.model },
  { enabled: true, domain: "personal", model: globalModel.model },
])(
  "starts $domain work with $model when the provider is enabled=$enabled",
  ({ enabled, domain, model }) =>
    Effect.gen(function* () {
      const { ops, options, launched, config } = yield* setup;
      yield* config.updateSettings({
        providerInstances: {
          [globalModel.instanceId]: {
            driver: ProviderDriverKind.make("codex"),
            config: {},
            enabled,
          },
        },
      });
      options.peers = [
        {
          id: "fresh",
          title: "Review",
          domain,
          mode: "ship",
          revision: 3,
          status: "ready",
          starter_prompt: "Check changes",
        },
      ];
      yield* ops.graphAction({ environmentId, nodeId: "fresh", action: "start" });
      expect(launched[0]?.modelSelection.model).toBe(model);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each(["ship", "probe"] as const)(
  "regenerates a %s task from live data and replaces its chat",
  (mode) =>
    Effect.gen(function* () {
      const { ops, options, launched, config, manager, threadId, stages } = yield* decisionThread;
      const ship = mode === "ship";
      const provider = ship ? "codex" : "antigravity";
      yield* config.updateSettings({
        providerInstances: {
          [ProviderInstanceId.make(provider)]: {
            driver: ProviderDriverKind.make(provider),
            config: {},
            enabled: true,
          },
        },
      });
      const execution = {
        attempt_id: "reserved",
        environment_id: environmentId,
        thread_id: threadId,
        phase: "working",
      };
      options.taskOverride = {
        mode,
        t3_thread_id: threadId,
        ...(ship ? { execution } : {}),
        revision: 7,
        context_packet: "Current context",
        starter_prompt: "Fresh instructions",
        acceptance: "Verify results",
        depends_on: ["prerequisite"],
        blocks: ["downstream"],
      };
      const input = { action: "regenerate", nodeId: "a", threadId, environmentId } as const;
      const result = yield* ops.graphAction(input);
      expect(result.threadId).not.toBe(threadId);
      expect(launched).toHaveLength(1);
      expect(launched[0]).toMatchObject({
        threadId: result.threadId,
        projectId: "project",
        title: "Build cache",
        isFactory: true,
        interactionMode: ship ? "default" : "plan",
        workspaceStrategy: ship
          ? { type: "worktree", baseRef: "origin/main", startFromOrigin: true }
          : { type: "root" },
        modelSelection: {
          instanceId: provider,
          model: ship ? "gpt-6.3-astra" : "gemini-4-neon",
          options: ship
            ? [
                { id: "reasoningEffort", value: "high" },
                { id: "serviceTier", value: "default" },
              ]
            : [{ id: "thought_level", value: "high" }],
        },
      });
      for (const text of [
        "Regenerated from latest task state",
        "Current context",
        "Fresh instructions",
        "Verify results",
        "prerequisite",
        "downstream",
      ])
        expect(launched[0]?.initialMessage?.text).toContain(text);
      expect((yield* stages.current(result.threadId!))?.stage).toBe(ship ? "working" : "plan");
      expect(options.threadLinks).toMatchObject([
        {
          thread_id: result.threadId,
          role: ship ? "primary" : "prep",
          status: ship ? "working" : "ready",
        },
      ]);
      expect(options.patches).toMatchObject([
        {
          expected_revision: 8,
          t3_thread_id: result.threadId,
          ...(ship ? { execution: { ...execution, thread_id: result.threadId } } : {}),
        },
      ]);
      if (!ship) expect(options.patches[0]).not.toHaveProperty("execution");
      expect((yield* manager.getThreadProjection(threadId)).thread.settledOverride).toBe("settled");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("rejects stale, inactive or mismatched regeneration requests before launch", () =>
  Effect.gen(function* () {
    const { ops, options, launched, writes } = yield* setup;
    for (const override of [
      { status: "done" },
      { triage_state: "parked" },
      { t3_thread_id: "changed" },
      { revision: 4 },
    ]) {
      options.taskOverride = { revision: 3, ...override };
      expect(
        yield* Effect.flip(
          ops.graphAction({
            action: "regenerate",
            nodeId: "a",
            environmentId,
            threadId: ThreadId.make("root"),
            expectedRevision: 3,
          }),
        ),
      ).toMatchObject({ status: 409 });
    }
    expect(launched).toEqual([]);
    expect(writes).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("adds only linked parents, siblings and direct children to the starter", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.rich = true;
    options.peers = [
      { id: "parent", title: "Plan", status: "active", t3_thread_id: "planning" },
      {
        id: "peer",
        title: "Layout",
        status: "ready",
        parent_todo_id: "parent",
        t3_thread_id: "layout",
        t3_environment_id: "remote",
      },
      {
        id: "child",
        title: "Test",
        status: "blocked",
        parent_todo_id: "b",
        t3_threads: [{ thread_id: "validation" }],
      },
      { id: "other", title: "Unlinked", status: "ready", parent_todo_id: "parent" },
    ];
    yield* ops.graphAction({ action: "start", environmentId, nodeId: "b" });
    const text = launched[0]?.initialMessage?.text;
    expect(text).toContain("Check the budget\n\nQueued work\n\nTask Graph Coordination");
    expect(text).toContain("t3_thread_read");
    expect(text).toContain("t3_thread_send");
    expect(
      text
        ?.split("\n")
        .slice(-3)
        .map((line) => JSON.parse(line)),
    ).toEqual([
      { relation: "parent", title: "Plan", status: "active", t3_thread_id: "planning" },
      {
        relation: "sibling",
        title: "Layout",
        status: "ready",
        t3_thread_id: "layout",
        environment_id: "remote",
      },
      { relation: "child", title: "Test", status: "blocked", t3_thread_id: "validation" },
    ]);
    expect(text).not.toContain("Unlinked");
    expect(text).not.toContain("First");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("starts a subtask already wired to the chat that owns its parent task", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.rich = true;
    options.peers = [
      {
        id: "parent",
        title: "Plan",
        status: "active",
        t3_thread_id: "planning",
        t3_environment_id: "remote",
      },
    ];
    yield* ops.graphAction({ action: "start", environmentId, nodeId: "b" });
    const [block, prompt] = launched[0]!.initialMessage!.text.split("\n\n");
    // The parent comes first, so the agent reads it before the task itself.
    expect(block).toBe(
      "Parent Task Coordination\nThis is a subtask of “Plan”. The parent task's agent works in T3 thread planning (environment remote). Read it with t3_thread_read before you start, and report results, questions and blockers back with t3_thread_send. Stay inside this subtask.",
    );
    expect(prompt).toBe("Check the budget");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("uses the parent chat the client names when the graph has not linked it yet", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.rich = true;
    options.peers = [{ id: "parent", title: "Plan", status: "active" }];
    yield* ops.graphAction({
      action: "start",
      environmentId,
      nodeId: "b",
      parentThreadId: ThreadId.make("planning"),
    });
    const text = launched[0]!.initialMessage!.text;
    expect(text.startsWith("Parent Task Coordination\nThis is a subtask of “Plan”.")).toBe(true);
    expect(text).toContain("T3 thread planning (environment " + environmentId + ")");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "sends an unstarted subtask into its parent's chat once, links that chat and launches nothing",
  () =>
    Effect.gen(function* () {
      const { ops, options, launched, writes, manager } = yield* setup;
      options.rich = true;
      const parentThread = ThreadId.make("planning");
      yield* manager.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create:planning"),
        threadId: parentThread,
        projectId: ProjectId.make("project"),
        title: "Plan",
        modelSelection: globalModel,
        runtimeMode: "full-access",
        interactionMode: "default",
        isFactory: true,
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const send = {
        action: "send_to_parent",
        environmentId,
        nodeId: "b",
        expectedRevision: 3,
      } as const;
      // No parent, an unstarted parent and a parent on another server all refuse without sending.
      expect(yield* Effect.flip(ops.graphAction(send))).toMatchObject({ status: 400 });
      options.peers = [{ id: "parent", title: "Plan", status: "active" }];
      expect(yield* Effect.flip(ops.graphAction(send))).toMatchObject({ status: 409 });
      options.peers = [
        {
          id: "parent",
          title: "Plan",
          status: "active",
          t3_thread_id: parentThread,
          t3_environment_id: "remote",
        },
      ];
      expect(yield* Effect.flip(ops.graphAction(send))).toMatchObject({ status: 409 });
      expect(yield* Effect.flip(ops.graphAction({ ...send, expectedRevision: 2 }))).toMatchObject({
        status: 409,
      });
      const sent = () =>
        manager
          .getThreadProjection(parentThread)
          .pipe(Effect.map((p) => p.messages.filter((m) => m.text.includes("Subtask: Second"))));
      expect(yield* sent()).toHaveLength(0);
      expect(writes).toEqual([]);

      options.peers = [
        {
          id: "parent",
          title: "Plan",
          status: "active",
          t3_thread_id: parentThread,
          t3_environment_id: environmentId,
        },
      ];
      // The fake Check-In has no thread endpoint. The link is best effort and the send still succeeds.
      expect(yield* ops.graphAction(send)).toEqual({
        environmentId,
        nodeId: "b",
        threadId: parentThread,
      });
      expect(yield* ops.graphAction(send)).toMatchObject({ threadId: parentThread });
      const messages = yield* sent();
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({ createdBy: "user", creationSource: "server" });
      expect(messages[0]!.text).toBe(
        [
          "Take on this subtask in this chat. It belongs to the task you are already working on, so no separate agent will start for it.",
          "Subtask: Second",
          "Queued work",
          "Check the budget",
        ].join("\n\n"),
      );
      expect(writes).toEqual(["POST /b/threads", "POST /b/threads"]);
      expect(launched).toHaveLength(0);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("resumes a parked task and its settled chat without launching another agent", () =>
  Effect.gen(function* () {
    const { ops, options, manager, threadId, launched, writes } = yield* decisionThread;
    options.taskOverride = { t3_thread_id: threadId, revision: 3, triage_state: "parked" };
    yield* manager.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle:decision"),
      threadId,
    });
    const start = { action: "start", environmentId, nodeId: "a", expectedRevision: 3 } as const;
    expect(
      yield* Effect.flip(ops.graphAction({ ...start, resumeThreadId: ThreadId.make("other") })),
    ).toMatchObject({ status: 409 });
    expect(writes).toEqual([]);
    expect((yield* manager.getThreadProjection(threadId)).thread.settledOverride).toBe("settled");
    expect(yield* ops.graphAction({ ...start, resumeThreadId: threadId })).toEqual({
      environmentId,
      nodeId: "a",
      threadId,
    });
    expect((yield* manager.getThreadProjection(threadId)).thread).toMatchObject({
      settledAt: null,
      settledOverride: "active",
    });
    yield* ops.graphAction(start);
    expect(options.patches).toEqual([{ triage_state: "placed", expected_revision: 3 }]);
    expect(writes).toEqual(["PATCH /a"]);
    expect(launched).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("loads context as an unsent draft and never launches over an existing chat", () =>
  Effect.gen(function* () {
    const { ops, options, launched } = yield* setup;
    options.rich = true;
    options.starter = null;
    expect(yield* ops.graphAction({ action: "start", environmentId, nodeId: "a" })).toMatchObject({
      threadId: "root",
    });
    const result = yield* ops.graphAction({ action: "start", environmentId, nodeId: "b" });
    expect(result).toMatchObject({ threadId: launched[0]!.threadId, draft: "Queued work\n\n" });
    expect(launched).toHaveLength(1);
    expect(launched[0]?.initialMessage).toBeUndefined();
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "keeps completed edges out of readiness and routes task creation, prerequisites, triage and reports to their owners",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes } = yield* setup;
      options.rich = true;
      const graph = yield* ops.graph(true);
      expect(isGraph(graph)).toBe(true);
      expect(graph.nodes[0]).toMatchObject({
        blockedBy: [],
        icon: "cache",
        description: "Keep build artifacts",
        acceptance: "Check cache hit",
        landmark: "Build cache",
        proposedPrereqs: [{ title: "Measure", starterPrompt: "Compute size" }],
      });
      expect(graph.nodes[1]?.blockedBy).toEqual(["a"]);
      expect(graph.completedNodes).toMatchObject([
        { id: "past", doneAt: time, unlocksIds: ["a", "b"] },
      ]);
      expect(graph.edges).toContainEqual({ from: "past", to: "a", kind: "blocks" });
      const subject = { environmentId, nodeId: "a", expectedRevision: 3 };
      expect(
        yield* ops.graphAction({
          action: "create",
          environmentId,
          title: "Independent",
          kind: "lever",
          mode: "ship",
          blocks: ["a"],
        }),
      ).toMatchObject({ nodeId: "created" });
      for (const action of ["attach_child", "add_followup"] as const)
        expect(
          yield* ops.graphAction({
            ...subject,
            action,
            title: "Investigate",
            starterPrompt: "Check it",
          }),
        ).toMatchObject({ nodeId: "created" });
      yield* ops.graphAction({
        ...subject,
        action: "save_prompt",
        starterPrompt: "Inspect the queue.",
      });
      yield* ops.graphAction({ ...subject, action: "accept_prereqs" });
      yield* ops.graphAction({
        ...subject,
        action: "submit_report",
        tier: "5m",
        summary: "Ready",
        body: "## Evidence\n\nTests passed",
        verifiedStatus: "Passed",
        safeToClose: true,
      });
      expect(yield* ops.graphReport("a")).toMatchObject({
        tier: "5m",
        source: "checkin",
        body: "## Evidence\n\nTests passed",
        safeToClose: true,
      });
      expect(
        yield* ops.graphAction({ environmentId, action: "triage" }).pipe(Effect.flip),
      ).toMatchObject({
        status: 410,
        message: "Plan Triage is retired. File engineering tasks directly into Factory.",
      });
      expect(writes).toEqual([
        "POST ",
        "POST ",
        "POST /a/add-followup",
        "PATCH /a",
        "POST /a/accept-prereqs",
        "POST /a/report",
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "projects pager observations, verified temporary fixes and recent outcomes without leaking ownership",
  () =>
    Effect.gen(function* () {
      const { ops, options } = yield* setup;
      const incident = {
        id: 9,
        incident_key: "test",
        generation: 42,
        state: "FIX_OPEN",
        evidence_rev: 4,
        fencing_token: "opaque",
        fault_class: "run_anomaly",
        blast_scope: "customer:12345",
        opened_at: 0,
        closed_at: null,
        observations: [
          {
            payload: {
              who: "customer:12345",
              case: { repo: "Acme/Example", workflow: "build.yml" },
              sees: "Two delayed jobs",
            },
          },
        ],
        alarms: [],
        ledger: [
          {
            id: 3,
            target: "pool",
            action_kind: "move_traffic",
            status: "verified",
            fencing_token: "opaque",
            expires_at: 3600,
          },
        ],
      };
      options.incidents = [
        incident,
        {
          ...incident,
          id: 10,
          incident_key: "older",
          state: "CLOSED",
          closed_at: -90000,
          ledger: [],
        },
        {
          ...incident,
          id: 11,
          incident_key: "recent",
          state: "NOT_OURS",
          closed_at: 0,
          ledger: [],
          observations: [{ payload: { who: "Northwind" } }],
          alarms: [
            { alarm_id: "one", ack_json: JSON.stringify({ thread_id: "unavailable" }) },
            { alarm_id: "two", ack_json: JSON.stringify({ thread_id: "root" }) },
          ],
        },
      ];
      options.peers = [
        {
          id: "fix",
          title: "Permanent fix",
          kind: "task",
          status: "ready",
          source_key: "incident-wave2:" + generationOf("test", "opaque"),
        },
      ];
      const board = yield* ops.strip();
      expect(isBoard(board)).toBe(true);
      expect(board.incidents[0]).toMatchObject({
        title: "Acme · build.yml",
        customerName: "Acme",
        impact: "Two delayed jobs",
        verdict: "mitigated",
        hotpatch: {
          active: true,
          summary: "move traffic · pool",
          confidence: "Verified",
          expiresAt: "1970-01-01T01:00:00.000Z",
          wave2TodoId: "fix",
        },
      });
      expect(board.customerWatchHistory).toMatchObject([
        {
          customerName: "Northwind",
          title: "Northwind · Workflow anomaly",
          threadId: "root",
          environmentId,
          verdict: "false_alarm",
        },
      ]);
      expect(JSON.stringify(board)).not.toContain("opaque");
      yield* TestClock.adjust("61 minutes");
      expect((yield* ops.strip()).incidents[0]?.hotpatch?.active).toBe(false);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "trusts the pager's phase, close outcome and waiting flag over alarm counts and legacy state",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes, launched } = yield* setup;
      const fire = {
        id: 2,
        incident_key: "drain",
        state: "ESCALATED",
        phase: "active_fire",
        waiting_for_human: true,
        close_outcome: null,
        evidence_rev: 5,
        fencing_token: "private",
        fault_class: "queue_delay",
        opened_at: -90000,
        closed_at: null,
        alarms: [
          { alarm_id: "first", cleared_at: -89999 },
          { alarm_id: "last", cleared_at: -120 },
        ],
        ledger: [],
      };
      const { state: _, ...stateless } = fire;
      const mitigation = {
        id: 9,
        action_kind: "move_traffic",
        target: "pool",
        status: "verified",
        expires_at: 60,
        fencing_token: "private",
      };
      const closed = { ...stateless, phase: "closed", waiting_for_human: false, closed_at: -120 };
      options.incidents = [
        fire,
        // A reopened fire keeps a stale close time. No legacy state comes with it.
        {
          ...stateless,
          id: 3,
          incident_key: "reopened",
          waiting_for_human: false,
          closed_at: -500,
        },
        // The flag outranks a legacy state that disagrees with it.
        { ...fire, id: 4, incident_key: "protected", phase: "on_guard", ledger: [mitigation] },
        {
          ...fire,
          id: 5,
          incident_key: "quiet",
          thread_id: "root",
          waiting_for_human: false,
          ledger: [mitigation],
        },
        { ...closed, id: 6, incident_key: "dismissed", close_outcome: "dismissed_by_human" },
        // A close the pager never dated is dated by its last evidence.
        {
          ...closed,
          id: 7,
          incident_key: "fixed",
          close_outcome: "fixed",
          closed_at: null,
          last_seen: -60,
        },
        { ...closed, id: 9, incident_key: "self-recovered", close_outcome: "self_recovered" },
        { ...closed, id: 8, incident_key: "old", close_outcome: "fixed", closed_at: -89999 },
      ];
      const board = yield* ops.strip();
      expect(isBoard(board)).toBe(true);
      const live = new Map(board.incidents.map((i) => [i.id, i]));
      expect([...live.keys()].toSorted()).toEqual([
        "drain",
        "one",
        "protected",
        "quiet",
        "reopened",
      ]);
      // Every alarm cleared, and it is still the fire the pager says it is.
      expect(live.get("drain")).toMatchObject({
        state: "ESCALATED",
        phase: "active_fire",
        waitingForHuman: true,
        verdict: "needs_human",
        activeAlarms: 0,
        closedAt: null,
      });
      expect(live.get("reopened")).toMatchObject({
        state: "OPEN",
        phase: "active_fire",
        waitingForHuman: false,
        verdict: "diagnosing",
        closedAt: null,
      });
      expect(live.get("protected")).toMatchObject({
        phase: "on_guard",
        verdict: "needs_human",
        hotpatch: { active: true },
      });
      expect(live.get("quiet")).toMatchObject({ verdict: "mitigated", hotpatch: { active: true } });
      expect(
        board.customerWatchHistory?.map((i) => [i.id, i.state, i.closeOutcome, i.verdict]),
      ).toEqual([
        ["dismissed", "CLOSED", "dismissed_by_human", "false_alarm"],
        ["fixed", "CLOSED", "fixed", "resolved"],
        ["self-recovered", "CLOSED", "self_recovered", "resolved"],
      ]);
      expect(board.customerWatchHistory?.[0]).toMatchObject({
        closedAt: "1969-12-31T23:58:00.000Z",
        phase: "closed",
      });
      expect(JSON.stringify(board)).not.toContain("CLEARED");
      const dismiss = (key: string) =>
        ops.graphAction({
          action: "dismiss_incident",
          environmentId,
          generation: generationOf(key, "private"),
          evidenceRev: 5,
        });
      // A running mitigation holds a dismissal back, and a closed incident has none left.
      for (const key of ["protected", "quiet", "dismissed", "fixed"])
        expect(yield* Effect.flip(dismiss(key))).toMatchObject({ status: 409 });
      expect(writes).toEqual([]);
      for (const key of ["drain", "reopened"]) yield* dismiss(key);
      expect(writes).toEqual(["incidents/drain/close", "incidents/reopened/close"]);
      expect(live.get("quiet")?.brief).toContain(
        "- **Active hotpatch:** move traffic · pool · expires Dec 31, 1969, 4:01 PM PT",
      );
      expect(live.get("quiet")?.brief).toContain("- **Action needed:** None right now");
      expect(
        yield* Effect.flip(
          ops.graphAction({
            action: "incident_chat",
            environmentId,
            generation: generationOf("fixed", "private"),
            evidenceRev: 5,
          }),
        ),
      ).toMatchObject({
        status: 409,
        message: "No responder thread was recorded for this incident.",
      });
      expect(launched).toEqual([]);
      // Expiry ends the hotpatch window but leaves the override outstanding.
      yield* TestClock.adjust("65 seconds");
      const updated = yield* ops.strip();
      expect(updated.incidents.map((i) => i.id).toSorted()).toEqual([...live.keys()].toSorted());
      expect(updated.incidents.find((i) => i.id === "quiet")).toMatchObject({
        phase: "active_fire",
        verdict: "diagnosing",
        hotpatch: { active: false },
        closedAt: null,
      });
      mitigation.status = "expired";
      expect(yield* Effect.flip(dismiss("quiet"))).toMatchObject({ status: 409 });
      mitigation.status = "reverted";
      yield* dismiss("quiet");
      expect(writes.at(-1)).toBe("incidents/quiet/close");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "resolves legacy local chats and preserves remote ownership and pending pager guidance",
  () =>
    Effect.gen(function* () {
      const { ops, options, launched } = yield* setup;
      const decision = {
        note: "Should we drain the host?",
        options: ["Drain it", "Keep watching"],
        deep_link: "t3code://threads/remote/root",
      };
      const environments = ["local", "  ", "", " remote "];
      options.incidents = environments.map((environment_id, index) => ({
        id: index + 2,
        incident_key: "fire-" + index,
        phase: "active_fire",
        waiting_for_human: index !== 2,
        decision: [decision, JSON.stringify(decision), decision, "{bad json"][index],
        thread_id: "root",
        environment_id,
        evidence_rev: 3,
        fencing_token: "private",
        fault_class: "queue_delay",
        opened_at: 0,
        closed_at: null,
        alarms: [{ alarm_id: "ack", ack_json: JSON.stringify({ thread_id: "root" }) }],
        ledger: [],
      }));
      const board = yield* ops.strip();
      expect(isBoard(board)).toBe(true);
      for (const index of environments.keys()) {
        const generation = generationOf("fire-" + index, "private");
        const incident = board.incidents.find((entry) => entry.generation === generation);
        if (index < 2) {
          expect(incident?.decision).toEqual({
            note: decision.note,
            options: decision.options,
            deepLink: decision.deep_link,
          });
          expect(incident?.brief).toContain(decision.note);
          expect(incident?.brief).toContain("Keep watching");
        } else expect(incident?.decision).toBeUndefined();
        expect(
          yield* ops.graphAction({
            action: "incident_chat",
            environmentId,
            generation,
            evidenceRev: 3,
          }),
        ).toMatchObject({
          threadId: "root",
          environmentId: index === 3 ? "remote" : environmentId,
        });
      }
      expect(launched).toEqual([]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each(["command-0", "diagnose-novel-1"])(
  "opens only the current responder during %s and dismisses at the reviewed revision",
  (responder) =>
    Effect.gen(function* () {
      const { ops, options, launched, writes } = yield* setup;
      const store = yield* WorkflowStore.make;
      options.incidents = [
        {
          id: 2,
          incident_key: "sample",
          generation: 42,
          state: "ESCALATED",
          phase: "active_fire",
          waiting_for_human: true,
          evidence_rev: 3,
          fencing_token: "private",
          fault_class: "queue_delay",
          opened_at: 0,
          closed_at: null,
          observations: [
            {
              payload: {
                who: "Example",
                case: { workflow: "checks.yml" },
                impact: "Two builds delayed.",
              },
            },
          ],
          alarms: [{ alarm_id: "active" }, { alarm_id: "prior", cleared_at: 0 }],
          ledger: [],
        },
      ];
      const generation = generationOf("sample", 42);
      const chat = { action: "incident_chat", environmentId, generation, evidenceRev: 3 } as const;
      const start = (token: string) =>
        store.runStarted({
          runId: token,
          workflow: "incident",
          version: 1,
          engineTag: "incident@1",
          idempotencyKey: "hook:wf-incident.incident:sample:" + token,
          input: {},
        });
      yield* start("previous");
      yield* thread("workflow:previous");
      yield* store.stepStarted("previous", "diagnose-novel-1", "agent");
      yield* store.stepThread(
        "previous",
        "diagnose-novel-1",
        "workflow:previous",
        environmentId,
        "old",
      );
      yield* start("private");
      yield* store.runTags("private", ["incident", "sample", "phase:active-fire"]);
      yield* store.stepStarted("private", responder, "agent");
      expect(yield* Effect.flip(ops.graphAction(chat))).toMatchObject({
        status: 409,
        message: "Responder is still starting up — try again in a second.",
      });
      const { threadId } = yield* thread("workflow:current");
      yield* store.stepThread("private", responder, threadId, environmentId, "turn");
      const other = yield* thread("workflow:other");
      for (const step of ["stage1-classify", "repair-0", "fix-0", "root-cause-pr"]) {
        yield* store.stepStarted("private", step, "agent");
        yield* store.stepThread("private", step, other.threadId, environmentId, "other");
      }
      const board = yield* ops.strip();
      const results = yield* Effect.all([ops.graphAction(chat), ops.graphAction(chat)], {
        concurrency: 2,
      });
      for (const result of results)
        expect(result).toEqual({ environmentId, nodeId: null, threadId });
      expect(launched).toEqual([]);
      const brief = board.incidents[0]?.brief;
      expect(brief).toContain("### Example · checks.yml");
      expect(brief).toContain("- **Verdict:** Needs you · Active alarms 1");
      expect(brief).toContain("- **Active hotpatch:** None");
      expect(brief).toContain("- **Customer impact:** Two builds delayed.");
      expect(brief).toContain("- **Action needed:** Confirm whether");
      expect(brief).not.toContain("private");
      expect(board.incidents[0]).toMatchObject({
        threadId,
        verdict: "needs_human",
        activeAlarms: 1,
        brief: expect.stringContaining("**Action needed:**"),
      });
      expect(board.taskLinks?.[0]).toMatchObject({ priority: "p3", planReady: true });
      const dismiss = { ...chat, action: "dismiss_incident" } as const;
      expect(yield* Effect.flip(ops.graphAction({ ...dismiss, evidenceRev: 2 }))).toMatchObject({
        status: 409,
      });
      expect(
        yield* Effect.flip(
          ops.graphAction({ ...dismiss, generation: generationOf("one", "owner"), evidenceRev: 7 }),
        ),
      ).toMatchObject({ status: 409 });
      expect(writes).toEqual([]);
      // A blind detector narrows coverage. It never blocks a reviewed dismissal.
      options.detectorsOk = false;
      expect(yield* ops.graphAction(dismiss)).toEqual({ environmentId, nodeId: null });
      // The human override goes to the close route. The legacy acknowledgement refuses a War Room.
      expect(writes).toEqual(["incidents/sample/close"]);
      expect(options.patches).toEqual([
        {
          outcome: "dismissed_by_human",
          human_override: true,
          reviewed_rev: 3,
          note: "Dismissed as false alarm in T3 War Room.",
        },
      ]);
      // Silencing quiets the siren and reviews nothing. A newer revision never holds it back.
      const silence = { ...chat, action: "silence_incident", evidenceRev: 2 } as const;
      expect(yield* ops.graphAction(silence)).toEqual({ environmentId, nodeId: null });
      expect(writes.at(-1)).toBe("incidents/sample/silence");
      expect(options.patches.at(-1)).toEqual({
        reason: "silenced_in_t3_war_room",
        generation: expect.anything(),
      });
      expect(
        yield* Effect.flip(ops.graphAction({ ...silence, generation: generationOf("gone", "x") })),
      ).toMatchObject({ status: 409 });
      expect(writes.filter((write) => write.endsWith("/silence"))).toHaveLength(1);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "reads the response phase, bottom line and merged duplicates, and survives a malformed detail",
  () =>
    Effect.gen(function* () {
      const { ops, options } = yield* setup;
      const row = { fencing_token: "opaque", evidence_rev: 1, fault_class: "Queue", ledger: [] };
      options.incidents = [
        {
          ...row,
          id: 10,
          incident_key: "lead",
          state: "CONTAINED",
          phase: "on_guard",
          opened_at: 60,
          closed_at: null,
          alarms: [
            { alarm_id: "x", job: "build", cleared_at: 250 },
            { alarm_id: "y", job: "build", cleared_at: 240 },
          ],
          bottom_line: {
            affected_customers: ["Acme", "customer: Globex", "acme"],
            affected_jobs: 14,
            outage_started_at: 0,
            mitigated_at: 252,
            root_cause: "Shared database port",
            pr_url: "https://github.com/example/repo/pull/812",
            pr_status: "queued",
          },
        },
        {
          ...row,
          id: 11,
          incident_key: "duplicate",
          state: "OPEN",
          merged_into: "lead",
          opened_at: 30,
          closed_at: null,
          alarms: [],
          bottom_line: "not an object",
          root_cause: 7,
        },
        {
          ...row,
          id: 12,
          incident_key: "orphan",
          state: "active_fire",
          merged_into: "missing",
          opened_at: 30,
          closed_at: null,
          alarms: [{ alarm_id: "z", job: "lint" }],
        },
      ];
      const board = yield* ops.strip();
      expect(board.sources.pager.status).toBe("fresh");
      expect(board.incidents.map((i) => i.id).toSorted()).toEqual(["lead", "one", "orphan"]);
      const lead = board.incidents.find((i) => i.id === "lead")!;
      expect(lead).toMatchObject({
        phase: "on_guard",
        verdict: "mitigated",
        bottomLine: {
          customers: ["Acme", "Globex"],
          affectedJobs: 14,
          startedAt: "1970-01-01T00:00:00.000Z",
          endedAt: "1970-01-01T00:04:12.000Z",
        },
        rootCause: "Shared database port",
        fix: {
          label: "PR #812",
          url: "https://github.com/example/repo/pull/812",
          status: "queued",
        },
        mergedIncidents: [{ id: "duplicate", generation: generationOf("duplicate", "opaque") }],
      });
      expect(incidentPhase(lead)).toBe("on_guard");
      const orphan = board.incidents.find((i) => i.id === "orphan")!;
      expect(orphan).toMatchObject({
        phase: "active_fire",
        bottomLine: { affectedJobs: 1, endedAt: null },
      });
      expect(orphan.mergedIncidents).toBeUndefined();
      // The legacy pager names no phase. Its state and running mitigation decide it.
      const legacy = board.incidents.find((i) => i.id === "one")!;
      expect(legacy.phase).toBeUndefined();
      expect(legacy.bottomLine).toEqual({
        customers: ["Test"],
        affectedJobs: null,
        startedAt: "1970-01-01T00:00:00.000Z",
        endedAt: null,
      });
      expect(incidentPhase(legacy)).toBe("on_guard");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps War Room explanations intact and clips only at whole words", () =>
  Effect.gen(function* () {
    const { ops, options } = yield* setup;
    const row = {
      fencing_token: "opaque",
      fault_class: "Queue",
      phase: "closed",
      opened_at: -120,
      closed_at: -60,
      alarms: [],
      ledger: [],
    };
    const note = "The queue recovered. ".repeat(32) + "No ongoing CI impact.";
    const long = "Resolved ".repeat(112);
    options.incidents = [
      { ...row, id: 2, incident_key: "note", note, impact: "One job waited." },
      {
        ...row,
        id: 3,
        incident_key: "receipt",
        bottom_line: { root_cause: note },
        note: "Earlier update",
        impact: "One job waited. ".repeat(20).trim(),
      },
      { ...row, id: 4, incident_key: "long", root_cause: long, impact: long },
    ];
    const board = yield* ops.strip();
    const history = new Map(board.customerWatchHistory?.map((i) => [i.id, i]));
    expect(history.get("note")?.rootCause).toBe(note);
    expect(history.get("receipt")).toMatchObject({
      rootCause: note,
      impact: "One job waited. ".repeat(20).trim(),
    });
    expect(history.get("long")).toMatchObject({
      rootCause: "Resolved ".repeat(111).trim() + "…",
      impact: "Resolved ".repeat(66).trim() + "…",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("explains raw War Room detectors without rewriting job names or reported impact", () =>
  Effect.gen(function* () {
    const { ops, options } = yield* setup;
    const context = "example_org/platform job_envelope · ";
    const line = context + "block layers (group): depdisk_block: attach_skipped (no_segments)";
    const row = {
      fencing_token: "opaque",
      fault_class: "track3_block_layers",
      phase: "active_fire",
      opened_at: -60,
      closed_at: null,
      alarms: [],
      ledger: [],
      observations: [{ payload: { line } }],
    };
    options.incidents = [
      { ...row, id: 2, incident_key: "cache", note: "Investigating" },
      { ...row, id: 3, incident_key: "reported", impact: "The job_envelope job finished." },
      {
        ...row,
        id: 4,
        incident_key: "upload",
        observations: [{ payload: { line: "depdisk_block: upload_failed cache:npm (timeout)" } }],
      },
    ];
    const board = yield* ops.strip();
    const live = new Map(board.incidents.map((i) => [i.id, i]));
    expect(live.get("cache")?.impact).toBe(
      context + "Dependency cache was not attached because no usable cache segments were found.",
    );
    expect(live.get("cache")?.rootCause).toBeUndefined();
    expect(live.get("reported")?.impact).toBe("The job_envelope job finished.");
    expect(live.get("upload")?.impact).toBe("Dependency cache upload failed cache:npm (timeout)");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps observations, unfired rows and proactive signals out of the War Room", () =>
  Effect.gen(function* () {
    const { ops, options } = yield* setup;
    const row = {
      fencing_token: "opaque",
      evidence_rev: 1,
      fault_class: "Queue",
      state: "OPEN",
      opened_at: 30,
      closed_at: null,
      alarms: [{ alarm_id: "live" }],
      ledger: [],
    };
    options.incidents = [
      { ...row, id: 20, incident_key: "fired", phase: "active_fire", fire_at: 45 },
      // The response box names an unpromoted row outright.
      { ...row, id: 21, incident_key: "watching", phase: "observation", fire_at: null },
      { ...row, id: 22, incident_key: "shouting", phase: "OBSERVATION", fire_at: 45 },
      // A row that never fired is not a fire, whatever phase its column defaulted to.
      { ...row, id: 23, incident_key: "unfired", phase: "active_fire", fire_at: null },
      { ...row, id: 24, incident_key: "escalated", state: "ESCALATED", fire_at: null },
      { ...row, id: 25, incident_key: "proactive", fault_class: "PROACTIVE", fire_at: 45 },
      { ...row, id: 26, incident_key: "leaving", fault_class: "ours/left", fire_at: 45 },
      { ...row, id: 27, incident_key: "seen", phase: "observation", fire_at: null, closed_at: 50 },
    ];
    const board = yield* ops.strip();
    expect(board.sources.pager.status).toBe("fresh");
    // The legacy row omits fire_at altogether and is read as before.
    expect(board.incidents.map((i) => i.id).toSorted()).toEqual(["fired", "one"]);
    expect(board.incidents.find((i) => i.id === "fired")).toMatchObject({ phase: "active_fire" });
    expect(board.customerWatchHistory).toEqual([]);
    // An unreported impact is omitted, so no client renders a placeholder for it.
    const fired = board.incidents.find((i) => i.id === "fired")!;
    expect("impact" in fired).toBe(false);
    expect(board.incidents.find((i) => i.id === "one")?.impact).toBe("Late jobs");
    expect(
      yield* Effect.flip(
        ops.graphAction({
          action: "dismiss_incident",
          environmentId,
          generation: generationOf("escalated", "opaque"),
          evidenceRev: 1,
        }),
      ),
    ).toMatchObject({ status: 409 });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("surfaces every active incident including overflow and filters closed incidents", () =>
  Effect.gen(function* () {
    const { ops, options } = yield* setup;
    options.overflow = true;
    options.incidents = [
      "OPEN",
      "OWNED",
      "CONTAINED",
      "PROVED",
      "FIX_VERIFIED",
      "ESCALATED",
      "CLEARED",
    ].map((state, i) => ({
      id: 100 + i,
      incident_key: "example" + i,
      state,
      fencing_token: "opaque",
      evidence_rev: 1,
      fault_class: "Queue",
      opened_at: 0,
      closed_at: null,
      alarms: [{ alarm_id: i }],
      ledger: [],
    }));
    const board = yield* ops.strip();
    expect(board.incidents).toHaveLength(7);
    expect(board.incidents.at(-1)).toMatchObject({ threadId: "root", needsDecision: false });
    expect(board.activeSlots.items).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "guards teammate tasks, bumps priority with the blocked work and starts an unlinked errand",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes, launched } = yield* setup;
      options.rich = true;
      options.teammate = true;
      options.peers = [
        { id: "gate", title: "Release gates", status: "ready", priority: "p0", depends_on: ["b"] },
      ];
      const task = { environmentId, nodeId: "a", expectedRevision: 3 };
      const graph = yield* ops.graph(true);
      expect(graph.primaryOwner).toBe("alice");
      expect(graph.nodes[0]?.owner).toBe("teammate");
      for (const cmd of [
        { action: "done" },
        { action: "promote" },
        { action: "park" },
        { action: "save_prompt", starterPrompt: "Edit" },
        { action: "priority", priority: "p0" },
        { action: "start" },
        { action: "attach_child", title: "Child" },
      ] as const)
        expect(yield* Effect.flip(ops.graphAction({ ...task, ...cmd }))).toMatchObject({
          status: 403,
        });
      expect(writes).toEqual([]);
      for (const priority of ["p2", "p1", "p0", "p0"]) {
        yield* ops.graphAction({ ...task, action: "bump" });
        expect(options.patches.at(-1)).toMatchObject({ priority, expected_revision: 3 });
        expect(options.notes).toMatch(/^Retain prior context.\n\n\[.+ PT\] Priority bump/);
        expect(options.notes).toContain("Blocking 2 P0 tasks (Release gates, Second).");
      }
      options.notes = "a".repeat(1990);
      expect(yield* Effect.flip(ops.graphAction({ ...task, action: "bump" }))).toMatchObject({
        status: 400,
      });
      const chat = yield* ops.graphAction({ ...task, action: "discuss", requestId: "talk" });
      expect(chat.threadId).toBe("new1");
      expect(launched[0]!.title).toBe("Build cache");
      expect(launched[0]).toMatchObject({
        modelSelection: globalModel,
        runtimeMode: "full-access",
        initialMessage: { asErrand: true },
      });
      const text = launched[0]?.initialMessage?.text;
      for (const field of ["First", "ready", "Keep build artifacts", "Release gates", "Second"])
        expect(text).toContain(field);
      expect(writes).toEqual(Array(4).fill("PATCH /a"));
      options.teammate = false;
      expect(
        yield* Effect.flip(
          ops.graphAction({ ...task, action: "priority", priority: "p0", expectedRevision: 2 }),
        ),
      ).toMatchObject({ status: 409 });
      for (const priority of ["p0", "p1", "p2", "p3"] as const) {
        yield* ops.graphAction({ ...task, action: "priority", priority });
        expect(options.patches.at(-1)).toEqual({ expected_revision: 3, priority });
        expect((yield* ops.graph(true)).nodes[0]?.effectivePriority).toBe(priority);
      }
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "surfaces unblocked personal tasks and goals separately from Factory readyTasks and starts them as non-factory chats",
  () =>
    Effect.gen(function* () {
      const { ops, options, launched } = yield* setup;
      options.rich = true;
      options.peers = [
        {
          id: "p-goal-unblocked",
          title: "Follow up on launch prep",
          owner: "alice",
          domain: "personal",
          kind: "goal",
          priority: "p0",
          status: "ready",
          triage_state: "placed",
          revision: 3,
          depends_on: [],
        },
        {
          id: "p-goal-blocked",
          title: "Goal still waiting on Factory",
          owner: "alice",
          domain: "personal",
          kind: "goal",
          priority: "p0",
          status: "ready",
          triage_state: "placed",
          revision: 3,
          depends_on: ["a"],
        },
        {
          id: "p-crammed",
          title: "Reply to advisor",
          owner: "alice",
          kind: "task",
          priority: "p2",
          status: "ready",
          triage_state: "placed",
          crammed_at: "2026-12-14T10:15:00.000Z",
          revision: 3,
        },
      ];
      const strip = yield* ops.strip();
      expect(strip.personalTasks?.map((t) => t.nodeId)).toEqual(["p-crammed", "p-goal-unblocked"]);
      expect(strip.readyTasks?.map((t) => t.nodeId)).not.toContain("p-goal-unblocked");
      expect(strip.readyTasks?.map((t) => t.nodeId)).not.toContain("p-crammed");
      const started = yield* ops.graphAction({
        action: "start",
        environmentId,
        nodeId: "p-goal-unblocked",
        expectedRevision: 3,
      });
      expect(launched[0]).toMatchObject({
        isFactory: false,
        interactionMode: "default",
      });
      expect(yield* (yield* ThreadStages.make).current(started.threadId!)).toBeUndefined();
      yield* ops.graphAction({
        action: "set_domain",
        environmentId,
        nodeId: "a",
        domain: "personal",
        expectedRevision: 3,
      });
      expect(options.patches.at(-1)).toEqual({ expected_revision: 3, domain: "personal" });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps local agent requests off the board and graph after a Factory lease ends", () =>
  Effect.gen(function* () {
    const { ops, options, sql } = yield* setup;
    options.rich = true;
    const root = ThreadId.make("root");
    const { threadId: personal } = yield* thread("personal", false);
    yield* ThreadAlerts.update(personal, "needs_human", "Personal request");
    yield* ThreadAlerts.update(root, "needs_human", "Old request");
    expect((yield* ops.graph(true)).nodes[0]?.threadStatus).toBe("needs_human");
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,lease_json)
      VALUES ('root',${environmentId},'a','lease',1,1,'auto','branch','{}')`;
    for (const state of ["cancelling", "revoked", "stopped", "completed", "shipped"]) {
      yield* sql`UPDATE factory_leases SET state=${state} WHERE thread_id=${root}`;
      expect((yield* WorkflowSource.local).rows).toMatchObject([
        { kind: "needs_human", links: [{ threadId: personal }] },
      ]);
      expect((yield* ops.graph(true)).nodes[0]).toMatchObject({
        threadStatus: "idle",
        escalated: false,
      });
    }
    expect(yield* Effect.flip(ThreadAlerts.update(root, "needs_human"))).toMatchObject({
      status: 409,
    });
    expect(yield* sql`SELECT thread_id FROM thread_alerts`).toEqual([{ thread_id: personal }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "projects active agent requests independently of run liveness and maps legacy autonomy writes",
  () =>
    Effect.gen(function* () {
      const { ops, options, writes, sql } = yield* setup;
      options.rich = true;
      const root = ThreadId.make("root");
      const graph = () => ops.graph(true);
      const before = yield* graph();
      expect(before.factoryHealth).toBeUndefined();
      expect(before.nodes.find((n) => n.id === "a")).toMatchObject({
        autonomy: "human",
        escalated: false,
      });
      expect(before.nodes.find((n) => n.id === "b")).toMatchObject({
        autonomy: "auto",
        gate: null,
      });
      yield* sql`INSERT INTO thread_alerts(thread_id,source,triggered_at) VALUES('root','liveness',${time})`;
      expect((yield* graph()).nodes[0]?.escalated).toBe(false);
      yield* ThreadAlerts.update(root, "needs_human", "Please review");
      expect((yield* graph()).nodes[0]).toMatchObject({
        threadStatus: "needs_human",
        escalated: true,
      });
      expect((yield* ops.getTask({ environmentId, nodeId: "a" })).node.escalated).toBe(true);
      yield* ThreadAlerts.update(root, "clear");
      expect((yield* graph()).nodes[0]).toMatchObject({ threadStatus: "idle", escalated: false });
      const change = {
        environmentId,
        action: "set_autonomy",
        taskId: "a",
        autonomy: "auto",
        expectedRevision: 3,
      } as const;
      expect(yield* ops.graphAction(change)).toEqual({ environmentId, nodeId: "a" });
      expect(options.patches).toContainEqual({ expected_revision: 3, mode: "ship" });
      expect(yield* Effect.flip(ops.graphAction({ ...change, expectedRevision: 1 }))).toMatchObject(
        { status: 409 },
      );
      yield* Effect.flip(
        ops.graphAction({ environmentId, action: "resolve_gate", taskId: "a", optionId: "resume" }),
      );
      expect(writes).toEqual(["PATCH /a"]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "ranks Factory fields and searches messages and active decisions across local turns",
  () =>
    Effect.gen(function* () {
      const node = (id: string, title: string, fields: object = {}) => ({
        id,
        title,
        updatedAt: time,
        threadId: null,
        environmentId: null,
        display: { effectivePriority: "p1" },
        blockedBy: [],
        unlocksIds: [],
        task: { id, title, state: "ready", project: "Editor", ...fields },
      });
      const turn = {
        id: "first",
        task_id: "current",
        turn_seq: 1,
        role: "plan",
        state: "ended",
        reuse_thread: false,
        thread_id: "prior",
        environment_id: environmentId,
        brief: "Evaluate contrast",
      };
      const current = node("current", "Improve navigation", {
        brief: "Refresh sidebar and toolbar",
        acceptance: "Keyboard accessible",
        turns: [
          turn,
          { ...turn, id: "other", turn_seq: 2, thread_id: "remote", environment_id: "elsewhere" },
        ],
      });
      const finished = node("past", "Sidebar", {
        state: "done",
        merged_sha: "abcdef1234567890",
        updated_at: "2024-01-01T00:00:00.000Z",
      });
      const url = yield* serveFactory((req) => {
        const send = HttpServerResponse.jsonUnsafe;
        if (req.url.startsWith("/v1/graph"))
          return send({
            nodes: [
              { ...current, threadId: "root", environmentId },
              node("hidden", "Sidebar", { state: "trashed" }),
            ],
            completedNodes: [finished],
            edges: [],
            nextCursor: null,
          });
        return send({}, { status: 404 });
      });
      const client = new FactoryClient(url, "operator");
      const factory = yield* Authority.make(client, environmentId, 1, environmentId, client);
      const { ops, sql, options } = yield* setup.pipe(
        Effect.provideService(Authority.FactoryAuthority, factory),
        Effect.provide(ThreadSearch.layer),
      );
      const prior = yield* thread("prior");
      const remote = yield* thread("remote");
      // The thread search projection reads creation time from the serialized shell.
      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json=json_set(payload_json,'$.createdAt',created_at)`;
      yield* projectMessage(prior.threadId, "intro", "Original request");
      yield* projectMessage(prior.threadId, "followup", "Investigate the lavender highlight");
      yield* projectMessage(ThreadId.make("root"), "recent", "Remember the mosaic pattern");
      yield* projectMessage(remote.threadId, "unrelated", "Invisible elsewhere");
      yield* sql`INSERT INTO thread_ledger(thread_id,seq,kind,text,basis,status,created_at)
      VALUES ('prior',20,'decision','Prefer amber outlines for UI','argued','active',${time}),
             ('prior',21,'constraint','Ignore magenta borders','argued','retired',${time})`;
      const search = (q: string) => ops.searchTasks({ environmentId, domain: "factory", q });
      const ranked = yield* search("sidebar");
      expect(isSearchResult(ranked)).toBe(true);
      expect(ranked.items.map((row) => row.id)).toEqual(["past", "current"]);
      expect(ranked).toMatchObject({
        matches: {
          current: {
            source: "field",
            field: "description",
            snippet: "Refresh sidebar and toolbar",
          },
        },
      });
      for (const [q, id] of [
        ["keyboard navigation", "current"],
        ["navigtaion", "current"],
        ["toolbar", "current"],
        ["keyboard", "current"],
        ["abcdef1", "past"],
        ["contrast", "current"],
      ] as const)
        expect(
          (yield* search(q)).items.map((row) => row.id),
          q,
        ).toEqual([id]);
      expect(yield* search("contrast")).toMatchObject({
        matches: { current: { source: "field", label: "Turn #1" } },
      });
      expect(yield* search("lavender")).toMatchObject({
        total: 1,
        items: [{ id: "current" }],
        matches: {
          current: {
            source: "user",
            threadId: "prior",
            environmentId,
            messageId: "followup",
            snippet: "Investigate the lavender highlight",
          },
        },
      });
      expect(yield* search("mosaic")).toMatchObject({
        matches: { current: { source: "user", threadId: "root", messageId: "recent" } },
      });
      for (const q of ["amber", "UI"])
        expect(yield* search(q)).toMatchObject({
          total: 1,
          matches: {
            current: {
              source: "ledger",
              label: "Decision",
              threadId: "prior",
              snippet: expect.stringContaining("amber outlines for UI"),
            },
          },
        });
      expect((yield* search("magenta")).items).toEqual([]);
      expect((yield* search("invisible")).items).toEqual([]);
      // Archiving a linked thread hides its ledger entries from Factory search too.
      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = ${time} WHERE thread_id = 'prior'`;
      expect((yield* search("amber")).items).toEqual([]);
      expect((yield* search("lavender")).items).toEqual([]);
      yield* sql`UPDATE orchestration_v2_projection_threads SET archived_at = NULL WHERE thread_id = 'prior'`;
      expect((yield* search("amber")).items.map((row) => row.id)).toEqual(["current"]);
      // Multiline and accented unrelated ledger entries do not exhaust the ledger limit or hide older matches.
      for (let i = 0; i < 520; i++) {
        yield* sql`INSERT INTO thread_ledger(thread_id,seq,kind,text,basis,status,created_at)
        VALUES ('prior',${100 + i},'decision',${`Café note ${i}\nsecond line`},'argued','active','2026-12-15T16:00:00Z')`;
      }
      expect((yield* search("amber")).items.map((row) => row.id)).toEqual(["current"]);
      expect((yield* search("cafe")).items.map((row) => row.id)).toEqual(["current"]);
      // Unrelated chats with the same keyword cannot crowd out linked Factory threads.
      for (let i = 0; i < 260; i++) {
        const noise = yield* thread(`noise-${i}`, false);
        yield* projectMessage(
          noise.threadId,
          `noise-msg-${i}`,
          "Investigate the lavender highlight",
        );
      }
      expect((yield* search("lavender")).items.map((row) => row.id)).toEqual(["current"]);
      expect(
        (yield* ops.searchTasks({
          environmentId,
          q: "lavender",
          status: "done",
          domain: "factory",
        })).items,
      ).toEqual([]);
      expect(
        (yield* ops.searchTasks({ environmentId, q: "amber", cluster: "Other", domain: "factory" }))
          .items,
      ).toEqual([]);
      const blank = yield* search("  ");
      expect(blank.items.map((row) => row.id)).toEqual(["current", "past"]);
      expect(blank).not.toHaveProperty("matches");
      expect(isSearchResult(blank)).toBe(true);
      const first = yield* ops.searchTasks({
        environmentId,
        domain: "factory",
        q: "sidebar",
        limit: 1,
      });
      expect(first).toMatchObject({ total: 2, matches: {}, nextCursor: "local:1" });
      const second = yield* ops.searchTasks({
        environmentId,
        domain: "factory",
        q: "sidebar",
        limit: 1,
        cursor: "local:1",
      });
      expect(second).toMatchObject({
        items: [{ id: "current" }],
        matches: { current: { source: "field" } },
      });
      options.searchPage = {
        items: [{ id: "personal", title: "Sidebar", status: "open", domain: "personal" }],
        total: 1,
        next_cursor: null,
        query: "sidebar",
      };
      const mixed = yield* ops.searchTasks({ environmentId, q: "sidebar", limit: 2 });
      expect(mixed).toMatchObject({
        total: 3,
        nextCursor: "personal:",
        items: [{ id: "past" }, { id: "current" }],
      });
      expect(
        yield* ops.searchTasks({ environmentId, q: "sidebar", limit: 2, cursor: "personal:" }),
      ).toMatchObject({ items: [{ id: "personal" }], matches: {}, nextCursor: null });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("opens the active turn on its owning environment when Start is requested", () =>
  Effect.gen(function* () {
    const task = {
      id: "job",
      revision: 6,
      state: "ready",
      autonomy: "human",
      active_agent: { thread_id: "remote", environment_id: "peer" },
    };
    const transitions: unknown[] = [];
    const url = yield* serveFactory((req, text) => {
      const send = HttpServerResponse.jsonUnsafe;
      if (req.url === "/v1/tasks/job?detail=summary") return send(task);
      if (req.url === "/v1/tasks/job/transition") {
        transitions.push(JSON.parse(text));
        return send({ ...task, state: "ready" });
      }
      return send({}, { status: 404 });
    });
    const client = new FactoryClient(url, "operator");
    const factory = yield* Authority.make(client, environmentId, 1, environmentId, client);
    const { ops } = yield* setup.pipe(Effect.provideService(Authority.FactoryAuthority, factory));
    expect(yield* ops.graphAction({ action: "start", environmentId, nodeId: "job" })).toMatchObject(
      { environmentId: "peer", threadId: "remote" },
    );
    expect(transitions).toEqual([]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("edits a human starter prompt and claims the task immediately", () =>
  Effect.gen(function* () {
    const task = {
      id: "interactive",
      revision: 6,
      state: "unstarted",
      autonomy: "human",
      brief: "Old prompt",
    };
    const edits: unknown[] = [];
    const transitions: unknown[] = [];
    const url = yield* serveFactory((req, text) => {
      const send = HttpServerResponse.jsonUnsafe;
      if (req.url === "/v1/tasks/interactive" && req.method === "PATCH") {
        edits.push(JSON.parse(text));
        task.brief = "New prompt";
        task.revision++;
        return send(task);
      }
      if (req.url === "/v1/tasks/interactive?detail=summary") return send(task);
      if (req.url === "/v1/tasks/interactive/transition") {
        transitions.push(JSON.parse(text));
        return send({ ...task, state: "ready" });
      }
      return send({}, { status: 404 });
    });
    const client = new FactoryClient(url, "operator");
    const factory = yield* Authority.make(client, environmentId, 1, environmentId, client);
    factory.registerClaimTask(() => Effect.succeed(ThreadId.make("claimed-thread")));
    const { ops } = yield* setup.pipe(Effect.provideService(Authority.FactoryAuthority, factory));
    const result = yield* ops.graphAction({
      action: "start",
      environmentId,
      nodeId: "interactive",
      starterPrompt: " New prompt ",
    });
    expect(result).toMatchObject({ nodeId: "interactive", threadId: "claimed-thread" });
    expect(edits).toEqual([{ expected_revision: 6, brief: "New prompt" }]);
    expect(transitions).toEqual([{ expected_revision: 7, state: "ready" }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("moves a running Factory task to trash, stops its worker, and restores it parked", () =>
  Effect.gen(function* () {
    const task = { id: "job", revision: 6, state: "running", autonomy: "auto" };
    const transitions: unknown[] = [];
    const url = yield* serveFactory((req, text) => {
      const send = HttpServerResponse.jsonUnsafe;
      if (req.url === "/v1/tasks/job?detail=summary") return send(task);
      if (req.url === "/v1/tasks/job/transition") {
        const body = JSON.parse(text) as { state: string };
        transitions.push(body);
        task.state = body.state;
        task.revision++;
        return send(task);
      }
      return send({}, { status: 404 });
    });
    const client = new FactoryClient(url, "operator");
    const factory = yield* Authority.make(client, environmentId, 1, environmentId, client);
    const { ops, threadId, sql } = yield* decisionThread.pipe(
      Effect.provideService(Authority.FactoryAuthority, factory),
    );
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
        VALUES (${threadId},${environmentId},'job','lease',1,1,'auto','branch','active','{}')`;
    yield* ops.graphAction({ action: "trash", environmentId, nodeId: "job" });
    expect((yield* factory.binding(threadId))?.state).toBe("revoked");
    expect(transitions[0]).toMatchObject({
      expected_revision: 6,
      state: "trashed",
      reason: "Operator moved task to trash",
    });
    yield* ops.graphAction({
      action: "restore",
      environmentId,
      nodeId: "job",
      expectedRevision: 7,
    });
    expect(transitions[1]).toMatchObject({
      expected_revision: 7,
      state: "parked",
      reason: "Operator restored task from trash",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each(["active", "cancelling"] as const)(
  "stops the local worker only after Factory confirms Done (lease state %s)",
  (state) =>
    Effect.gen(function* () {
      const task = { id: "job", revision: 6, state: "running" };
      const transitions: unknown[] = [];
      const url = yield* serveFactory((req, text) => {
        const send = HttpServerResponse.jsonUnsafe;
        if (req.url === "/v1/tasks/job?detail=summary") return send(task);
        if (req.url === "/v1/tasks/job/transition") {
          transitions.push(JSON.parse(text));
          if (transitions.length === 1)
            return send({ message: "Operator approval required." }, { status: 409 });
          task.state = "done";
          return send(task);
        }
        return send({}, { status: 404 });
      });
      const client = new FactoryClient(url, "operator");
      const factory = yield* Authority.make(client, environmentId, 1, environmentId, client);
      const { ops, manager, threadId, sql } = yield* decisionThread.pipe(
        Effect.provideService(Authority.FactoryAuthority, factory),
      );
      yield* manager.dispatch({
        type: "message.dispatch",
        threadId,
        commandId: CommandId.make("send:job"),
        messageId: MessageId.make("job"),
        text: "Start work",
        createdBy: "user",
        creationSource: "web",
        attachments: [],
        dispatchMode: { type: "queue_after_active" },
      });
      yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES (${threadId},${environmentId},'job','lease',1,1,'auto','branch',${state},'{}'),
             ('other','remote','job','other',2,2,'auto','branch','active','{}')`;
      const done = ops.graphAction({ action: "done", environmentId, nodeId: task.id });
      expect(yield* Effect.flip(done)).toMatchObject({
        status: 409,
        message: "Operator approval required.",
      });
      expect((yield* factory.binding(threadId))?.state).toBe(state);
      const runs = sql`SELECT status FROM orchestration_v2_projection_runs WHERE thread_id=${threadId}`;
      expect(yield* runs).toEqual([
        { status: expect.stringMatching(/^(preparing|starting|running)$/) },
      ]);
      yield* done;
      yield* done;
      const body = {
        expected_revision: 6,
        state: "done",
        outcome: "closed",
        reason: "Operator marked task done",
      };
      expect(transitions).toEqual([body, body]);
      expect((yield* factory.binding(threadId))?.state).toBe("revoked");
      expect((yield* factory.binding("other"))?.state).toBe("active");
      expect(yield* runs).toEqual([{ status: "interrupted" }]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("keeps unfinished lineup tasks available before a linked thread exists", () =>
  Effect.gen(function* () {
    const running = {
      id: "job",
      title: "Build",
      state: "running",
      autonomy: "auto",
      active_agent: {
        thread_id: "launching",
        environment_id: environmentId,
        turn_id: "turn",
        turn_seq: 1,
        role: "execute",
      },
    };
    const url = yield* serveFactory((req) => {
      const send = HttpServerResponse.jsonUnsafe;
      if (req.url !== "/v1/board") return send({}, { status: 404 });
      return send({
        lineup: { task_ids: ["job", "intake", "past"] },
        tasks: [
          { id: "intake", title: "Intake", state: "unstarted" },
          { id: "past", title: "Finished", state: "done" },
        ],
        running: [running],
        needsYou: [],
        lanes: [],
      });
    });
    const client = new FactoryClient(url, "worker");
    const factory = yield* Authority.make(client, environmentId, 1, environmentId, client);
    const { ops } = yield* setup.pipe(Effect.provideService(Authority.FactoryAuthority, factory));
    const strip = yield* ops.strip();
    expect(isBoard(strip)).toBe(true);
    expect(strip.taskLinks).toContainEqual(
      expect.objectContaining({ nodeId: "job", threadId: "launching" }),
    );
    expect(strip.readyTasks?.map((row) => row.nodeId).sort()).toEqual(["intake", "job"]);
    expect(strip.readyTasks?.find((row) => row.nodeId === "job")?.autonomy).toBe("auto");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "joins paged Factory work with personal goals and sends revision-checked operator actions",
  () =>
    Effect.gen(function* () {
      const running = {
        id: "eng",
        title: "Build",
        threadId: "root",
        environmentId,
        updatedAt: time,
        parentId: null,
        blockedBy: [],
        unlocksIds: [],
        display: { effectivePriority: "p0", escalated: true },
        task: {
          id: "eng",
          title: "Build",
          state: "running",
          revision: 6,
          priority: "p1",
          lane: "repair",
          autonomy: "auto",
          active_agent: {
            thread_id: "root",
            environment_id: environmentId,
            turn_id: "active",
            turn_seq: 2,
            role: "execute",
          },
        },
      };
      const shipped = {
        ...running,
        id: "ship",
        threadId: null,
        environmentId: null,
        parentId: "eng",
        task: {
          ...running.task,
          id: "ship",
          state: "waiting_release",
          active_agent: null,
          wait_for: { target: "merged" },
          delivery_intent_id: "intent",
        },
      };
      const done = {
        ...shipped,
        id: "past",
        parentId: null,
        task: { ...shipped.task, id: "past", state: "done", done: { outcome: "merged" } },
        updatedAt: "2026-01-01T09:00:00.000Z",
      };
      const doneNew = {
        ...done,
        id: "past-new",
        title: "Past new",
        task: { ...done.task, id: "past-new" },
        updatedAt: "2026-01-01T10:00:00.000Z",
      };
      const triage = {
        ...running,
        id: "decide",
        threadId: null,
        environmentId: null,
        task: {
          ...running.task,
          id: "decide",
          state: "waiting_human",
          active_agent: null,
          human_question: "Resume?",
          human_options: ["go"],
          human_recommended: "go",
        },
      };
      const intake = {
        ...triage,
        id: "intake",
        task: { ...triage.task, id: "intake", state: "unstarted" },
      };
      const glance = { ...done, id: "glance", task: { ...done.task, id: "glance" } };
      const digest = {
        generated_at: time,
        window_hours: 48,
        window_start: time,
        window_end: time,
        messes_and_alerts: [],
        shipped: [],
        completed_ops: [],
        flow_efficiency: { human_pauses: { by_kind: {} } },
        glance_telemetry: { count: 1, p50_seconds: null, escalated_count: 0 },
        plain_text: "Quiet day",
      };
      const lanes = [{ lane: "repair", occupied: 1, capacity: 4, runnable: 2 }];
      const requests: { path: string; auth?: string | undefined; body: unknown }[] = [];
      let offline = false;
      let seats = ["eng"];
      let queuePinned: string[] = [];
      let lineupSize = 4;
      const url = yield* serveFactory((req, text) => {
        const path = req.method + " " + req.url;
        requests.push({ path, auth: req.headers.authorization, body: JSON.parse(text || "{}") });
        const send = HttpServerResponse.jsonUnsafe;
        switch (path) {
          case "GET /v1/graph?include_trashed=true":
            return send({
              nodes: [running],
              completedNodes: [],
              edges: [
                { from: "eng", to: "ship", kind: "blocks" },
                { from: "decide", to: "intake", kind: "blocks" },
                { from: "decide", to: "past", kind: "blocks" },
              ],
              nextCursor: "next/page",
            });
          case "GET /v1/graph?cursor=next%2Fpage&limit=500&include_trashed=true":
            return send({
              nodes: [shipped, triage, intake],
              completedNodes: [done, doneNew],
              edges: [],
              nextCursor: null,
            });
          case "GET /v1/graph?include_trashed=true&include_telemetry=true":
            return send({ nodes: [running], completedNodes: [], edges: [], nextCursor: "glances" });
          case "GET /v1/graph?cursor=glances&limit=500&include_trashed=true&include_telemetry=true":
            return send({ nodes: [], completedNodes: [done, glance], edges: [], nextCursor: null });
          case "GET /v1/digest?window_hours=48":
            return send(digest);
          case "GET /v1/board":
            if (offline) return send({}, { status: 503 });
            return send({
              needsYou: [triage.task],
              running: [running.task],
              sleeping: [],
              ready: queuePinned.includes("intake") ? [intake.task] : [],
              queuePinnedTasks: queuePinned.includes("intake") ? [intake.task] : [],
              waitingRelease: [shipped.task],
              emergencies: [
                {
                  ...running.task,
                  is_emergency: true,
                  emergency_phase: "contained",
                  incident_key: "incident",
                  alarm_state: "armed",
                  alarm_fire_at: time,
                },
              ],
              providers: [{ provider_id: "main", status: "paused", lastError: "quota" }].map(
                ({ lastError: last_error, ...rest }) => ({ ...rest, last_error }),
              ),
              founderOverrides: [
                {
                  id: "request",
                  reason: "repair",
                  status: "pending",
                  approved: false,
                  actions: [{ action: "retry" }],
                },
              ],
              turnsWarnings: [running.task],
              lineup: { task_ids: seats, queue_pinned: queuePinned, lineup_size: lineupSize },
              queue_pinned: queuePinned,
              lineup_size: lineupSize,
              lanes,
              escalated: 1,
              unlaunchableCount: 3,
            });
          case "GET /v1/ops/pipeline-health":
            return send({ report: null, updated_at: null });
          case "GET /v1/health/factory":
            if (offline) {
              return send({}, { status: 503 });
            }
            return send({
              lanes,
              unlaunchable_count: 3,
              doom_loop_warnings: ["eng"],
              auto_no_commit_over_2h: ["eng"],
            });
          case "PUT /v1/lineup":
          case "PUT /v1/roster": {
            const payload = JSON.parse(text) as {
              task_ids?: string[];
              queue_pinned?: string[];
              lineup_size?: number;
            };
            if (payload.task_ids !== undefined) seats = payload.task_ids;
            if (payload.queue_pinned !== undefined) queuePinned = payload.queue_pinned;
            if (payload.lineup_size !== undefined) lineupSize = payload.lineup_size;
            return send({ task_ids: seats, queue_pinned: queuePinned, lineup_size: lineupSize });
          }
          case "POST /v1/tasks":
            return send({ ...running.task, ...JSON.parse(text), id: "new", blocked_by: [] });
          case "POST /v1/tasks/eng/transition":
            return send({ ...running.task, state: JSON.parse(text).state });
          case "GET /v1/tasks/eng?detail=summary":
          case "GET /v1/tasks/eng?detail=full":
            return send(running.task);
          case "PATCH /v1/tasks/eng":
            return send({ ...running.task, autonomy: "human" });
          case "POST /v1/tasks/decide/reply":
          case "POST /v1/tasks/eng/dismiss-emergency":
          case "POST /v1/tasks/eng/alarm":
          case "POST /v1/providers/main":
          case "POST /v1/founder-overrides/request/resolve":
          case "POST /v1/tasks/eng/wake":
          case "POST /v1/tasks/eng/intervene":
            return send({});
          default:
            return send({}, { status: 404 });
        }
      });
      const authority = yield* Authority.make(
        new FactoryClient(url + "/", "worker"),
        environmentId,
        1,
        environmentId,
        new FactoryClient(url, "operator"),
      );
      const { ops, tools, options, writes, sql, config } = yield* setup.pipe(
        Effect.provideService(Authority.FactoryAuthority, authority),
      );
      options.peers = [
        {
          id: "personal",
          title: "Follow up",
          status: "open",
          domain: "personal",
          revision: 3,
          depends_on: ["eng"],
        },
      ];
      options.active = [
        {
          id: "a",
          domain: "factory",
          title: "Legacy slot",
          active_slot: 1,
          status: "active",
          t3_thread_id: "root",
        },
      ];
      yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json,receipt_json)
      VALUES ('root',${environmentId},'eng','lease',1,2,'auto','branch','active','{}',NULL),
      ('prior',${environmentId},'ship','prior',2,3,'auto','branch','shipped','{}','{"intent_id":"intent","stage":"enqueued"}')`;
      // Factory owns the ask on a live lease. A leftover local row is not a second request.
      yield* sql`INSERT INTO thread_alerts(thread_id,source,reason,triggered_at) VALUES('root','agent','Stale',${time})`;
      const graph = yield* ops.graph(true);
      expect(isGraph(graph)).toBe(true);
      expect(graph.nodes.map((n) => n.id).sort()).toEqual([
        "b",
        "c",
        "decide",
        "eng",
        "intake",
        "personal",
        "ship",
      ]);
      expect(graph.nodes.find((n) => n.id === "eng")).toMatchObject({
        domain: "factory",
        autonomy: "auto",
        escalated: false,
        mode: "ship",
        lane: "repair",
        attemptNum: 2,
        activeAgent: { threadId: "root", turnId: "active" },
        isEmergency: true,
        emergencyPhase: "contained",
        alarmState: "armed",
        alarmFireAt: time,
      });
      expect(graph.nodes.find((n) => n.id === "ship")).toMatchObject({
        state: "waiting_release",
        waitFor: { target: "merged" },
      });
      expect(graph.nodes.find((n) => n.id === "decide")).toMatchObject({
        state: "waiting_human",
        humanQuestion: "Resume?",
        escalated: true,
      });
      expect(graph.board).toMatchObject({
        providers: [{ providerId: "main", status: "paused", lastError: "quota" }],
        founderOverrides: [{ id: "request" }],
        emergencies: [{ id: "eng", incidentKey: "incident", emergencyPhase: "contained" }],
        turnsWarnings: [{ id: "eng" }],
      });
      expect(graph.completedNodes[0]?.deliveryStage).toBe("merged");
      expect(graph.nodes.find((n) => n.id === "b")?.domain).toBe("personal");
      expect(graph.nodes.find((n) => n.id === "eng")?.unlocksIds).toContain("personal");
      expect(graph.edges).toContainEqual({ from: "eng", to: "personal", kind: "blocks" });
      expect(graph.factoryHealth).toMatchObject({
        connected: true,
        runningCount: 1,
        queuedCount: 2,
        unlaunchableCount: 3,
        escalatedCount: 1,
        shippedCount: 1,
        doomLoopWarnings: 1,
        longAutoWarnings: 1,
        lanes: [{ lane: "repair", active: 1, cap: 4, queued: 2 }],
        items: [
          { taskId: "eng", severity: "warn" },
          { taskId: "eng", severity: "warn" },
        ],
      });
      const strip = yield* ops.strip();
      expect(isBoard(strip)).toBe(true);
      expect(strip.factoryHealth).toEqual(graph.factoryHealth);
      expect(strip.factoryBoard).toEqual({
        needsYou: ["decide"],
        running: ["eng"],
        lineup: ["eng"],
        queuePinned: [],
        lineupSize: 4,
      });
      expect(strip.gatedTasks).toMatchObject([{ nodeId: "decide", unlocksCount: 1 }]);
      expect(strip.taskLinks?.find((link) => link.nodeId === "eng")?.unlocksCount).toBe(1);
      expect(strip.board?.needsYou).toMatchObject([
        { id: "decide", autonomy: "auto", blockingDownstreamCount: 1 },
      ]);
      expect(strip.activeSlots).toMatchObject({
        used: 1,
        cap: 4,
        items: [{ id: "factory:eng", threadId: "root" }],
      });
      expect(strip.needsYou.filter((item) => item.source === "threads")).toEqual([]);
      expect(strip.board).toEqual(graph.board);
      expect(graph.nodes.find((n) => n.id === "eng")?.threadStatus).not.toBe("needs_human");
      expect((yield* ops.getTask({ environmentId, nodeId: "eng" })).node.activeAgent?.turnId).toBe(
        "active",
      );
      expect(
        (yield* ops.searchTasks({ environmentId, domain: "factory", q: "eng" })).items.map(
          (n) => n.id,
        ),
      ).toEqual(["eng"]);
      expect(
        (yield* ops.searchTasks({
          environmentId,
          domain: "factory",
          status: "done",
          q: "past",
        })).items.map((n) => n.id),
      ).toEqual(["past-new", "past"]);
      expect(requests.filter((r) => r.path === "GET /v1/ops/pipeline-health")).toHaveLength(1);
      expect(requests.filter((r) => r.path.startsWith("GET /v1/incidents"))).toHaveLength(0);
      expect(requests).toHaveLength(6);
      expect(requests.every((r) => r.auth === "Bearer worker")).toBe(true);
      const finished = (includeTelemetry?: boolean) =>
        ops
          .searchTasks({
            environmentId,
            domain: "factory",
            status: "done",
            ...(includeTelemetry === undefined ? {} : { includeTelemetry }),
          })
          .pipe(Effect.map(({ items }) => items.map((n) => n.id)));
      expect(yield* finished(true)).toEqual(["glance", "past"]);
      // A telemetry search must not leak Glances into the snapshot every other view shares.
      expect(yield* finished()).toEqual(["past-new", "past"]);
      expect(yield* finished(false)).toEqual(["past-new", "past"]);
      expect((yield* ops.graph(true)).completedNodes.map((n) => n.id)).not.toContain("glance");
      expect(yield* ops.digest(48)).toMatchObject({
        environmentId,
        windowHours: 48,
        glanceTelemetry: { count: 1, p50Seconds: null },
        plainText: "Quiet day",
      });
      const decode = Schema.decodeUnknownEffect(FactoryGraphAction);
      const change = {
        environmentId,
        action: "set_autonomy",
        taskId: "eng",
        autonomy: "human",
        expectedRevision: 6,
      };
      expect(
        yield* Effect.flip(ops.graphAction(yield* decode({ ...change, expectedRevision: 5 }))),
      ).toMatchObject({ status: 409 });
      expect(yield* ops.graphAction(yield* decode(change))).toEqual({
        environmentId,
        nodeId: "eng",
      });
      expect(requests.at(-1)).toEqual({
        path: "PATCH /v1/tasks/eng",
        auth: "Bearer operator",
        body: { expected_revision: 6, autonomy: "human" },
      });
      for (const [action, path, body] of [
        [
          { action: "reply_task", taskId: "decide", message: "after review", options: ["go"] },
          "tasks/decide/reply",
          { message: "go\nafter review", selected_option: "go" },
        ],
        [
          { action: "reply_task", taskId: "decide", message: "go", options: ["go"] },
          "tasks/decide/reply",
          { message: "go", selected_option: "go" },
        ],
        [
          { action: "reply_task", taskId: "decide", message: "custom note" },
          "tasks/decide/reply",
          { message: "custom note" },
        ],
        [
          { action: "reply_task", taskId: "decide", message: "note", options: ["a", "b"] },
          "tasks/decide/reply",
          { message: "a\nb\nnote" },
        ],
        [{ action: "dismiss_emergency", taskId: "eng" }, "tasks/eng/dismiss-emergency", {}],
        [
          { action: "dismiss_emergency", taskId: "eng", dismissed: false },
          "tasks/eng/dismiss-emergency",
          { dismissed: false },
        ],
        [
          {
            action: "alarm_action",
            taskId: "eng",
            alarmAction: "snooze",
            minutes: 15,
            reason: "mitigating",
          },
          "tasks/eng/alarm",
          { action: "snooze", minutes: 15, reason: "mitigating" },
        ],
        [
          { action: "alarm_action", taskId: "eng", alarmAction: "cancel", reason: "silenced" },
          "tasks/eng/alarm",
          { action: "cancel", reason: "silenced" },
        ],
        [
          { action: "provider_action", providerId: "main", providerAction: "pause" },
          "providers/main",
          { action: "pause" },
        ],
        [
          { action: "resolve_override", overrideId: "request", decision: "approve" },
          "founder-overrides/request/resolve",
          { decision: "approve" },
        ],
        [
          { action: "wake_task", taskId: "eng", message: "retry" },
          "tasks/eng/wake",
          { message: "retry" },
        ],
        [
          {
            action: "intervene_task",
            taskId: "eng",
            interveneAction: "reopen_turn",
            reason: "retry",
            reuse_thread: false,
          },
          "tasks/eng/intervene",
          { action: "reopen_turn", reason: "retry", reuse_thread: false },
        ],
        [
          { action: "intervene_task", taskId: "eng", interveneAction: "evict_mq", reason: "fix" },
          "tasks/eng/intervene",
          { action: "evict_mq", reason: "fix" },
        ],
      ] as const) {
        yield* ops.graphAction(yield* decode({ environmentId, ...action }));
        expect(requests.at(-1)).toEqual({
          path: "POST /v1/" + path,
          auth: "Bearer operator",
          body,
        });
      }
      yield* ops.graphAction({ action: "set_lineup", environmentId, before: ["eng"], after: [] });
      expect(requests.at(-1)).toMatchObject({ path: "PUT /v1/lineup", body: { task_ids: [] } });
      yield* ops.graphAction({
        action: "create",
        environmentId,
        domain: "factory",
        title: "New work",
        dependsOn: ["eng"],
        autoStart: false,
        starterTurn: "plan",
        waitFor: { target: "merged", afterWaitItems: ["review"] },
        repo: "org/repo",
        provenance: { source: "request" },
      });
      expect(requests.at(-1)).toMatchObject({
        path: "POST /v1/tasks",
        auth: "Bearer operator",
        body: {
          depends_on: ["eng"],
          auto_start: false,
          starter_turn: "plan",
          wait_for: { target: "merged", after_wait_items: ["review"] },
          repo: "org/repo",
          provenance: { source: "request" },
        },
      });
      expect(
        yield* Effect.flip(
          ops.graphAction({
            action: "attach_child",
            environmentId,
            nodeId: "eng",
            title: "New work",
          }),
        ),
      ).toMatchObject({ status: 400 });
      const unleased = ThreadId.make("unleased");
      yield* ops.graphAction({ environmentId, action: "park", nodeId: "eng" });
      expect(requests.at(-1)).toMatchObject({
        path: "POST /v1/tasks/eng/transition",
        body: { state: "parked" },
      });
      yield* config.updateSettings({
        factoryRoster: {
          size: 3,
          locked: ["node:old"],
          queuePinned: ["node:stale"],
          benched: [],
          emptySlots: 0,
        },
      });
      const initialRoster = (yield* tools.lineup(unleased, { action: "read" })).factoryRoster;
      expect(initialRoster.locked).toEqual([]);
      expect(initialRoster.queuePinned).toEqual([]);
      expect(initialRoster.size).toBe(4);
      expect(requests.at(-1)?.path).toBe("GET /v1/board");
      yield* Effect.flip(
        ops.graphAction({ action: "set_lineup", environmentId, before: ["eng"], after: ["ship"] }),
      );
      expect(seats).toEqual([]);
      yield* tools.lineup(unleased, { action: "add", taskId: "eng" });
      expect(requests.at(-1)).toMatchObject({
        path: "PUT /v1/lineup",
        auth: "Bearer operator",
        body: { task_ids: ["eng"] },
      });
      expect((yield* config.getSettings).factoryRoster.locked).toEqual([]);
      yield* tools.lineup(unleased, { action: "remove", taskId: "eng" });
      expect(requests.at(-1)).toMatchObject({ path: "PUT /v1/lineup", body: { task_ids: [] } });
      // Queue pins and lineup size persist in Factory Postgres, and pinned unstarted tasks surface on the strip.
      const pinned = yield* tools.lineup(unleased, { action: "pin_queue", taskId: "intake" });
      expect(requests.at(-1)).toMatchObject({
        path: "PUT /v1/roster",
        auth: "Bearer operator",
        body: { queue_pinned: ["intake"] },
      });
      expect(pinned.factoryRoster.queuePinned).toEqual(["node:intake"]);
      expect((yield* config.getSettings).factoryRoster.queuePinned).toEqual([]);
      const stripWithPin = yield* ops.strip();
      expect(stripWithPin.factoryBoard?.queuePinned).toEqual(["intake"]);
      expect(stripWithPin.readyTasks?.map((t) => t.nodeId)).toContain("intake");
      yield* Effect.flip(
        ops.graphAction({
          action: "set_lineup",
          environmentId,
          before: [],
          after: [],
          queuePinnedBefore: ["stale"],
          queuePinnedAfter: ["ship"],
        }),
      );
      yield* ops.graphAction({
        action: "set_lineup",
        environmentId,
        before: [],
        after: [],
        queuePinnedBefore: ["intake"],
        queuePinnedAfter: ["ship", "intake"],
      });
      expect(requests.at(-1)).toMatchObject({
        path: "PUT /v1/roster",
        body: { queue_pinned: ["ship", "intake"] },
      });
      yield* tools.lineup(unleased, { action: "unpin_queue", taskId: "ship" });
      expect(requests.at(-1)).toMatchObject({
        path: "PUT /v1/roster",
        body: { queue_pinned: ["intake"] },
      });
      yield* tools.lineup(unleased, { action: "unpin_queue", taskId: "intake" });
      expect(requests.at(-1)).toMatchObject({
        path: "PUT /v1/roster",
        body: { queue_pinned: [] },
      });
      yield* Effect.forEach(
        ["eng", "ship"],
        (taskId) => tools.lineup(unleased, { action: "add", taskId }),
        { concurrency: 2, discard: true },
      );
      expect(seats.toSorted()).toEqual(["eng", "ship"]);
      const replaced = yield* tools.lineup(unleased, {
        action: "replace",
        removeTaskId: "eng",
        addTaskId: "past",
      });
      expect(replaced.factoryRoster.locked).toEqual(seats.map((id) => "node:" + id));
      expect(seats.toSorted()).toEqual(["past", "ship"]);
      const resized = yield* tools.lineup(unleased, { action: "resize", size: 1 });
      expect(requests.at(-1)).toMatchObject({
        path: "PUT /v1/roster",
        body: { task_ids: seats, lineup_size: 1 },
      });
      expect(resized.factoryRoster.size).toBe(1);
      expect(seats).toHaveLength(1);
      const resizedAction = yield* ops.graphAction({
        action: "set_lineup",
        environmentId,
        before: seats,
        after: seats,
        size: 6,
      });
      expect(resizedAction).toEqual({
        environmentId,
        nodeId: null,
        lineup: {
          lineup: seats,
          queuePinned: [],
          lineupSize: 6,
        },
      });
      expect(requests.at(-1)).toMatchObject({
        path: "PUT /v1/roster",
        body: { lineup_size: 6 },
      });
      expect(lineupSize).toBe(6);
      for (const [action, state] of [
        ["promote", "ready"],
        ["park", "parked"],
        ["unpark", "unstarted"],
        ["done", "done"],
      ] as const) {
        yield* ops.graphAction({ action, environmentId, nodeId: "eng" });
        expect(requests.at(-1)).toMatchObject({
          path: "POST /v1/tasks/eng/transition",
          body: { state, expected_revision: 6 },
        });
      }
      expect(
        yield* Effect.flip(
          ops.graphAction({
            action: "set_domain",
            environmentId,
            nodeId: "personal",
            domain: "factory",
            expectedRevision: 3,
          }),
        ),
      ).toMatchObject({ status: 400 });
      expect(writes).toEqual([]);
      yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json=json_set(payload_json,'$.settledOverride','settled') WHERE thread_id='root'`;
      options.peers.push({
        id: "incident",
        kind: "incident",
        domain: "factory",
        title: "Repair",
        status: "open",
      });
      offline = true;
      yield* Effect.flip(tools.lineup(unleased, { action: "read" }));
      yield* Effect.flip(tools.lineup(unleased, { action: "remove", taskId: seats[0]! }));
      expect(seats).toHaveLength(1);
      const partial = yield* ops.graph(true);
      expect(partial.factoryHealth).toMatchObject({
        connected: false,
        items: [{ severity: "critical" }],
      });
      expect(partial.nodes.some((n) => n.kind === "incident")).toBe(true);
      expect(partial.nodes.find((n) => n.id === "eng")).toMatchObject({
        threadStatus: "settled",
        escalated: false,
      });
      offline = false;
      yield* TestClock.adjust("16 seconds");
      expect((yield* ops.strip()).factoryHealth?.escalatedCount).toBe(1);
      expect((yield* ops.strip()).factoryBoard?.needsYou).toEqual(["decide"]);
      Object.assign(triage, { threadId: "root", environmentId });
      yield* TestClock.adjust("16 seconds");
      const stripItem = (yield* ops.strip()).needsYou.find((item) => item.id === "factory:decide")!;
      expect(stripItem).toBeDefined();
      yield* ops.action({
        environmentId,
        id: stripItem.id,
        threadId: stripItem.threadId,
        revision: stripItem.revision,
        optionId: "go",
        note: "approved",
      });
      expect(requests.at(-1)).toEqual({
        path: "POST /v1/tasks/decide/reply",
        auth: "Bearer operator",
        body: { message: "go\napproved", selected_option: "go" },
      });
      yield* ops.action({
        environmentId,
        id: stripItem.id,
        threadId: stripItem.threadId,
        revision: stripItem.revision,
        optionId: "go",
      });
      expect(requests.at(-1)).toEqual({
        path: "POST /v1/tasks/decide/reply",
        auth: "Bearer operator",
        body: { message: "go", selected_option: "go" },
      });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("gives only the slotted unleased chat permanent founder override", () =>
  Effect.gen(function* () {
    const calls: { path: string; body: unknown }[] = [];
    const url = yield* serveFactory((req, text) => {
      const body = JSON.parse(text || "{}");
      calls.push({ path: req.url, body });
      const send = HttpServerResponse.jsonUnsafe;
      if (req.url.includes("/environments/") && req.url.endsWith("/reconcile"))
        return send({ draining: false, ownership_uncertain: false, leases: [] });
      if (req.url.includes("/leases/") && req.url.endsWith("/validate"))
        return send({
          ownership: "owned",
          lease_expires_at: "2099-01-01T00:00:00.000Z",
        });
      if (req.url.endsWith("/founder-overrides"))
        return send({
          id: "override",
          status: "approved",
          approved: true,
          reason: body.reason,
          actions: body.actions,
        });
      return send({}, { status: 404 });
    });
    const factory = yield* Authority.make(
      new FactoryClient(url, "worker"),
      environmentId,
      1,
      environmentId,
      new FactoryClient(url, "operator"),
    );
    yield* factory.reconcile();
    const { tools, config, sql } = yield* setup.pipe(
      Effect.provideService(Authority.FactoryAuthority, factory),
    );
    const { threadId: manager } = yield* thread("manager", false);
    const normalThread = ThreadId.make("normal");
    const { threadId: leasedThread } = yield* thread("leased", false);
    const actions = [{ action: "cleanup" }];
    yield* config.updateSettings({ factoryManagerThread: { environmentId, threadId: manager } });
    const approved = yield* tools.founderOverride(manager, {
      reason: "cleanup",
      actions,
      approved: true,
    });
    expect(approved).toMatchObject({ id: "override", approved: true });

    yield* thread(normalThread, false);
    const approve = tools.founderOverride(normalThread, {
      reason: "cleanup",
      actions,
      approved: true,
    });
    const confirmation =
      "Approve Factory override " + digest(normalThread, "cleanup", actions).slice(0, 16);
    const required = `Show the operator the actions and request this exact confirmation in chat: ${confirmation}`;
    expect((yield* Effect.flip(approve)).message).toBe(required);
    yield* config.updateSettings({
      factoryManagerThread: { environmentId: EnvironmentId.make("other"), threadId: normalThread },
    });
    yield* projectMessage(normalThread, "wrong", confirmation + " extra");
    expect((yield* Effect.flip(approve)).message).toBe(required);
    yield* projectMessage(normalThread, "exact", confirmation);
    expect(yield* approve).toMatchObject({ approved: true });

    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES (${leasedThread},${environmentId},'task','lease',1,1,'auto','branch','active','{}')`;
    yield* config.updateSettings({
      factoryManagerThread: { environmentId, threadId: leasedThread },
    });
    const leased = yield* Effect.flip(
      tools.founderOverride(leasedThread, { reason: "cleanup", actions, approved: true }),
    );
    expect(leased.message).toBe("Leased turns cannot approve overrides.");
    expect(calls.filter(({ path }) => path.endsWith("/founder-overrides"))).toHaveLength(2);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "invalidates an in-flight pre-mutation snapshot so post-mutation strip reads fresh lineup",
  () =>
    Effect.gen(function* () {
      let lineup = ["eng"];
      let lineupSize = 4;
      let boardReads = 0;
      const firstBoardStarted = yield* Deferred.make<void>();
      const releaseFirstBoard = yield* Deferred.make<void>();
      const send = HttpServerResponse.jsonUnsafe;
      const baseTask = (id: string) => ({
        id,
        title: id,
        state: "ready",
        autonomy: "human",
        lane: "product",
        priority: "p1",
        revision: 1,
        auto_start: false,
        turns_total: 0,
        turns_warning: false,
        non_merge_streak: 0,
        is_emergency: false,
        alarm_state: "none",
        blocked_by: [],
        updated_at: "2026-12-22T00:00:00.000Z",
      });
      const server = Context.get(
        yield* Layer.build(NodeHttpServer.layerTest),
        HttpServer.HttpServer,
      );
      yield* server.serve(
        Effect.gen(function* () {
          const req = yield* HttpServerRequest.HttpServerRequest;
          const text = yield* req.text;
          const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
          if (req.method === "GET" && req.url === "/v1/board") {
            boardReads += 1;
            const snapshotLineup = [...lineup];
            const snapshotSize = lineupSize;
            const response = send({
              emergencies: [],
              needsYou: [],
              running: [],
              sleeping: [],
              waitingRelease: [],
              ready: [baseTask("eng")],
              turnsWarnings: [],
              providers: [],
              founderOverrides: [],
              lanes: [],
              lineup: {
                task_ids: snapshotLineup,
                queue_pinned: [],
                lineup_size: snapshotSize,
                history: [],
              },
            });
            if (boardReads === 1) {
              yield* Deferred.succeed(firstBoardStarted, undefined);
              yield* Deferred.await(releaseFirstBoard);
            }
            return response;
          }
          if (req.method === "GET" && req.url.startsWith("/v1/graph")) {
            return send({ nodes: [], completedNodes: [], edges: [] });
          }
          if (req.method === "GET" && req.url === "/v1/health/factory") {
            return send({
              unlaunchable_count: 0,
              doom_loop_warnings: [],
              auto_no_commit_over_2h: [],
              lanes: [],
            });
          }
          if (req.method === "PUT" && req.url === "/v1/roster") {
            if (Array.isArray(body.task_ids)) lineup = body.task_ids as string[];
            if (typeof body.lineup_size === "number") lineupSize = body.lineup_size;
            return send({ task_ids: lineup, queue_pinned: [], lineup_size: lineupSize });
          }
          if (req.url.includes("/environments/") && req.url.endsWith("/reconcile"))
            return send({ draining: false, ownership_uncertain: false, leases: [] });
          return send({}, { status: 404 });
        }),
      );
      if (!NetAddress.isInetAddress(server.address)) return yield* Effect.die("No HTTP listener");
      const url = "http://127.0.0.1:" + server.address.port;
      const factory = yield* Authority.make(
        new FactoryClient(url, "worker"),
        environmentId,
        1,
        environmentId,
        new FactoryClient(url, "operator"),
      );
      yield* factory.reconcile();
      const { ops } = yield* setup.pipe(Effect.provideService(Authority.FactoryAuthority, factory));

      // Start an ops.strip() poll BEFORE set_lineup; hold its /v1/board read open.
      const staleStripFiber = yield* Effect.forkChild(ops.strip());
      yield* Deferred.await(firstBoardStarted);

      // Run set_lineup (4 -> 5) while the stale strip is still in flight.
      const receipt = yield* ops.graphAction({
        action: "set_lineup",
        environmentId,
        before: ["eng"],
        after: ["eng"],
        size: 5,
      });
      expect(receipt).toEqual({
        environmentId,
        nodeId: null,
        lineup: { lineup: ["eng"], queuePinned: [], lineupSize: 5 },
      });

      // Release the pre-mutation /v1/board read so the old strip completes AFTER set_lineup.
      yield* Deferred.succeed(releaseFirstBoard, undefined);
      const staleStrip = yield* Fiber.join(staleStripFiber);
      expect(staleStrip.factoryBoard?.lineupSize).toBe(4);

      // The next strip MUST NOT receive the stale cached snapshot — it must read the new lineup size 5!
      const freshStrip = yield* ops.strip();
      expect(freshStrip.factoryBoard?.lineupSize).toBe(5);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "projects unified incident feeds and single-incident lookups from Factory /v1/incidents",
  () =>
    Effect.gen(function* () {
      const decodeFeed = Schema.decodeUnknownEffect(UnifiedIncidentFeed);
      const wireFeed = {
        server_time: "2026-12-25T07:15:00Z",
        production: {
          status: "stalled",
          observed_at: "2026-12-25T07:14:50Z",
          source: "health-poller",
          running_vms: 0,
          queued_jobs: 572,
          oldest_queue_wait_seconds: 380,
          stalled_regions: ["us-east-1"],
          slow_queries: [
            { name: "claim_next_job", region: "us-east-1", duration_seconds: 21.5, count: 4 },
          ],
          replicas: [
            { name: "prod-leader", role: "leader", version: "v1.9.2", ready: true },
            { name: "prod-standby", role: "standby", version: "v1.9.1", ready: true },
          ],
          stale: false,
          converged: false,
        },
        incidents: [
          {
            id: "task-lead-1",
            title: "Regional job pickup stall",
            incident_key: "platform:pickup:us-east-1",
            generation: 2,
            platform: true,
            status: "stalled",
            stage: "patching",
            opened_at: "2026-12-25T07:09:00Z",
            started_at: "2026-12-25T07:09:00Z",
            contained_at: null,
            recovered_at: null,
            downtime_seconds: 360,
            alarm_state: "firing",
            ring_at: "2026-12-25T07:14:00Z",
            emergency_dismissed_at: null,
            regions: ["us-east-1"],
            alert_count: 31,
            affected_customers: [
              {
                customer: "Sample Org",
                status: "stalled",
                alert_count: 14,
                first_seen_at: "2026-12-25T07:09:00Z",
                last_seen_at: "2026-12-25T07:14:50Z",
                detectors: [
                  {
                    detector: "pickup",
                    region: "us-east-1",
                    status: "stalled",
                    alert_count: 14,
                    first_seen_at: "2026-12-25T07:09:00Z",
                    last_seen_at: "2026-12-25T07:14:50Z",
                  },
                ],
              },
            ],
            coordination: {
              commander: {
                task_id: "task-lead-1",
                title: "Regional job pickup stall",
                state: "running",
                active: true,
                role: "emergency",
                turn_id: "turn-1",
                thread_id: "thread-cmd",
                environment_id: environmentId,
                model: { provider: "codex", model: "gpt-6.3-astra", service_tier: "priority" },
                started_at: "2026-12-25T07:09:05Z",
                ended_at: null,
              },
              supporting: [
                {
                  task_id: "task-absorbed-1",
                  title: "Timeout spike",
                  state: "done",
                  active: false,
                  role: "emergency",
                  thread_id: "thread-abs",
                  environment_id: environmentId,
                  model: null,
                  started_at: "2026-12-25T07:10:00Z",
                  ended_at: "2026-12-25T07:10:40Z",
                },
              ],
              fixes: [
                {
                  task_id: "task-fix-1",
                  title: "Add composite index for job pickup",
                  state: "running",
                  active: true,
                  role: "execute",
                  thread_id: "thread-fix",
                  environment_id: environmentId,
                  model: { provider: "codex", model: "gpt-6.3-astra", service_tier: "priority" },
                  started_at: "2026-12-25T07:11:00Z",
                  ended_at: null,
                  repo: "example/ci-base",
                  stage: "patching",
                  sev1_fast_path: true,
                  review: "post_hoc",
                  delivery: {
                    phase: "ci_checks",
                    pr_number: 748,
                    pr_url: "https://github.com/example/ci-base/pull/748",
                  },
                  audit: null,
                },
              ],
              active_fix_task_id: "task-fix-1",
              edges: [
                { from: "task-absorbed-1", to: "task-lead-1", kind: "absorbed_into" },
                { from: "task-lead-1", to: "task-fix-1", kind: "repaired_by" },
              ],
            },
          },
        ],
      };
      const seenUrls: string[] = [];
      const server = Context.get(
        yield* Layer.build(NodeHttpServer.layerTest),
        HttpServer.HttpServer,
      );
      yield* server.serve(
        Effect.gen(function* () {
          const req = yield* HttpServerRequest.HttpServerRequest;
          seenUrls.push(`${req.method} ${req.url}`);
          if (req.url.includes("/environments/") && req.url.endsWith("/reconcile"))
            return HttpServerResponse.jsonUnsafe({
              draining: false,
              ownership_uncertain: false,
              leases: [],
            });
          if (req.url.startsWith("/v1/incidents")) return HttpServerResponse.jsonUnsafe(wireFeed);
          return HttpServerResponse.jsonUnsafe({}, { status: 404 });
        }),
      );
      if (!NetAddress.isInetAddress(server.address)) return yield* Effect.die("No HTTP listener");
      const url = "http://127.0.0.1:" + server.address.port;
      const factory = yield* Authority.make(
        new FactoryClient(url, "worker"),
        environmentId,
        1,
        environmentId,
        new FactoryClient(url, "operator"),
      );
      yield* factory.reconcile();
      const { ops } = yield* setup.pipe(Effect.provideService(Authority.FactoryAuthority, factory));

      const feed = yield* ops.incidents({ recentHours: 24, limit: 20 });
      const decoded = yield* decodeFeed(feed);
      expect(decoded.production.runningVms).toBe(0);
      expect(decoded.production.converged).toBe(false);
      expect(decoded.incidents).toHaveLength(1);
      expect(decoded.incidents[0]?.coordination.activeFixTaskId).toBe("task-fix-1");

      // The graph is down here, so the known incident chats stay protected but the set is partial.
      const protection = yield* ops.protectedThreads();
      expect(protection.complete).toBe(false);
      expect([...protection.threadIds]).toEqual(
        expect.arrayContaining(["thread-cmd", "thread-abs", "thread-fix"]),
      );
      expect(decoded.incidents[0]?.coordination.fixes[0]?.delivery?.prNumber).toBe(748);

      const single = yield* ops.incident("task-absorbed-1");
      expect(single.incidents[0]?.id).toBe("task-lead-1");
      expect(seenUrls).toContain("GET /v1/incidents?recent_hours=24&limit=20");
      expect(seenUrls).toContain("GET /v1/incidents/task-absorbed-1");

      // Generation-fenced alarm action rejects stale generations with 409 before hitting Pager.
      const staleAlarm = yield* Effect.flip(
        ops.graphAction({
          environmentId,
          action: "alarm_action",
          taskId: "task-lead-1",
          alarmAction: "cancel",
          expectedGeneration: 1,
        }),
      );
      expect(staleAlarm).toMatchObject({ status: 409 });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("caches incidents/digest reads and bounds initial completed graph nodes", () =>
  Effect.gen(function* () {
    let incidentCalls = 0;
    let incidentsDown = false;
    let emergencies: object[] = [];
    let lookupStatus = 503;
    let digestCalls = 0;
    const completedNodes = Array.from({ length: 65 }, (_, index) => {
      const id = `done-${String(index + 1).padStart(3, "0")}`;
      const stamp = `2026-04-16T${String(10 + Math.floor(index / 60)).padStart(2, "0")}:${String(index % 60).padStart(2, "0")}:00.000Z`;
      return {
        id,
        title: `Done task ${index + 1}`,
        updatedAt: stamp,
        blockedBy: [],
        unlocksIds: [],
        display: {
          effectivePriority: "p2",
          blocked: false,
          runnable: false,
          unlaunchable: false,
          escalated: false,
        },
        task: {
          id,
          title: `Done task ${index + 1}`,
          state: "done",
          priority: "p2",
          autonomy: "auto",
          revision: 1,
          updated_at: stamp,
          done_at: stamp,
          ...(index === 0
            ? {
                turns_total: 5,
                turns: [
                  {
                    id: "t-old-1",
                    task_id: id,
                    turn_seq: 1,
                    role: "execute",
                    brief: "Old turn",
                    thread_id: "thread-old-historical",
                    environment_id: environmentId,
                    reuse_thread: false,
                    state: "completed",
                    ending: "done",
                  },
                ],
              }
            : {}),
        },
      };
    });
    const openNodes = [
      {
        id: "blocker-1",
        title: "Blocker",
        updatedAt: time,
        blockedBy: [],
        unlocksIds: ["blocked-1"],
        display: {
          effectivePriority: "p1",
          blocked: false,
          runnable: true,
          unlaunchable: false,
          escalated: false,
        },
        task: {
          id: "blocker-1",
          title: "Blocker",
          state: "ready",
          priority: "p1",
          autonomy: "auto",
          revision: 1,
          updated_at: time,
        },
      },
      {
        id: "blocked-1",
        title: "Blocked",
        updatedAt: time,
        blockedBy: ["blocker-1"],
        unlocksIds: [],
        display: {
          effectivePriority: "p1",
          blocked: true,
          runnable: false,
          unlaunchable: false,
          escalated: false,
        },
        task: {
          id: "blocked-1",
          title: "Blocked",
          state: "ready",
          priority: "p1",
          autonomy: "auto",
          revision: 1,
          updated_at: time,
        },
      },
    ];
    const server = Context.get(yield* Layer.build(NodeHttpServer.layerTest), HttpServer.HttpServer);
    yield* server.serve(
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        if (request.url === "/v1/incidents/unlisted-emergency")
          return HttpServerResponse.jsonUnsafe({}, { status: lookupStatus });
        if (request.url.startsWith("/v1/incidents")) {
          incidentCalls += 1;
          if (incidentsDown) return HttpServerResponse.jsonUnsafe({}, { status: 503 });
          return HttpServerResponse.jsonUnsafe({
            server_time: time,
            production: {
              status: "healthy",
              observed_at: time,
              running_vms: 5,
              queued_jobs: 0,
              oldest_queue_wait_seconds: 0,
              stalled_regions: [],
              slow_queries: [],
              replicas: [],
              stale: false,
              converged: true,
            },
            incidents: [],
          });
        }
        if (request.url.startsWith("/v1/digest")) {
          digestCalls += 1;
          return HttpServerResponse.jsonUnsafe({
            generated_at: time,
            window_hours: 24,
            window_start: time,
            window_end: time,
            messes_and_alerts: [],
            shipped: [],
            completed_ops: [],
            flow_efficiency: {
              active_seconds: 0,
              necessary_human_wait_seconds: 0,
              avoidable_human_wait_seconds: 0,
              other_wait_seconds: 0,
              total_tracked_seconds: 0,
              active_pct: 0,
              necessary_human_wait_pct: 0,
              avoidable_human_wait_pct: 0,
              other_wait_pct: 0,
              human_pauses: { necessary: 0, avoidable: 0, by_kind: {} },
            },
            glance_telemetry: { count: 0, p50_seconds: null, escalated_count: 0 },
            plain_text: "",
          });
        }
        if (request.url.startsWith("/v1/graph")) {
          return HttpServerResponse.jsonUnsafe({
            nodes: openNodes,
            completedNodes,
            edges: [{ from: "blocker-1", to: "blocked-1", kind: "blocks" }],
            nextCursor: null,
            updatedAt: time,
          });
        }
        if (request.url.startsWith("/v1/tasks/blocked-1")) {
          return HttpServerResponse.jsonUnsafe(openNodes[1]!.task);
        }
        if (request.url === "/v1/board") {
          return HttpServerResponse.jsonUnsafe({
            tasks: [],
            emergencies,
            needsYou: [],
            running: [],
            sleeping: [],
            waitingRelease: [],
            ready: [],
            turnsWarnings: [],
            lineup: { task_ids: [], history: [] },
            lanes: [],
            factoryRunning: [],
            autoQueued: 0,
            escalated: 0,
            unlaunchableCount: 0,
          });
        }
        if (request.url === "/v1/health/factory") {
          return HttpServerResponse.jsonUnsafe({ ok: true, lanes: [] });
        }
        if (request.url.includes("/reconcile")) {
          return HttpServerResponse.jsonUnsafe({
            draining: false,
            ownership_uncertain: false,
            leases: [],
          });
        }
        return HttpServerResponse.jsonUnsafe({}, { status: 404 });
      }),
    );
    if (!NetAddress.isInetAddress(server.address)) return yield* Effect.die("No HTTP listener");
    const url = "http://127.0.0.1:" + server.address.port;
    const factory = yield* Authority.make(
      new FactoryClient(url, "worker"),
      environmentId,
      1,
      environmentId,
      new FactoryClient(url, "operator"),
    );
    yield* factory.reconcile();
    const { ops, options } = yield* setup.pipe(
      Effect.provideService(Authority.FactoryAuthority, factory),
    );

    yield* ops.incidents({ recentHours: 24, limit: 20 });
    yield* ops.incidents({ recentHours: 24, limit: 20 });
    expect(incidentCalls).toBe(1);

    yield* ops.digest(24);
    yield* ops.digest(24);
    expect(digestCalls).toBe(1);

    const strip = yield* ops.strip();
    expect(strip.incidentFeed?.production.status).toBe("healthy");
    expect(incidentCalls).toBe(1);

    const graph = yield* ops.graph(true);
    expect(graph.completedNodes).toHaveLength(50);
    expect(graph.completedTotal).toBe(65);
    expect(graph.completedCursor).toBe("local:50");
    const nextPage = yield* ops.searchTasks({
      environmentId,
      status: "done",
      ...(graph.completedCursor ? { cursor: graph.completedCursor } : {}),
    });
    expect(nextPage.items).toHaveLength(15);
    expect(nextPage.items.some((item) => item.id === "done-001")).toBe(true);
    expect(
      strip.taskLinks?.some(
        (link) => link.threadId === "thread-old-historical" && link.nodeId === "done-001",
      ),
    ).toBe(true);

    const detail = yield* ops.getTask({ environmentId, nodeId: "blocked-1" });
    expect(detail.node.blockedBy).toEqual(["blocker-1"]);
    expect(detail.edges).toEqual([{ from: "blocker-1", to: "blocked-1", kind: "blocks" }]);

    const sql = yield* SqlClient.SqlClient;
    for (const [threadId, taskId, state] of [
      ["turn-of-open-task", "blocked-1", "stopped"],
      ["turn-of-done-task", "done-001", "stopped"],
      ["turn-in-progress", "unlisted", "active"],
    ])
      yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
        VALUES(${threadId},${environmentId},${taskId},${threadId},1,1,'auto','main',${state},'{}')`;
    // Nothing warmed these caches, so protection has to read the incidents itself.
    yield* ops.clear;
    incidentCalls = 0;
    const protection = yield* ops.protectedThreads();
    expect(protection.complete).toBe(true);
    expect(incidentCalls).toBe(1);
    expect(yield* ops.hasLiveLease(ThreadId.make("turn-in-progress"))).toBe(true);
    expect(yield* ops.hasLiveLease(ThreadId.make("turn-of-open-task"))).toBe(false);
    expect([...protection.threadIds]).toEqual(
      expect.arrayContaining(["turn-in-progress", "turn-of-open-task"]),
    );
    expect(protection.threadIds).not.toContain("turn-of-done-task");
    expect(protection.threadIds).not.toContain("thread-old-historical");

    // An outage past the cache lifetime still serves the last feed, marked as no longer live.
    incidentsDown = true;
    yield* TestClock.adjust("20 seconds");
    for (const feed of [
      yield* ops.incidents({ recentHours: 24, limit: 20 }),
      yield* ops.incidents({ recentHours: 24, limit: 20 }),
      (yield* ops.strip()).incidentFeed,
    ])
      expect(feed?.production).toMatchObject({ status: "healthy", stale: true });
    expect(incidentCalls).toBe(2);

    // Any source that may be hiding an incident chat makes the protected set incomplete.
    const isComplete = ops.protectedThreads().pipe(Effect.map(({ complete }) => complete));
    expect(yield* isComplete).toBe(false);
    incidentsDown = false;
    yield* TestClock.adjust("61 seconds");
    expect(yield* isComplete).toBe(true);
    emergencies = [{ ...openNodes[0]!.task, id: "unlisted-emergency", is_emergency: true }];
    yield* TestClock.adjust("20 seconds");
    expect(yield* isComplete).toBe(false);
    lookupStatus = 404;
    expect(yield* isComplete).toBe(true);
    options.pagerExit = 1;
    yield* TestClock.adjust("31 seconds");
    expect(yield* isComplete).toBe(false);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
