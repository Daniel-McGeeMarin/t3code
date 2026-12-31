import { expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { FactoryBoard, FactoryDigest } from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as SqlClient from "effect/sql/SqlClient";

import { type API, type Board, FactoryClient, type Task } from "./FactoryClient.ts";
import { projectBoard, withFactory } from "./BoardProjection.ts";
import { serveFactory, thread } from "./factory.testkit.ts";
import * as FactoryProjection from "./FactoryProjection.ts";
import * as Sqlite from "../persistence/Sqlite.ts";

const time = "2026-01-01T00:00:00.000Z";

const task = (id: string, source_kind: string): Task => ({
  id,
  source_kind,
  created_by: "operator",
  source_key: id + "-source",
  title: id,
  lane: "product",
  state: "ready",
  revision: 1,
  priority: "p2",
  autonomy: "human",
  blocked_by: [],
  updated_at: time,
  auto_start: false,
  starter_turn: null,
  turns_total: 0,
  non_merge_streak: 0,
  is_emergency: false,
  alarm_state: "none",
});
const node = FactoryProjection.detail;
const isBoard = Schema.is(FactoryBoard);
const isDigest = Schema.is(FactoryDigest);
it("projects active agents and full turn details including the exact bookmark", () => {
  const value: Task = {
    ...task("a", "t3.thread:previous"),
    state: "running",
    active_agent: {
      turn_id: "one",
      thread_id: "new",
      thread_bookmark_msg_id: "active-bookmark",
      environment_id: "env",
      turn_seq: 1,
      role: "execute",
    },
    turns: [
      {
        id: "one",
        task_id: "a",
        role: "execute",
        turn_seq: 1,
        state: "active",
        reuse_thread: true,
        reuse_thread_role: "builder",
        thread_bookmark_msg_id: "here",
        started_at: time,
      },
    ],
    wait_for: {
      target: "dev_live",
      after_wait_items: ["verify"],
      after_wait_role: "rollout",
      deadline_hours: 4,
    },
  };
  const detail = node(value);
  expect(detail).toMatchObject({ threadId: "new", environmentId: "env" });
  expect(FactoryProjection.fields(detail, "ship")).toMatchObject({
    activeAgent: {
      threadId: "new",
      environmentId: "env",
      turnId: "one",
      threadBookmarkMsgId: "active-bookmark",
    },
    turns: [
      {
        threadBookmarkMsgId: "here",
        reuseThread: true,
        reuseThreadRole: "builder",
        startedAt: time,
      },
    ],
    waitFor: {
      target: "dev_live",
      afterWaitItems: ["verify"],
      afterWaitRole: "rollout",
      deadlineHours: 4,
    },
  });
  const waiting = node({
    ...value,
    state: "waiting_release",
    wait_for: { kind: "tasks", task_ids: ["first", "second"] },
  });
  expect(FactoryProjection.fields(waiting, "ship")).toMatchObject({
    waitOnTasks: ["first", "second"],
    waitFor: null,
  });
  expect(node(task("legacy", "t3.thread:env"))).toMatchObject({
    threadId: "legacy-source",
    environmentId: "env",
  });
});

it("projects structured delivery phases, pause reasons, and failed checks with null fallback", () => {
  const paused = node({
    ...task("ship", "manual"),
    state: "waiting_release",
    delivery_stage: "merged",
    wait_for: { target: "prod_live" },
    delivery: {
      phase: "release_paused",
      pr_number: 42,
      pr_url: "https://github.com/GraphideHQ/graphide-ci-base/pull/42",
      stage_entered_at: time,
      dev_live_at: "2026-01-01T00:05:00.000Z",
      release_pause_reason: "Canary rollback hold",
      failed_checks: [
        { name: "kvm-gate", conclusion: "failure", details_url: "https://example.com/check/1" },
      ],
    },
  });
  const projected = FactoryProjection.fields(paused, "ship");
  expect(projected.delivery).toEqual({
    phase: "release_paused",
    prNumber: 42,
    prUrl: "https://github.com/GraphideHQ/graphide-ci-base/pull/42",
    stageEnteredAt: time,
    devLiveAt: "2026-01-01T00:05:00.000Z",
    releasePauseReason: "Canary rollback hold",
    failedChecks: [
      { name: "kvm-gate", conclusion: "failure", detailsUrl: "https://example.com/check/1" },
    ],
  });
  expect(projected.factoryTask).toMatchObject({
    prNumber: 42,
    prUrl: "https://github.com/GraphideHQ/graphide-ci-base/pull/42",
    delivery: projected.delivery,
  });

  const legacy = FactoryProjection.fields(node(task("legacy-ship", "manual")), "ship");
  expect(legacy.delivery).toBeNull();
  expect(legacy.factoryTask?.delivery).toBeNull();
});

it("projects typed pauses and derives mess reports for servers that do not list them", () => {
  const mess: Task = {
    ...task("mess", "manual"),
    state: "waiting_human",
    execution_grant: "autonomous_to_done",
    pause_kind: "mess_report",
    mess_summary: "Migration half applied",
    what_broke: "Migration half applied",
    blast_radius: "acme/repo writes",
  };
  const plan: Task = {
    ...task("plan", "manual"),
    state: "waiting_human",
    pause_kind: "plan_approval",
  };
  const board = (messReports?: Task[]) =>
    FactoryProjection.boardView({
      needsYou: [mess, plan],
      ...(messReports ? { messReports } : {}),
    } as unknown as Board);

  const derived = board();
  expect(isBoard(derived)).toBe(true);
  expect(derived.messReports).toMatchObject([
    {
      id: "mess",
      executionGrant: "autonomous_to_done",
      pauseKind: "mess_report",
      messSummary: "Migration half applied",
      whatBroke: "Migration half applied",
      blastRadius: "acme/repo writes",
    },
  ]);
  expect(board([]).messReports).toEqual([]);
  expect(FactoryProjection.fields(node(task("calm", "manual")), "ship")).toMatchObject({
    pauseKind: null,
    whatBroke: null,
  });
});

it("projects the digest onto its wire contract", () => {
  const shared = { repo: "acme/repo", thread_id: null, pr_number: null, pr_url: null };
  const wire: API["DigestResponse"] = {
    generated_at: time,
    window_hours: 24,
    window_start: time,
    window_end: time,
    messes_and_alerts: [
      {
        ...shared,
        kind: "release_rollback",
        task_id: null,
        title: "Rolled back",
        pause_kind: null,
        what_broke: "Release rolled back",
        mess_summary: null,
        blast_radius: null,
        occurred_at: time,
      },
    ],
    shipped: [
      {
        ...shared,
        task_id: "ship",
        title: "Ship",
        lane: "product",
        priority: "p1",
        done_outcome: "merged",
        merged_sha: "abc",
        pr_number: 7,
        pr_url: "https://example.com/pr/7",
        thread_id: "thread",
        done_at: time,
        turns_total: 3,
        review_rounds: 1,
      },
    ],
    completed_ops: [
      {
        task_id: "op",
        title: "Op",
        repo: null,
        lane: null,
        priority: "p2",
        // Factory finishes work with outcomes that task snapshots cannot name.
        done_outcome: "self_recovered",
        done_reason: "Recovered",
        thread_id: null,
        done_at: time,
        turns_total: 1,
      },
    ],
    flow_efficiency: {
      active_seconds: 60,
      necessary_human_wait_seconds: 20,
      avoidable_human_wait_seconds: 10,
      other_wait_seconds: 10,
      total_tracked_seconds: 100,
      active_pct: 60,
      necessary_human_wait_pct: 20,
      avoidable_human_wait_pct: 10,
      other_wait_pct: 10,
      human_pauses: {
        necessary: 2,
        avoidable: 1,
        by_kind: {
          mess_report: 1,
          requested_checkin: 1,
          plan_approval: 1,
          customer_cost: 0,
          founder_gate: 0,
          blocked_external: 0,
          untyped_legacy: 0,
        },
      },
    },
    glance_telemetry: { count: 4, p50_seconds: 12.5, escalated_count: 1 },
    plain_text: "Factory digest",
  };
  const digest = FactoryProjection.projectDigest(wire, EnvironmentId.make("env"));
  expect(isDigest(digest)).toBe(true);
  expect(digest).toMatchObject({
    environmentId: "env",
    messesAndAlerts: [{ kind: "release_rollback", taskId: null, whatBroke: "Release rolled back" }],
    shipped: [{ taskId: "ship", mergedSha: "abc", prNumber: 7, threadId: "thread" }],
    completedOps: [{ taskId: "op", doneOutcome: "self_recovered", doneReason: "Recovered" }],
    flowEfficiency: {
      necessaryHumanWaitSeconds: 20,
      avoidableHumanWaitPct: 10,
      humanPauses: { necessary: 2, byKind: { plan_approval: 1 } },
    },
    glanceTelemetry: { p50Seconds: 12.5, escalatedCount: 1 },
  });
});

it.effect("joins sparse board gates with graph evidence and counts distinct open dependents", () =>
  Effect.gen(function* () {
    const gate = {
      ...task("gate", "manual"),
      state: "waiting_human" as const,
      pr_url: "https://example.com/pr/7",
      pr_number: 7,
      delivery_intent_id: "attempt",
      delivery_stage: "intent" as const,
      merged_sha: "abc",
      turns: [
        {
          id: "first",
          task_id: "gate",
          turn_seq: 1,
          role: "execute" as const,
          state: "ended" as const,
          reuse_thread: false,
        },
      ],
    };
    const client = {
      graph: () =>
        Effect.succeed({
          nodes: [
            { ...node(gate), unlocksIds: ["edge", "unlocks", "done", "trash", "missing"] },
            node(task("edge", "manual")),
            node(task("unlocks", "manual")),
            { ...node(task("node", "manual")), blockedBy: ["gate"] },
            node({ ...task("task", "manual"), blocked_by: ["gate"] }),
            node({ ...task("trash", "manual"), state: "trashed" }),
            node(task("quiet", "manual")),
          ],
          completedNodes: [node({ ...task("done", "manual"), state: "done" })],
          edges: ["gate", "quiet"].flatMap((from) =>
            (from === "gate" ? ["edge", "edge", "done", "trash"] : ["done", "trash"]).map((to) => ({
              from,
              to,
              kind: "blocks",
            })),
          ),
          nextCursor: null,
          updatedAt: time,
        }),
      board: () =>
        Effect.succeed({
          lineup: { task_ids: [] },
          lanes: [],
          needsYou: ["gate", "quiet"].map((id) => ({
            id,
            state: "waiting_human",
            title: "Board " + id,
          })),
        }),
      health: () => Effect.succeed(null),
      incidents: () => Effect.succeed(null),
    } as unknown as FactoryClient;
    const result = yield* FactoryProjection.read(client, EnvironmentId.make("env"));
    expect(result.view?.needsYou).toMatchObject([
      {
        title: "Board gate",
        autonomy: "human",
        blockingDownstreamCount: 4,
        prUrl: gate.pr_url,
        prNumber: 7,
        deliveryIntentId: "attempt",
        deliveryStage: "intent",
        mergedSha: "abc",
        turns: [{ role: "execute" }],
      },
      { title: "Board quiet", blockingDownstreamCount: 0 },
    ]);
    const joined = FactoryProjection.join({ ok: true, nodes: [], edges: [] }, result);
    expect(joined.nodes.find((t) => t.id === "gate")?.unlocks_count).toBe(4);
    expect(joined.nodes.find((t) => t.id === "quiet")?.unlocks_count).toBe(0);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("projects pool capacity ahead of the sum of lane capacities", () =>
  Effect.gen(function* () {
    const client = {
      graph: () =>
        Effect.succeed({
          nodes: [],
          completedNodes: [],
          edges: [],
          nextCursor: null,
          updatedAt: time,
        }),
      board: () =>
        Effect.succeed({
          lanes: [{ lane: "product", capacity: 1, occupied: 1, runnable: 0, revision: 1 }],
          pool: {
            global_capacity: 8,
            repair_reserve: 1,
            occupied: 3,
            repair_occupied: 0,
            available_for_repair: 1,
            available_for_any: 5,
            revision: 1,
          },
          lineup: { task_ids: [] },
          founder_overrides: [
            {
              id: "override",
              requested_by_task_id: "waiting",
              requested_by_thread_id: "requester",
              status: "pending",
              approved: false,
              actions: [{ action: "retry" }],
            },
          ],
          needsYou: [
            {
              ...task("waiting", "manual"),
              state: "waiting_human",
              human_question: "Continue?",
              human_options: ["Yes", "No"],
              human_recommended: "Yes",
            },
          ],
          factoryRunning: [],
          autoQueued: 0,
          escalated: 0,
          unlaunchableCount: 0,
        } as unknown as API["Board"]),
      health: () => Effect.succeed(null),
      incidents: () => Effect.succeed(null),
    } as unknown as FactoryClient;
    const snapshot = yield* FactoryProjection.read(client, EnvironmentId.make("env"));
    expect(snapshot.slots).toEqual({ used: 3, cap: 8 });
    expect(snapshot.view).toMatchObject({
      founderOverrides: [
        { id: "override", requestedByTaskId: "waiting", requestedByThreadId: "requester" },
      ],
      needsYou: [
        { humanQuestion: "Continue?", humanOptions: ["Yes", "No"], humanRecommended: "Yes" },
      ],
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("projects lineup history with thread activity ordering", () =>
  Effect.gen(function* () {
    const oldTask = {
      ...task("old-task", "t3"),
      state: "done" as const,
      done: { outcome: "closed" as const },
    } as unknown as Task;
    const newTask = task("new-task", "t3");
    const client = {
      graph: () =>
        Effect.succeed({
          nodes: [
            { ...node(oldTask), threadId: "history-thread", environmentId: "env" },
            { ...node(newTask), threadId: "history-thread", environmentId: "remote" },
          ],
          completedNodes: [],
          edges: [],
          nextCursor: null,
          updatedAt: time,
        }),
      board: () =>
        Effect.succeed({
          tasks: [{ ...oldTask, done: null, done_outcome: "no_change" }],
          lineup: {
            task_ids: [],
            history: [
              {
                task_id: "old-task",
                first_added_at: "2026-01-01T08:00:00.000Z",
                last_added_at: "2026-01-01T08:10:00.000Z",
                last_removed_at: "2026-01-01T09:00:00.000Z",
                last_reason: "done",
              },
              {
                task_id: "new-task",
                first_added_at: "2026-01-01T10:00:00.000Z",
                last_added_at: "2026-01-01T10:15:00.000Z",
                last_removed_at: null,
                last_reason: "removed",
              },
            ],
          },
          lanes: [],
          factoryRunning: [],
          autoQueued: 0,
          escalated: 0,
          unlaunchableCount: 0,
        } as unknown as API["Board"]),
      health: () => Effect.succeed(null),
      incidents: () => Effect.succeed(null),
    } as unknown as FactoryClient;
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO orchestration_v2_projection_threads(thread_id,project_id,title,default_provider,runtime_mode,interaction_mode,is_factory,created_at,updated_at,payload_json)
      VALUES('history-thread','project','history-thread','codex','default','default',1,${time},'2026-01-01T10:30:00.000Z','{}')`;
    yield* sql`INSERT INTO orchestration_v2_projection_messages(message_id,thread_id,run_id,role,streaming,created_at,updated_at,payload_json)
      VALUES('history-message','history-thread',NULL,'user',0,'2026-01-01T10:45:00.000Z','2026-01-01T10:45:00.000Z','{}')`;
    const snapshot = yield* FactoryProjection.read(client, EnvironmentId.make("env"));
    expect(snapshot.lineupHistory.map((entry) => entry.nodeId)).toEqual(["old-task", "new-task"]);
    expect(snapshot.lineupHistory[1]).toMatchObject({
      environmentId: "remote",
      lastActivityAt: "2026-01-01T10:15:00.000Z",
    });
    expect(snapshot.lineupHistory[0]).toMatchObject({
      threadId: "history-thread",
      doneOutcome: "no_change",
      lastActivityAt: "2026-01-01T10:45:00.000Z",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

const outage = (): API["IncidentFeed"] => {
  const chat = (task_id: string, active = false): API["IncidentChat"] => ({
    task_id,
    title: "Pickup stalled",
    state: active ? "running" : "done",
    active,
    model: null,
    started_at: null,
    ended_at: null,
  });
  const signal = { status: "stalled", first_seen_at: time, last_seen_at: time } as const;
  const absorbed = Array.from({ length: 23 }, (_, index) => "fire-" + (index + 1));
  return {
    server_time: "2026-01-01T00:14:00.123456789Z",
    production: {
      status: "stalled",
      observed_at: time,
      running_vms: 0,
      queued_jobs: 572,
      oldest_queue_wait_seconds: 840,
      stalled_regions: ["us-west-2"],
      slow_queries: [{ name: "RouterOwed", region: "us-west-2", duration_seconds: 31.5 }],
      replicas: [
        { name: "a", role: "leader", version: "new", ready: true },
        { name: "b", role: "standby", version: "old", ready: true },
      ],
      stale: false,
      converged: false,
    },
    incidents: [
      {
        id: "fire-0",
        title: "Pickup stalled",
        incident_key: "pickup",
        generation: 1,
        platform: true,
        status: "stalled",
        stage: "deploying",
        opened_at: time,
        started_at: time,
        contained_at: null,
        recovered_at: null,
        downtime_seconds: 840.5,
        alarm_state: "firing",
        ring_at: time,
        emergency_dismissed_at: null,
        regions: ["us-west-2"],
        alert_count: 24,
        affected_customers: Array.from({ length: 8 }, (_, index) => ({
          ...signal,
          customer: "customer-" + index,
          alert_count: 3,
          detectors: ["pickup", "queue", "boot"].map((detector) => ({
            ...signal,
            detector,
            region: "us-west-2",
            alert_count: 1,
          })),
        })),
        coordination: {
          commander: { ...chat("fire-0", true), role: "emergency", turn_id: "lead-turn" },
          supporting: absorbed.map((id) => chat(id)),
          fixes: [
            {
              ...chat("fix", true),
              role: "execute",
              turn_id: "build",
              thread_id: "remote-build",
              environment_id: "remote",
              thread_bookmark_msg_id: "bookmark",
              model: { provider: "antigravity", model: "gemini-4-neon", service_tier: "priority" },
              started_at: time,
              repo: "example/repo",
              stage: "deploying",
              sev1_fast_path: true,
              review: "post_hoc",
              delivery: { phase: "rolling_prod", pr_number: 7 },
              audit: chat("audit"),
            },
          ],
          active_fix_task_id: "fix",
          edges: [
            ...absorbed.map((from) => ({ from, to: "fire-0", kind: "absorbed_into" as const })),
            { from: "fire-0", to: "fix", kind: "repaired_by" },
          ],
        },
      },
    ],
  };
};

it.effect("projects a folded outage onto the strip, and drops the feed when it is unusable", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const environmentId = EnvironmentId.make("env");
    let reply: unknown = outage();
    const url = yield* serveFactory((request) =>
      request.url === "/v1/incidents?limit=100" && reply
        ? HttpServerResponse.jsonUnsafe(reply)
        : HttpServerResponse.jsonUnsafe({ message: "Not found" }, { status: 404 }),
    );
    const feed = () => ({ rows: [] });
    const strip = Effect.gen(function* () {
      const snapshot = yield* FactoryProjection.read(
        new FactoryClient(url, "worker"),
        environmentId,
      );
      const { board } = projectBoard(
        environmentId,
        {
          pager: feed(),
          checkin: feed(),
          handoffs: feed(),
          outgoing: feed(),
          workflows: feed(),
          threads: feed(),
        },
        [],
        new Map(),
        time,
      );
      return withFactory(board, snapshot, 0);
    });
    yield* thread("commander-thread");
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES('commander-thread',${environmentId},'fire-0','lease',1,1,'auto','work','active','{"turn":{"id":"lead-turn"}}')`;

    const { incidentFeed } = yield* strip;
    expect(incidentFeed).toMatchObject({
      serverTime: "2026-01-01T00:14:00.123456789Z",
      production: {
        status: "stalled",
        runningVms: 0,
        queuedJobs: 572,
        oldestQueueWaitSeconds: 840,
        stalledRegions: ["us-west-2"],
        slowQueries: [{ name: "RouterOwed", region: "us-west-2", durationSeconds: 31.5 }],
        replicas: [{ name: "a" }, { name: "b", role: "standby", version: "old", ready: true }],
        converged: false,
      },
      incidents: [
        {
          id: "fire-0",
          stage: "deploying",
          downtimeSeconds: 840.5,
          alarmState: "firing",
          ringAt: time,
          alertCount: 24,
          coordination: {
            // Factory did not know the thread yet. The local lease for the same turn does.
            commander: { threadId: "commander-thread", environmentId: "env", turnId: "lead-turn" },
            activeFixTaskId: "fix",
          },
        },
      ],
    });
    const [incident] = incidentFeed!.incidents;
    expect(incident!.affectedCustomers).toHaveLength(8);
    expect(incident!.affectedCustomers[7]).toEqual({
      customer: "customer-7",
      status: "stalled",
      alertCount: 3,
      firstSeenAt: time,
      lastSeenAt: time,
      detectors: ["pickup", "queue", "boot"].map((detector) => ({
        detector,
        region: "us-west-2",
        status: "stalled",
        alertCount: 1,
        firstSeenAt: time,
        lastSeenAt: time,
      })),
    });
    const { supporting, fixes, edges } = incident!.coordination;
    expect(supporting).toHaveLength(23);
    expect(supporting[0]).not.toHaveProperty("threadId");
    expect(edges).toHaveLength(24);
    const audit = { taskId: "audit", title: "Pickup stalled", state: "done", active: false };
    expect(fixes).toEqual([
      {
        taskId: "fix",
        title: "Pickup stalled",
        state: "running",
        active: true,
        role: "execute",
        turnId: "build",
        threadId: "remote-build",
        environmentId: "remote",
        threadBookmarkMsgId: "bookmark",
        model: { provider: "antigravity", model: "gemini-4-neon", serviceTier: "priority" },
        startedAt: time,
        endedAt: null,
        repo: "example/repo",
        stage: "deploying",
        sev1FastPath: true,
        review: "post_hoc",
        delivery: { phase: "rolling_prod", prNumber: 7 },
        audit: { ...audit, model: null, startedAt: null, endedAt: null },
      },
    ]);

    // A lease for an earlier turn must not lend its thread to the current one.
    yield* sql`UPDATE factory_leases SET lease_json='{"turn":{"id":"earlier"}}'`;
    expect((yield* strip).incidentFeed!.incidents[0]!.coordination.commander).not.toHaveProperty(
      "threadId",
    );

    const unknown = outage();
    Object.assign(unknown.incidents[0]!, { stage: "a stage from a newer Factory" });
    for (const unusable of [unknown, { server_time: time }, null]) {
      reply = unusable;
      expect(yield* strip).not.toHaveProperty("incidentFeed");
    }
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "backfills missing open emergencies and resolves absorbed fires via /v1/incidents/{id}",
  () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("env");
      const first = outage();
      const extra = outage();
      extra.incidents[0] = {
        ...extra.incidents[0]!,
        id: "fire-extra",
        title: "Second outage past cap",
        incident_key: "second",
        coordination: {
          commander: {
            task_id: "fire-extra",
            title: "Second outage past cap",
            state: "running",
            active: true,
            model: null,
            started_at: null,
            ended_at: null,
          },
          supporting: [],
          fixes: [],
          active_fix_task_id: null,
          edges: [],
        },
      };
      const seen: string[] = [];
      const url = yield* serveFactory((request) => {
        seen.push(request.url);
        if (request.url === "/v1/incidents?limit=100") return HttpServerResponse.jsonUnsafe(first);
        if (request.url === "/v1/incidents/fire-extra" || request.url === "/v1/incidents/fire-1") {
          return HttpServerResponse.jsonUnsafe(request.url.endsWith("/fire-extra") ? extra : first);
        }
        if (request.url === "/v1/board") {
          return HttpServerResponse.jsonUnsafe({
            tasks: [],
            emergencies: [
              { id: "fire-0", title: "Pickup stalled", state: "running", is_emergency: true },
              {
                id: "fire-extra",
                title: "Second outage past cap",
                state: "running",
                is_emergency: true,
              },
            ],
            lineup: { task_ids: [], history: [] },
            lanes: [],
            factoryRunning: [],
            autoQueued: 0,
            escalated: 0,
            unlaunchableCount: 0,
          });
        }
        return HttpServerResponse.jsonUnsafe({ message: "Not found" }, { status: 404 });
      });
      const client = new FactoryClient(url, "worker");
      const snapshot = yield* FactoryProjection.read(client, environmentId);
      expect(snapshot.incidentFeed?.incidents.map((item) => item.id)).toEqual([
        "fire-0",
        "fire-extra",
      ]);
      expect(seen).toContain("/v1/incidents?limit=100");
      expect(seen).toContain("/v1/incidents/fire-extra");

      const resolved = yield* FactoryProjection.readIncident(client, "fire-1");
      expect(resolved?.incidents.map((item) => item.id)).toEqual(["fire-0"]);
      expect(yield* FactoryProjection.readIncident(client, "missing")).toBeNull();
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "trims summary turns and synthesizes fallback incidents without blocking graph reads",
  () =>
    Effect.gen(function* () {
      const environmentId = EnvironmentId.make("env");
      const longBrief = "x".repeat(600);
      const doneTurns = Array.from({ length: 8 }, (_, index) => ({
        id: `turn-${index + 1}`,
        task_id: "done-warn",
        turn_seq: index + 1,
        role: "execute" as const,
        brief: longBrief,
        thread_id: `thread-${index + 1}`,
        environment_id: "env",
        reuse_thread: false,
        state: "ended" as const,
        ending: "done" as const,
        triggered_by: "worker",
        started_at: time,
        ended_at: time,
      }));
      const doneTask = {
        ...task("done-warn", "manual"),
        state: "done" as const,
        turns_total: 8,
        turns: doneTurns,
        brief: longBrief,
      } as unknown as Task;
      const view = FactoryProjection.boardView({
        emergencies: [],
        needsYou: [],
        running: [],
        sleeping: [],
        waitingRelease: [],
        ready: [],
        turnsWarnings: [doneTask],
        lineup: { task_ids: [] },
        lanes: [],
        factoryRunning: [],
        autoQueued: 0,
        escalated: 0,
        unlaunchableCount: 0,
      } as unknown as Board);
      expect(view.turnsWarnings[0]?.turns).toHaveLength(3);
      expect(view.turnsWarnings[0]?.turnsTotal).toBe(8);
      expect((view.turnsWarnings[0]?.turns?.[0]?.brief ?? "").length).toBeLessThanOrEqual(245);

      const seen: string[] = [];
      const emergencyTask = {
        ...task("em-live", "incident"),
        is_emergency: true,
        state: "running" as const,
        emergency_phase: "active_fire" as const,
        incident_key: "pickup-stall",
        generation: 3,
        alarm_state: "firing" as const,
      } as unknown as Task;
      const url = yield* serveFactory((request) => {
        seen.push(request.url);
        if (request.url.startsWith("/v1/incidents")) {
          return HttpServerResponse.jsonUnsafe({ message: "slow" }, { status: 503 });
        }
        if (request.url === "/v1/ops/production-health") {
          return HttpServerResponse.jsonUnsafe({
            status: "stalled",
            observed_at: time,
            running_vms: 2,
            queued_jobs: 40,
            oldest_queue_wait_seconds: 120,
            stalled_regions: ["us-west-2"],
            slow_queries: [],
            replicas: [],
            stale: false,
            converged: true,
          });
        }
        if (request.url === "/v1/board") {
          return HttpServerResponse.jsonUnsafe({
            tasks: [emergencyTask],
            emergencies: [emergencyTask],
            lineup: { task_ids: [] },
            lanes: [],
            factoryRunning: [],
            autoQueued: 0,
            escalated: 0,
            unlaunchableCount: 0,
          });
        }
        return HttpServerResponse.jsonUnsafe({ message: "Not found" }, { status: 404 });
      });
      const client = new FactoryClient(url, "worker");
      const snap = yield* FactoryProjection.read(client, environmentId, {
        includeIncidents: false,
      });
      expect(seen.some((path) => path.startsWith("/v1/incidents"))).toBe(false);
      expect(snap.incidentFeed).toBeNull();

      const fallbackFeed = yield* FactoryProjection.readUnifiedIncidents(client, environmentId, {
        recentHours: 24,
        limit: 20,
        fallback: { board: snap.board, nodes: snap.nodes, serverTime: time },
      });
      expect(fallbackFeed.production.status).toBe("stalled");
      expect(fallbackFeed.production.runningVms).toBe(2);
      expect(fallbackFeed.incidents.map((item) => item.id)).toEqual(["em-live"]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
