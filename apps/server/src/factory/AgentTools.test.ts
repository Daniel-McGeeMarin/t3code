import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import { HttpServerResponse } from "effect/http";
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
    if (req.method === "PATCH" && path === "/v1/tasks/job") {
      control.revision += 1;
      return send({ id: "job", revision: control.revision, state: "unstarted", ...body });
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
  yield* thread(caller);
  const bind = () =>
    sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES(${caller},${environmentId},'job','lease',17,2,'auto','work/test','active',${JSON.stringify({ lease_id: "lease", fencing_token: 17, disallowed_tools: [], turn: { id: "current", task_id: "job" } })})`;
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
  return { tools, requests, control, bind };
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

it.effect("requires operator credentials for depends_on, reparent, and merge", () =>
  Effect.gen(function* () {
    const { tools, requests } = yield* makeToolsHarness({ operator: false });
    const err = yield* tools
      .editTask(caller, { taskId: "job", expected_revision: 7, depends_on: ["a"] })
      .pipe(Effect.flip);
    expect(err).toMatchObject({ _tag: "FactoryError", status: 403 });
    expect(err.message).toContain("operator credentials");
    expect(requests.filter((r) => r.path.startsWith("/v1/tasks/"))).toHaveLength(0);
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
