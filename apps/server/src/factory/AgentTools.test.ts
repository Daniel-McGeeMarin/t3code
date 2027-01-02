import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import { CommandId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ProcessRunner } from "../processRunner.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as AgentTools from "./AgentTools.ts";
import * as Authority from "./FactoryAuthority.ts";
import { FactoryClient } from "./FactoryClient.ts";
import {
  deadline,
  environmentId,
  serveFactory,
  successfulProcess,
  thread,
  threadLaunchLayer,
  threadManagementLayer,
} from "./factory.testkit.ts";

const caller = ThreadId.make("caller");

const makeToolsHarness = Effect.fnUntraced(function* (options?: { operator?: boolean }) {
  const sql = yield* SqlClient.SqlClient;
  const requests: {
    method: string;
    path: string;
    auth: string | undefined;
    body: Record<string, unknown>;
  }[] = [];
  const control = {
    owned: true,
    revision: 7,
    generation: undefined as number | undefined,
    error: null as null | { status: number; code: string; message: string },
  };
  const url = yield* serveFactory((req, text) => {
    const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    const path = req.url;
    requests.push({ method: req.method, path, auth: req.headers.authorization, body });
    const send = HttpServerResponse.jsonUnsafe;
    if (path.endsWith("/reconcile"))
      return send({ draining: false, ownership_uncertain: false, leases: [] });
    if (path.endsWith("/validate"))
      return send({ ownership: control.owned ? "owned" : "revoked", lease_expires_at: deadline });
    if (path === "/v1/incidents/job")
      return send({
        incidents: control.generation === undefined ? [] : [{ generation: control.generation }],
      });
    if (path.startsWith("/v1/tasks/job?"))
      return send({ id: "job", revision: control.revision, state: "unstarted", blocked_by: [] });
    if (req.method === "PUT" && path === "/v1/tasks/job/dependencies") {
      if (control.error) return send(control.error, { status: control.error.status });
      control.revision += 1;
      return send({
        id: "job",
        revision: control.revision,
        state: "unstarted",
        depends_on: body.depends_on,
      });
    }
    if (path.endsWith("/end")) {
      if (control.error) return send(control.error, { status: control.error.status });
      return send({ task: { id: "job" }, turn_id: "current", ending: body.ending });
    }
    if (req.method === "PATCH" && path === "/v1/tasks/job") {
      if (control.error) return send(control.error, { status: control.error.status });
      control.revision += 1;
      return send({ id: "job", revision: control.revision, state: "unstarted", ...body });
    }
    if (req.method === "POST" && path.endsWith("/reply")) {
      if (control.error) return send(control.error, { status: control.error.status });
      const taskId = path.split("/")[3]!;
      return send({
        task_id: taskId,
        turn_id: "turn-reply-1",
        state: "ready",
        task: { id: taskId, revision: control.revision + 1, state: "ready" },
        starter_turn: null,
        disallowed_tools: [],
      });
    }
    if (req.method === "POST" && path.endsWith("/reparent-dependencies")) {
      if (control.error) return send(control.error, { status: control.error.status });
      const fromId = path.split("/")[3]!;
      return send({
        from_task_id: fromId,
        to_task_id: body.to_task_id,
        updated_dependent_ids: ["child-1", "child-2"],
      });
    }
    if (req.method === "POST" && path.endsWith("/merge")) {
      if (control.error) return send(control.error, { status: control.error.status });
      const dominantId = path.split("/")[3]!;
      return send({
        dominant: { id: dominantId, revision: 3, state: "ready" },
        absorbed: {
          id: body.absorbed_task_id,
          revision: 4,
          state: "done",
          done_outcome: "duplicate_of",
          done_duplicate_of: dominantId,
          done_reason: body.reason,
        },
        updated_dependent_ids: ["child-1"],
        inherited_blockers: body.inherit_blockers ? ["blocker-1"] : [],
      });
    }
    return send({ id: "job", ok: true });
  });

  const factory = yield* Authority.make(
    new FactoryClient(url, "worker"),
    environmentId,
    1,
    "operator",
    options?.operator === false ? undefined : new FactoryClient(url, "operator"),
  );
  yield* factory.reconcile();
  yield* thread(caller, false);
  const bind = (claim: { role?: string; task?: object } = {}) =>
    sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES(${caller},${environmentId},'job','lease',17,2,'auto','work/test','active',${JSON.stringify({ lease_id: "lease", fencing_token: 17, disallowed_tools: [], turn: { id: "current", task_id: "job", role: claim.role }, task: claim.task })})`;
  const tools = yield* AgentTools.make.pipe(
    Effect.provide(
      Layer.mergeAll(
        threadManagementLayer,
        Layer.succeed(Authority.FactoryAuthority, factory),
        Layer.succeed(SqlClient.SqlClient, sql),
        Layer.succeed(HostProcess.Environment, {}),
        Layer.succeed(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }),
        FileSystem.layerNoop({}),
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
  return { tools, requests, control, bind, sql, factory };
});

it("requires reproducible review findings, structural evidence and a valid escalation", () => {
  const accepts = Schema.is(AgentTools.TurnEndInput);
  const finding = { file: "src/check.ts", line: 3, repro: "Run checks", fix_plan: "Restore guard" };
  expect(accepts({ ending: "repair" })).toBe(false);
  expect(accepts({ ending: "repair", findings: [] })).toBe(false);
  for (const field of Object.keys(finding)) {
    const incomplete = { ...finding, [field]: undefined };
    expect(accepts({ ending: "repair", finding: incomplete })).toBe(false);
    expect(accepts({ ending: "repair", findings: [finding, incomplete] })).toBe(false);
  }
  for (const line of [0, -1, 1.5])
    expect(accepts({ ending: "repair", finding: { ...finding, line } })).toBe(false);
  expect(accepts({ ending: "repair", finding: { ...finding, severity: "p2" } })).toBe(false);
  expect(accepts({ ending: "redesign", structural_smell: "dual writers" })).toBe(false);
  expect(accepts({ ending: "redesign", smell_evidence: "both write" })).toBe(false);
  expect(accepts({ ending: "escalate_human", escalation_category: "product_call" })).toBe(false);
  expect(accepts({ ending: "escalate_human", escalation_category: "other", question: "OK?" })).toBe(
    false,
  );
});

it("validates depends_on, reparent_dependencies, and merge_tasks MCP schemas", () => {
  const acceptsEdit = Schema.is(AgentTools.TaskEditInput);
  expect(acceptsEdit({ taskId: "task-a", depends_on: [] })).toBe(true);
  expect(
    acceptsEdit({ taskId: "task-a", expected_revision: 3, depends_on: ["task-b", "task-c"] }),
  ).toBe(true);
  expect(acceptsEdit({ taskId: "task-a", title: "Mixed", depends_on: ["task-b"] })).toBe(false);
  expect(acceptsEdit({ taskId: "task-a", depends_on: ["task-a"] })).toBe(false);
  expect(acceptsEdit({ taskId: "task-a", depends_on: ["bad id"] })).toBe(false);

  const acceptsReparent = Schema.is(AgentTools.ReparentDependenciesInput);
  expect(acceptsReparent({ fromTaskId: "task-a", toTaskId: "task-b" })).toBe(true);
  expect(acceptsReparent({ fromTaskId: "task-a", toTaskId: "task-a" })).toBe(false);
  expect(acceptsReparent({ fromTaskId: "task-a", toTaskId: "" })).toBe(false);

  const acceptsMerge = Schema.is(AgentTools.MergeTasksInput);
  expect(
    acceptsMerge({
      dominantTaskId: "task-main",
      absorbedTaskId: "task-dup",
      reason: "duplicate",
    }),
  ).toBe(true);
  expect(
    acceptsMerge({
      dominantTaskId: "task-main",
      absorbedTaskId: "task-dup",
      reason: "duplicate",
      inheritBlockers: true,
    }),
  ).toBe(true);
  expect(
    acceptsMerge({
      dominantTaskId: "task-main",
      absorbedTaskId: "task-main",
      reason: "duplicate",
    }),
  ).toBe(false);
  expect(
    acceptsMerge({
      dominantTaskId: "task-main",
      absorbedTaskId: "task-dup",
      reason: "   ",
    }),
  ).toBe(false);

  const acceptsReply = Schema.is(AgentTools.TaskReplyInput);
  expect(acceptsReply({ taskId: "task-a", message: "Proceed with option A" })).toBe(true);
  expect(
    acceptsReply({
      taskId: "task-a",
      message: "Proceed with option A",
      selectedOption: "Option A",
    }),
  ).toBe(true);
  expect(acceptsReply({ taskId: "task-a", message: "   " })).toBe(false);
  expect(acceptsReply({ taskId: "task-a", message: "Proceed", selectedOption: "  " })).toBe(false);
  expect(acceptsReply({ taskId: "bad id", message: "Proceed" })).toBe(false);
});

it.effect(
  "forwards depends_on edits via PUT /dependencies with expected revision and rejects mixed edits",
  () =>
    Effect.gen(function* () {
      const { tools, requests } = yield* makeToolsHarness();

      const cleared = yield* tools.editTask(caller, {
        taskId: "job",
        expected_revision: 7,
        depends_on: [],
      });
      expect(cleared).toMatchObject({ id: "job", revision: 8, depends_on: [] });
      expect(requests.filter((r) => r.path.startsWith("/v1/tasks/"))).toEqual([
        {
          method: "PUT",
          path: "/v1/tasks/job/dependencies",
          auth: "Bearer operator",
          body: { expected_revision: 7, depends_on: [] },
        },
      ]);

      requests.length = 0;
      const fetched = yield* tools.editTask(caller, {
        taskId: "job",
        depends_on: ["blocker-a", "blocker-b", "blocker-a"],
      });
      expect(fetched).toMatchObject({
        id: "job",
        revision: 9,
        depends_on: ["blocker-a", "blocker-b"],
      });
      expect(requests.filter((r) => r.path.startsWith("/v1/tasks/"))).toEqual([
        {
          method: "GET",
          path: "/v1/tasks/job?detail=summary",
          auth: "Bearer operator",
          body: {},
        },
        {
          method: "PUT",
          path: "/v1/tasks/job/dependencies",
          auth: "Bearer operator",
          body: { expected_revision: 8, depends_on: ["blocker-a", "blocker-b"] },
        },
      ]);

      requests.length = 0;
      const mixedErr = yield* tools
        .editTask(caller, {
          taskId: "job",
          title: "Not atomic",
          depends_on: ["blocker-a"],
        })
        .pipe(Effect.flip);
      expect(mixedErr).toMatchObject({ _tag: "FactoryError", status: 400 });
      expect(mixedErr.message).toContain("own call");
      expect(requests.filter((r) => r.path.startsWith("/v1/tasks/"))).toHaveLength(0);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("surfaces DAG cycle and illegal-transition errors cleanly", () =>
  Effect.gen(function* () {
    const { tools, control } = yield* makeToolsHarness();
    control.error = { status: 422, code: "constraint", message: "invalid dependency or state" };

    const editErr = yield* tools
      .editTask(caller, {
        taskId: "job",
        expected_revision: 7,
        depends_on: ["cyclic-child"],
      })
      .pipe(Effect.flip);
    expect(editErr).toMatchObject({ _tag: "FactoryError", status: 422, code: "constraint" });
    expect(editErr.message).toContain("dependency cycle");

    const reparentErr = yield* tools
      .reparentDependencies(caller, { fromTaskId: "from", toTaskId: "to" })
      .pipe(Effect.flip);
    expect(reparentErr).toMatchObject({ _tag: "FactoryError", status: 422, code: "constraint" });
    expect(reparentErr.message).toContain("Reparent dependencies rejected");
    expect(reparentErr.message).toContain("dependency cycle");

    const mergeErr = yield* tools
      .mergeTasks(caller, {
        dominantTaskId: "main",
        absorbedTaskId: "dup",
        reason: "consolidate",
      })
      .pipe(Effect.flip);
    expect(mergeErr).toMatchObject({ _tag: "FactoryError", status: 422, code: "constraint" });
    expect(mergeErr.message).toContain("Merge tasks rejected");
    expect(mergeErr.message).toContain("dependency cycle");

    control.error = {
      status: 422,
      code: "illegal_transition",
      message: "cannot replace blockers after launch",
    };
    const illegalErr = yield* tools
      .editTask(caller, { taskId: "job", expected_revision: 7, depends_on: ["a"] })
      .pipe(Effect.flip);
    expect(illegalErr).toMatchObject({
      _tag: "FactoryError",
      status: 422,
      code: "illegal_transition",
    });
    expect(illegalErr.message).toBe("cannot replace blockers after launch");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "forwards reparent_dependencies and merge_tasks for operator chats and blocks leased turns",
  () =>
    Effect.gen(function* () {
      const { tools, requests, bind } = yield* makeToolsHarness();

      const moved = yield* tools.reparentDependencies(caller, {
        fromTaskId: "task-old",
        toTaskId: "task-new",
      });
      expect(moved).toEqual({
        from_task_id: "task-old",
        to_task_id: "task-new",
        updated_dependent_ids: ["child-1", "child-2"],
      });
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/task-old/reparent-dependencies",
        auth: "Bearer operator",
        body: { to_task_id: "task-new" },
      });

      const merged = yield* tools.mergeTasks(caller, {
        dominantTaskId: "task-main",
        absorbedTaskId: "task-dup",
        reason: "superseded",
        inheritBlockers: true,
      });
      expect(merged).toMatchObject({
        dominant: { id: "task-main" },
        absorbed: { id: "task-dup", done_outcome: "duplicate_of", done_duplicate_of: "task-main" },
        updated_dependent_ids: ["child-1"],
        inherited_blockers: ["blocker-1"],
      });
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/task-main/merge",
        auth: "Bearer operator",
        body: {
          absorbed_task_id: "task-dup",
          reason: "superseded",
          inherit_blockers: true,
        },
      });

      yield* tools.mergeTasks(caller, {
        dominantTaskId: "task-main",
        absorbedTaskId: "task-dup-2",
        reason: "duplicate",
      });
      expect(requests.at(-1)?.body).toEqual({
        absorbed_task_id: "task-dup-2",
        reason: "duplicate",
      });

      yield* bind();
      requests.length = 0;
      const leasedErrors = [
        yield* tools
          .editTask(caller, { taskId: "job", expected_revision: 7, depends_on: ["a"] })
          .pipe(Effect.flip),
        yield* tools
          .reparentDependencies(caller, { fromTaskId: "task-old", toTaskId: "task-new" })
          .pipe(Effect.flip),
        yield* tools
          .mergeTasks(caller, {
            dominantTaskId: "task-main",
            absorbedTaskId: "task-dup",
            reason: "duplicate",
          })
          .pipe(Effect.flip),
      ];
      for (const err of leasedErrors) {
        expect(err).toMatchObject({ _tag: "FactoryError", status: 403, code: "forbidden" });
        expect(err.message).toContain("Leased turns cannot");
      }
      expect(requests).toHaveLength(0);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("requires operator credentials for depends_on, reparent, merge, and reply", () =>
  Effect.gen(function* () {
    const { tools, requests } = yield* makeToolsHarness({ operator: false });
    const err = yield* tools
      .editTask(caller, { taskId: "job", expected_revision: 7, depends_on: ["a"] })
      .pipe(Effect.flip);
    expect(err).toMatchObject({ _tag: "FactoryError", status: 403 });
    expect(err.message).toContain("operator credentials");
    const replyErr = yield* tools
      .replyTask(caller, { taskId: "job", message: "Approve" })
      .pipe(Effect.flip);
    expect(replyErr).toMatchObject({ _tag: "FactoryError", status: 403 });
    expect(replyErr.message).toContain("operator credentials");
    expect(requests.filter((r) => r.path.startsWith("/v1/tasks/"))).toHaveLength(0);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "replies to waiting_human tasks as operator, handles conflicts, and blocks non-operator callers",
  () =>
    Effect.gen(function* () {
      const { tools, requests, control, bind, sql } = yield* makeToolsHarness();

      const replied = yield* tools.replyTask(caller, {
        taskId: "job",
        message: "Proceed with option A",
      });
      expect(replied).toMatchObject({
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

      yield* tools.replyTask(caller, {
        taskId: "job",
        message: "Ship option B",
        selectedOption: "Option B",
      });
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/job/reply",
        auth: "Bearer operator",
        body: { message: "Ship option B", selected_option: "Option B" },
      });

      control.error = { status: 409, code: "conflict", message: "task is not awaiting a reply" };
      const conflictErr = yield* tools
        .replyTask(caller, { taskId: "job", message: "Late reply" })
        .pipe(Effect.flip);
      expect(conflictErr).toMatchObject({
        _tag: "FactoryError",
        status: 409,
        code: "conflict",
        message: "task is not awaiting a reply",
      });

      control.error = null;
      requests.length = 0;

      yield* sql`UPDATE orchestration_v2_projection_threads SET is_factory=1 WHERE thread_id=${caller}`;
      const factoryModeErr = yield* tools
        .replyTask(caller, { taskId: "job", message: "Factory mode" })
        .pipe(Effect.flip);
      expect(factoryModeErr).toMatchObject({
        _tag: "FactoryError",
        status: 403,
        code: "forbidden",
      });
      expect(factoryModeErr.message).toContain("Only a live operator chat");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET is_factory=0, payload_json='{"lineage":{"parentThreadId":"parent","relationshipToParent":"subagent"}}'
        WHERE thread_id=${caller}`;
      const subagentErr = yield* tools
        .replyTask(caller, { taskId: "job", message: "Subagent" })
        .pipe(Effect.flip);
      expect(subagentErr).toMatchObject({ _tag: "FactoryError", status: 403, code: "forbidden" });
      expect(subagentErr.message).toContain("Only a live operator chat");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"lineage":{"parentThreadId":"parent","sideChat":true}}'
        WHERE thread_id=${caller}`;
      const sideChatErr = yield* tools
        .replyTask(caller, { taskId: "job", message: "Side chat" })
        .pipe(Effect.flip);
      expect(sideChatErr).toMatchObject({ _tag: "FactoryError", status: 403, code: "forbidden" });
      expect(sideChatErr.message).toContain("Only a live operator chat");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"lineage":{"parentThreadId":null,"relationshipToParent":null},"delegatedFrom":{"environmentId":"remote","threadId":"parent","title":"Parent"}}'
        WHERE thread_id=${caller}`;
      const remoteDelegateErr = yield* tools
        .replyTask(caller, { taskId: "job", message: "Remote delegate" })
        .pipe(Effect.flip);
      expect(remoteDelegateErr).toMatchObject({
        _tag: "FactoryError",
        status: 403,
        code: "forbidden",
      });
      expect(remoteDelegateErr.message).toContain("Only a live operator chat");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET payload_json='{"lineage":{"parentThreadId":null,"relationshipToParent":null,"workflowStep":true},"workflowRun":{"runId":"run-1","workflow":"release","step":"verify"}}'
        WHERE thread_id=${caller}`;
      const workflowStepErr = yield* tools
        .replyTask(caller, { taskId: "job", message: "Workflow step" })
        .pipe(Effect.flip);
      expect(workflowStepErr).toMatchObject({
        _tag: "FactoryError",
        status: 403,
        code: "forbidden",
      });
      expect(workflowStepErr.message).toContain("Only a live operator chat");

      yield* sql`UPDATE orchestration_v2_projection_threads
        SET is_factory=1, payload_json='{"worktreePath":"/sample"}'
        WHERE thread_id=${caller}`;
      yield* bind();
      const leasedErr = yield* tools
        .replyTask(caller, { taskId: "job", message: "Self unblock" })
        .pipe(Effect.flip);
      expect(leasedErr).toMatchObject({ _tag: "FactoryError", status: 403, code: "forbidden" });
      expect(leasedErr.message).toContain("Leased turns cannot");
      expect(requests).toHaveLength(0);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([
  { name: "an emergency turn", claim: { role: "emergency" }, parent: "job" },
  {
    name: "another turn on an emergency task",
    claim: { role: "execute", task: { is_emergency: true } },
    parent: "job",
  },
  {
    name: "an ordinary turn",
    claim: { role: "execute", task: { is_emergency: false } },
    parent: undefined,
  },
  { name: "an unleased chat", claim: undefined, parent: undefined },
])("attaches tasks created by $name to its own outage only", ({ claim, parent }) =>
  Effect.gen(function* () {
    const { tools, requests, bind } = yield* makeToolsHarness();
    if (claim) yield* bind(claim);
    const task = { title: "Fix pickup", brief: "Restore pickup", lane: "repair" as const };
    yield* tools.createTask(caller, task);
    expect(requests.at(-1)?.body).toMatchObject(task);
    expect(requests.at(-1)?.body.parent_emergency_task_id).toBe(parent);

    for (const optOut of [{ parent_emergency_task_id: null }, { parentEmergencyTaskId: null }]) {
      yield* tools.createTask(caller, { ...task, ...optOut });
      expect(requests.at(-1)?.body).not.toHaveProperty("parent_emergency_task_id");
      expect(requests.at(-1)?.body).not.toHaveProperty("parentEmergencyTaskId");
    }
    yield* tools.createTask(caller, { ...task, parentEmergencyTaskId: "other-fire" });
    expect(requests.at(-1)?.body.parent_emergency_task_id).toBe("other-fire");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it("rejects conflicting parent emergency tasks", () => {
  const accepts = Schema.is(AgentTools.TaskCreateInput);
  const task = { title: "Fix", brief: "Fix", parent_emergency_task_id: "fire" };
  expect(accepts({ ...task, parentEmergencyTaskId: "fire" })).toBe(true);
  expect(accepts({ ...task, parentEmergencyTaskId: "other" })).toBe(false);
  expect(accepts({ ...task, parentEmergencyTaskId: null })).toBe(false);
});

it.effect.each([
  { ending: "done" as const, outcome: "completed" as const },
  {
    ending: "sleep" as const,
    duration_seconds: 600,
    emergency_phase: "contained" as const,
    reason: "pickup restored",
  },
])("keeps the lease usable after Factory refuses to $ending a recurring fire", (ending) =>
  Effect.gen(function* () {
    const { tools, control, bind, sql, factory, requests } = yield* makeToolsHarness();
    yield* bind({ role: "emergency" });
    const message =
      "The fire recurred at 2026-01-01T00:05:00Z, after your containment. Two customers are still stalled.";
    control.error = { status: 409, code: "conflict", message };
    const refused = { _tag: "FactoryError", status: 409, message };
    expect(yield* tools.endTurn(caller, ending).pipe(Effect.flip)).toMatchObject(refused);
    expect(
      yield* tools
        .editTask(caller, { taskId: "job", expected_revision: 7, emergency_phase: "contained" })
        .pipe(Effect.flip),
    ).toMatchObject(refused);
    const lease = sql`SELECT state,receipt_json FROM factory_leases`;
    expect(yield* lease).toEqual([{ state: "active", receipt_json: null }]);
    expect(factory.uncertain("lease")).toBe(false);
    expect(factory.connected()).toBe(true);

    control.error = null;
    expect(yield* tools.endTurn(caller, ending)).toMatchObject({ turn_id: "current" });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/turns/current/end",
      body: { ...ending, lease_id: "lease", fencing_token: 17 },
    });
    expect(yield* lease).toMatchObject([{ state: "stopped" }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it("requires typed, complete and unambiguous turn endings, tasks and interventions", () => {
  const ends = Schema.is(AgentTools.TurnEndInput);
  const paused = { ending: "needs_human", question: "Roll back?" };
  expect(ends(paused)).toBe(false);
  expect(ends({ ...paused, pause_kind: "requested_checkin" })).toBe(true);
  const mess = { ...paused, pause_kind: "mess_report" };
  expect(ends({ ...mess, what_broke: "Writes", blast_radius: "acme/repo" })).toBe(true);
  expect(ends({ ...mess, mess_summary: "Writes", blast_radius: "acme/repo" })).toBe(true);
  expect(ends({ ...mess, blast_radius: "acme/repo" })).toBe(false);
  expect(ends({ ...mess, what_broke: "Writes" })).toBe(false);
  expect(ends({ ...paused, pause_kind: "untyped_legacy" })).toBe(false);

  const finding = { file: "src/check.ts", line: 3, repro: "Run checks", fix_plan: "Restore guard" };
  const repair = { ending: "repair", finding };
  expect(ends({ ...repair, extend_review_round: true })).toBe(false);
  expect(ends({ ...repair, extend_review_round: true, extension_reason: "One fix" })).toBe(true);
  expect(ends({ ...repair, review_extension_reason: "One fix" })).toBe(true);
  expect(ends({ ...repair, extension_reason: "One", review_extension_reason: "Two" })).toBe(false);
  expect(
    ends({
      ending: "repair",
      findings: [
        {
          ...finding,
          root_cause_class: "race_condition",
          versus_base: "introduced",
          disposition: "block_merge",
        },
        {
          ...finding,
          versus_base: "preexisting",
          disposition: "note",
        },
      ],
    }),
  ).toBe(true);
  expect(ends({ ending: "repair", finding: { ...finding, versus_base: "same" } })).toBe(false);
  expect(ends({ ending: "repair", finding: { ...finding, disposition: "later" } })).toBe(false);
  expect(ends({ ending: "approve", finding: { ...finding, disposition: "note" } })).toBe(true);
  expect(
    ends({ ending: "approve", findings: [{ ...finding, disposition: "block_enablement" }] }),
  ).toBe(true);
  expect(ends({ ending: "approve", finding })).toBe(false);
  expect(ends({ ending: "approve", finding: { ...finding, disposition: "block_merge" } })).toBe(
    false,
  );

  const creates = Schema.is(AgentTools.TaskCreateInput);
  const task = { title: "Fix", brief: "Fix pickup" };
  const auto = { ...task, autonomy: "auto" };
  const ready = { ...auto, lane: "repair", acceptance: "Pickup works" };
  expect(creates(ready)).toBe(true);
  expect(creates({ ...task, autonomy: "human" })).toBe(true);
  expect(creates({ ...auto, lane: "repair" })).toBe(false);
  expect(creates({ ...auto, acceptance: "Pickup works" })).toBe(false);
  expect(creates({ ...auto, autoStart: false })).toBe(true);
  expect(creates({ ...auto, auto_start: false })).toBe(true);
  expect(creates({ ...ready, autoStart: true, auto_start: false })).toBe(false);

  const intervenes = Schema.is(AgentTools.TaskInterveneInput);
  const act = (action: string, rest: object = {}) => intervenes({ taskId: "job", action, ...rest });
  for (const action of ["evict_mq", "evict_main", "reopen_turn", "unpause"]) {
    expect(act(action)).toBe(false);
    expect(act(action, { reason: "Bad", brief: "Fix it" })).toBe(true);
    expect(act(action, { reason: "Bad", dismissed: true })).toBe(false);
    expect(act(action, { reason: "Bad", expected_revision: 3 })).toBe(false);
  }
  expect(act("park", { expected_revision: 3 })).toBe(true);
  expect(act("park", { dismissed: true })).toBe(false);
  expect(act("dismiss_emergency", { dismissed: false })).toBe(true);
  expect(act("dismiss_emergency", { expected_revision: 3 })).toBe(false);
  expect(act("dismiss_emergency", { expected_generation: 3 })).toBe(true);
  expect(act("dismiss_emergency", { expected_generation: 0 })).toBe(false);
  expect(act("park", { expected_generation: 3 })).toBe(false);
  for (const action of ["park", "dismiss_emergency"]) {
    expect(act(action, { brief: "Later" })).toBe(false);
    expect(act(action, { reuse_thread: true })).toBe(false);
  }

  const digests = Schema.is(AgentTools.DigestInput);
  for (const [window_hours, valid] of [
    [1, true],
    [168, true],
    [0, false],
    [169, false],
    [1.5, false],
  ] as const)
    expect(digests({ window_hours })).toBe(valid);
});

it.effect("parks tasks and dismisses emergencies with operator credentials only", () =>
  Effect.gen(function* () {
    const { tools, requests, bind } = yield* makeToolsHarness();
    const sent = () => requests.filter((r) => r.path.startsWith("/v1/tasks/"));

    yield* tools.interveneTask(caller, { taskId: "job", action: "park", reason: "Later" });
    expect(sent()).toMatchObject([
      { method: "GET", path: "/v1/tasks/job?detail=summary", auth: "Bearer operator" },
      {
        method: "POST",
        path: "/v1/tasks/job/transition",
        auth: "Bearer operator",
        body: { expected_revision: 7, state: "parked", reason: "Later" },
      },
    ]);
    requests.length = 0;
    yield* tools.interveneTask(caller, { taskId: "job", action: "park", expected_revision: 3 });
    expect(sent().map((r) => r.body)).toEqual([{ expected_revision: 3, state: "parked" }]);

    for (const [input, body] of [
      [{}, {}],
      [{ dismissed: false }, { dismissed: false }],
    ] as const) {
      yield* tools.interveneTask(caller, { taskId: "job", action: "dismiss_emergency", ...input });
      expect(requests.at(-1)).toEqual({
        method: "POST",
        path: "/v1/tasks/job/emergency/dismiss",
        auth: "Bearer operator",
        body,
      });
    }

    yield* bind();
    requests.length = 0;
    for (const action of ["park", "dismiss_emergency"] as const)
      expect(
        yield* tools.interveneTask(caller, { taskId: "job", action }).pipe(Effect.flip),
      ).toMatchObject({ _tag: "FactoryError", status: 403, code: "forbidden" });
    expect(requests).toEqual([]);
    // A leased turn keeps its own interventions, with its lease proof.
    yield* tools.interveneTask(caller, { taskId: "job", action: "unpause", reason: "Fixed" });
    expect(requests.at(-1)).toMatchObject({
      path: "/v1/tasks/job/intervene",
      auth: "Bearer worker",
      body: { action: "unpause", reason: "Fixed", lease_id: "lease", fencing_token: 17 },
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("edits and answers with a grant only through operator credentials", () =>
  Effect.gen(function* () {
    const { tools, requests, bind } = yield* makeToolsHarness();
    const grant = { execution_grant: "autonomous_to_done" as const };
    const edit = { taskId: "job", expected_revision: 7, ...grant };
    yield* tools.editTask(caller, edit);
    expect(requests.at(-1)).toEqual({
      method: "PATCH",
      path: "/v1/tasks/job",
      auth: "Bearer operator",
      body: { expected_revision: 7, ...grant },
    });
    const reply = { message: "Go ahead", reply_intent: "approve" as const, ...grant };
    yield* tools.replyTask(caller, { taskId: "job", ...reply });
    expect(requests.at(-1)).toMatchObject({ auth: "Bearer operator", body: reply });

    yield* bind();
    requests.length = 0;
    expect(yield* tools.editTask(caller, edit).pipe(Effect.flip)).toMatchObject({ status: 403 });
    expect(requests).toEqual([]);
    // Withholding the grant needs no more than the lease.
    yield* tools.editTask(caller, { ...edit, execution_grant: "none" });
    expect(requests.at(-1)).toMatchObject({
      auth: "Bearer worker",
      body: { execution_grant: "none", lease_id: "lease" },
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("dismisses only the emergency generation the caller read", () =>
  Effect.gen(function* () {
    const { tools, requests, control } = yield* makeToolsHarness();
    const dismiss = { taskId: "job", action: "dismiss_emergency" as const, expected_generation: 3 };
    const dismissals = () => requests.filter((r) => r.path.endsWith("/emergency/dismiss"));
    for (const generation of [undefined, 4]) {
      control.generation = generation;
      expect(yield* tools.interveneTask(caller, dismiss).pipe(Effect.flip)).toMatchObject({
        status: 409,
        message: "This incident moved to a new generation. Refresh before acting.",
      });
    }
    expect(dismissals()).toEqual([]);
    control.generation = 3;
    yield* tools.interveneTask(caller, dismiss);
    expect(dismissals().map((r) => r.body)).toEqual([{ expected_generation: 3 }]);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("reads the digest, lists Glances on request and forwards autonomy on new tasks", () =>
  Effect.gen(function* () {
    const { tools, requests } = yield* makeToolsHarness();
    yield* tools.digest({});
    yield* tools.digest({ window_hours: 48 });
    yield* tools.listTasks({ state: "done", include_telemetry: true });
    expect(requests.slice(-3).map((r) => r.path)).toEqual([
      "/v1/digest",
      "/v1/digest?window_hours=48",
      "/v1/tasks?state=done&include_telemetry=true",
    ]);

    const task = {
      title: "Fix pickup",
      brief: "Restore pickup",
      acceptance: "Pickup works",
      lane: "repair" as const,
      autonomy: "auto" as const,
      execution_grant: "none" as const,
    };
    for (const start of [{ autoStart: false }, { auto_start: false }]) {
      yield* tools.createTask(caller, { ...task, ...start });
      expect(requests.at(-1)?.body).toMatchObject({ ...task, auto_start: false });
      expect(requests.at(-1)?.body).not.toHaveProperty("autoStart");
    }
    yield* tools.createTask(caller, task);
    expect(requests.at(-1)?.body).not.toHaveProperty("auto_start");
    // Operator chats can grant autonomous execution explicitly.
    yield* tools.createTask(caller, {
      ...task,
      autonomy: "human",
      execution_grant: "autonomous_to_done",
    });
    expect(requests.at(-1)?.body.execution_grant).toBe("autonomous_to_done");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("forbids non-operator callers from elevating execution_grant on new tasks", () =>
  Effect.gen(function* () {
    const { tools, requests, bind } = yield* makeToolsHarness();
    const autoTask = {
      title: "Fix pickup",
      brief: "Restore pickup",
      acceptance: "Pickup works",
      lane: "repair" as const,
      autonomy: "auto" as const,
    };

    // A leased worker cannot grant the runway, but must not withhold it from auto work either:
    // Factory derives the grant from the autonomy.
    yield* bind({ role: "plan" });
    requests.length = 0;
    expect(
      yield* tools
        .createTask(caller, {
          title: "Human follow-up",
          brief: "Check it",
          autonomy: "human",
          execution_grant: "autonomous_to_done",
        })
        .pipe(Effect.flip),
    ).toMatchObject({ _tag: "FactoryError", status: 403, code: "forbidden" });
    expect(requests).toEqual([]);

    yield* tools.createTask(caller, autoTask);
    expect(requests.at(-1)?.body).toMatchObject(autoTask);
    expect(requests.at(-1)?.body).not.toHaveProperty("execution_grant");
    yield* tools.createTask(caller, { ...autoTask, execution_grant: "none" });
    expect(requests.at(-1)?.body.execution_grant).toBe("none");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each([
  {
    role: "execute",
    input: {
      ending: "needs_human" as const,
      question: "Roll back?",
      pause_kind: "mess_report" as const,
      what_broke: "Writes fail",
      blast_radius: "acme/repo",
    },
    body: { pause_kind: "mess_report", what_broke: "Writes fail", blast_radius: "acme/repo" },
  },
  {
    role: "review",
    input: {
      ending: "repair" as const,
      findings: [
        {
          file: "src/check.ts",
          line: 3,
          repro: "Run checks",
          fix_plan: "Restore guard",
          root_cause_class: "missing_guard",
          versus_base: "introduced" as const,
          disposition: "block_merge" as const,
        },
        {
          file: "src/check.ts",
          line: 9,
          repro: "Check flag",
          fix_plan: "Gate rollout",
          versus_base: "worsened" as const,
          disposition: "block_enablement" as const,
        },
      ] as const,
      review_extension_reason: "One narrow fix remains",
    },
    body: {
      extend_review_round: true,
      extension_reason: "One narrow fix remains",
      findings: [
        {
          file: "src/check.ts",
          line: 3,
          repro: "Run checks",
          fix_plan: "Restore guard",
          root_cause_class: "missing_guard",
          versus_base: "introduced",
          disposition: "block_merge",
        },
        {
          file: "src/check.ts",
          line: 9,
          repro: "Check flag",
          fix_plan: "Gate rollout",
          versus_base: "worsened",
          disposition: "block_enablement",
        },
      ],
    },
  },
  {
    role: "review",
    input: {
      ending: "approve" as const,
      findings: [
        {
          file: "src/check.ts",
          line: 12,
          repro: "Preexisting cleanup",
          fix_plan: "Follow up later",
          root_cause_class: "cleanup",
          versus_base: "preexisting" as const,
          disposition: "note" as const,
        },
      ] as const,
    },
    body: {
      ending: "approve",
      findings: [
        {
          file: "src/check.ts",
          line: 12,
          repro: "Preexisting cleanup",
          fix_plan: "Follow up later",
          root_cause_class: "cleanup",
          versus_base: "preexisting",
          disposition: "note",
        },
      ],
    },
  },
])("sends $input.ending in the terms Factory accepts", ({ role, input, body }) =>
  Effect.gen(function* () {
    const { tools, requests, bind } = yield* makeToolsHarness();
    yield* bind({ role });
    yield* tools.endTurn(caller, input);
    expect(requests.at(-1)?.body).toMatchObject(body);
    expect(requests.at(-1)?.body).not.toHaveProperty("review_extension_reason");
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "syncs bound emergency thread titles on editTask, preserves ordinary tasks, and isolates sync failures",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      let editResponse: Record<string, unknown> = {
        id: "job",
        revision: 4,
        title: "Renamed ordinary task",
        is_emergency: false,
      };
      const url = yield* serveFactory((req) => {
        if (req.url?.endsWith("/reconcile")) {
          return HttpServerResponse.jsonUnsafe({
            draining: false,
            ownership_uncertain: false,
            leases: [],
          });
        }
        if (req.url?.endsWith("/validate")) {
          return HttpServerResponse.jsonUnsafe({
            ownership: "owned",
            lease_expires_at: deadline,
          });
        }
        if (req.method === "PATCH") return HttpServerResponse.jsonUnsafe(editResponse);
        return HttpServerResponse.jsonUnsafe({ id: "job", revision: 3 });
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
      yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
        VALUES(${caller},${environmentId},'job','lease',17,2,'auto','work/test','active','{}')`;

      const dispatched: object[] = [];
      let failDispatch = false;
      const orchestratorLayer = Layer.effect(
        Orchestrator.OrchestratorV2,
        Effect.map(Orchestrator.OrchestratorV2, (real) =>
          Orchestrator.OrchestratorV2.of({
            ...real,
            dispatch: (cmd) => {
              if (failDispatch) return Effect.die("orchestrator unavailable");
              dispatched.push(cmd);
              return Effect.succeed({ sequence: dispatched.length, storedEvents: [] });
            },
          }),
        ),
      ).pipe(Layer.provideMerge(threadManagementLayer));
      const tools = yield* AgentTools.make.pipe(
        Effect.provide(
          Layer.mergeAll(
            orchestratorLayer,
            Layer.succeed(Authority.FactoryAuthority, factory),
            Layer.succeed(SqlClient.SqlClient, sql),
            Layer.succeed(HostProcess.Environment, {}),
            Layer.succeed(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }),
            FileSystem.layerNoop({}),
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

      // Ordinary non-emergency task edit leaves bound thread title untouched.
      yield* tools.editTask(caller, {
        taskId: "job",
        title: "Renamed ordinary task",
        expected_revision: 3,
      });
      expect(dispatched).toEqual([]);

      // Emergency task edit syncs cleaned plain-English title to bound threads.
      editResponse = {
        id: "job",
        revision: 5,
        title: "Production incident: Workers stalled (worker_stall)",
        is_emergency: true,
      };
      const updated = yield* tools.editTask(caller, {
        taskId: "job",
        title: "Production incident: Workers stalled (worker_stall)",
        expected_revision: 4,
      });
      expect(updated.id).toBe("job");
      expect(dispatched).toEqual([
        expect.objectContaining({
          type: "thread.metadata.update",
          threadId: caller,
          commandId: CommandId.make(`factory:title:job:4:${caller}`),
          title: "Workers stalled",
        }),
      ]);

      // Dispatch failure after committed edit is logged and isolated so editTask still succeeds.
      failDispatch = true;
      const resilient = yield* tools.editTask(caller, {
        taskId: "job",
        title: "Production incident: Still syncing (worker_stall)",
        expected_revision: 5,
      });
      expect(resilient.id).toBe("job");
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);
