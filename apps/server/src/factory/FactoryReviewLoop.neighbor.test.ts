import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ModelSelection } from "@t3tools/contracts/modelSelection";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ProcessRunner } from "../processRunner.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Workflows from "../workflows/Workflows.ts";
import * as AgentTools from "./AgentTools.ts";
import * as Authority from "./FactoryAuthority.ts";
import { prepareHumanChat } from "./FactoryClaims.ts";
import { FactoryClient } from "./FactoryClient.ts";
import * as Pull from "./FactoryPullRunner.ts";
import {
  environmentId,
  successfulProcess,
  thread,
  threadLaunchLayer,
  threadManagementLayer,
  time,
} from "./factory.testkit.ts";

const neighborUrl = process.env.FACTORY_NEIGHBOR_URL;
const workerToken = process.env.FACTORY_NEIGHBOR_WORKER_TOKEN ?? "worker-token";
const operatorToken = process.env.FACTORY_NEIGHBOR_OPERATOR_TOKEN ?? "operator-token";
const controlUrl = process.env.FACTORY_NEIGHBOR_CONTROL_URL;

const SHA1 = "1111111111111111111111111111111111111111";
const SHA2 = "2222222222222222222222222222222222222222";
const SHA3 = "3333333333333333333333333333333333333333";

const controlRequest = (method: "GET" | "POST", path: string, body?: object) =>
  Effect.gen(function* () {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const response = yield* client.execute(
      HttpClientRequest.make(method)(`${controlUrl}${path}`, {
        headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: yield* HttpBody.json(body) }),
      }),
    );
    if (response.status !== 200) {
      return yield* Effect.die(`control ${method} ${path} failed: ${response.status}`);
    }
    return (yield* response.json) as Record<string, unknown>;
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer), Effect.orDie);

const controlPost = (path: string, body?: object) => controlRequest("POST", path, body ?? {});

const openEmergency = (url: string, body: object) =>
  Effect.gen(function* () {
    const client = HttpClient.withScope(yield* HttpClient.HttpClient);
    const response = yield* client.execute(
      HttpClientRequest.post(`${url}/v1/intake/emergency`, {
        headers: { Authorization: `Bearer ${operatorToken}` },
        body: yield* HttpBody.json(body),
      }),
    );
    const receipt = yield* response.json;
    if (response.status >= 300)
      return yield* Effect.die(`emergency intake failed: ${JSON.stringify(receipt)}`);
    return receipt as { task_id: string };
  }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer), Effect.orDie);

const controlComments = () =>
  controlRequest("GET", "/comments").pipe(
    Effect.map((data) => (data.comments as string[] | undefined) ?? []),
  );

const makeRuntime = Effect.fnUntraced(function* (url: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`INSERT INTO projection_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
    VALUES('app','app',${import.meta.dirname},'[]',${time},${time})`;
  const workerClient = new FactoryClient(url, workerToken);
  const operatorClient = new FactoryClient(url, operatorToken);
  const factory = yield* Authority.make(workerClient, environmentId, 4, "t3-lab", operatorClient);

  interface LaunchRecord {
    threadId: string;
    runtimeMode?: string;
    modelSelection?: ModelSelection;
    initialText: string;
  }
  interface DispatchRecord {
    type: string;
    threadId?: string;
    text?: string;
    runtimeMode?: string;
    modelSelection?: ModelSelection;
  }

  const launches: LaunchRecord[] = [];
  const dispatches: DispatchRecord[] = [];

  const launcher = yield* Pull.makeLauncher.pipe(
    Effect.provide(
      Layer.mergeAll(
        threadLaunchLayer((input) =>
          Effect.gen(function* () {
            const id = input.threadId!;
            launches.push({
              threadId: String(id),
              ...(input.runtimeMode ? { runtimeMode: input.runtimeMode } : {}),
              ...(input.modelSelection ? { modelSelection: input.modelSelection } : {}),
              initialText: input.initialMessage?.text ?? "",
            });
            yield* thread(String(id));
            if (input.runtimeMode) {
              yield* sql`UPDATE orchestration_v2_projection_threads SET runtime_mode=${input.runtimeMode} WHERE thread_id=${String(id)}`;
            }
            return {
              threadId: id,
              resumed: false,
              projection: idleThreadProjection(liveThreadShell(id)),
            };
          }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.orDie),
        ),
        ServerSettingsService.layerTest({}),
        NodeFileSystem.layer,
        Layer.succeed(SqlClient.SqlClient, sql),
      ),
    ),
  );

  const runner = yield* Pull.make(
    factory,
    (cmd) => {
      dispatches.push({
        type: cmd.type,
        ...("threadId" in cmd ? { threadId: String(cmd.threadId) } : {}),
        ...("text" in cmd && typeof cmd.text === "string" ? { text: cmd.text } : {}),
        ...("runtimeMode" in cmd && typeof cmd.runtimeMode === "string"
          ? { runtimeMode: cmd.runtimeMode }
          : {}),
        ...("modelSelection" in cmd && cmd.modelSelection
          ? { modelSelection: cmd.modelSelection as ModelSelection }
          : {}),
      });
      return Effect.succeed({ sequence: dispatches.length, storedEvents: [] });
    },
    launcher,
  ).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.succeed(ServerSettingsService, yield* ServerSettingsService),
        Layer.succeed(ProcessRunner, {
          run: ({ args }) =>
            Effect.succeed(
              args[0] === "rev-parse"
                ? {
                    ...successfulProcess,
                    stdout: "\n/repo/.git/worktrees/review\n/repo/.git\n",
                  }
                : successfulProcess,
            ),
        }),
        NodeFileSystem.layer,
      ),
    ),
  );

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
        ServerSettingsService.layerTest({}),
        Layer.succeed(Workflows.Workflows, Workflows.disabled),
        threadLaunchLayer(() => Effect.die("Unexpected launch")),
        Layer.succeed(ServerEnvironmentIdentity, {
          getEnvironmentId: Effect.succeed(environmentId),
        }),
      ),
    ),
  );

  return { sql, workerClient, operatorClient, factory, launches, dispatches, runner, tools };
});

const runtimeLayer = Layer.mergeAll(
  Sqlite.layerMemory,
  ServerSettingsService.layerTest({}),
  NodeFileSystem.layer,
  Layer.succeed(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }),
);

if (!neighborUrl || !controlUrl) {
  it("requires FACTORY_NEIGHBOR_URL to run real Factory + T3 review loop", () => {
    expect(neighborUrl).toBeUndefined();
  });
} else {
  it.effect(
    "real Factory + real T3: ship -> review (fresh chat) -> repair (builder chat) -> re-review (reviewer chat) -> approve (/merge pinned SHA) & head movement voids approval",
    () =>
      Effect.gen(function* () {
        const { workerClient, operatorClient, factory, launches, dispatches, runner, tools } =
          yield* makeRuntime(neighborUrl);

        // 1. Configure live Postgres review policy (enforce mode + path glob rule) via real HTTP API.
        yield* operatorClient.updateReviewConfig({
          version: 1,
          default_mode: "off",
          repos: {
            "org/app": {
              mode: "enforce",
              default_depth: "standard",
              default_timeout_seconds: 600,
              default_registry_role: "factory.review",
              rules: [
                {
                  paths: ["internal/store/**"],
                  depth: "deep",
                  timeout_seconds: 900,
                  registry_role: "factory.review",
                },
              ],
            },
          },
        });

        // 2. Create real task in Factory (auto_start + starter_turn=execute).
        const created = yield* operatorClient.createTask({
          title: "Real neighbor review loop test",
          source_kind: "agent",
          source_key: "neighbor-review-loop-1",
          created_by: "dan",
          autonomy: "auto",
          lane: "product",
          priority: "p1",
          repo: "org/app",
          brief: "Update internal/store/v3.go cleanly.",
          acceptance: "Tests pass and review approves.",
          starter_turn: "execute",
          auto_start: true,
        });
        const taskId = created.id;

        // 3. Turn 1 (execute, builder): T3 claims & launches builder chat.
        yield* runner.tick();
        expect(launches).toHaveLength(1);
        const builderThreadId = launches[0]!.threadId;
        const builderBinding = yield* factory.binding(builderThreadId);
        expect(builderBinding).toBeDefined();
        expect(builderBinding!.state).toBe("active");

        // Record that Astra (codex:gpt-6.3-astra) built this turn via real heartbeat.
        yield* workerClient.heartbeat(builderBinding!.lease_id, {
          ...factory.fence(builderBinding!),
          seq: builderBinding!.seq + 1,
          run_status: "running",
          provider_id: "codex",
          model_id: "gpt-6.3-astra",
          acknowledged_commands: [],
        });

        // Align fake GitHub branch with the builder's branch and ship PR #42 at SHA1.
        yield* controlPost("/pr-head", { head_sha: SHA1, branch: builderBinding!.branch_name });
        const ship1 = yield* tools.endTurn(ThreadId.make(builderThreadId), {
          ending: "ship",
          pr_number: 42,
          pr_url: "https://github.com/org/app/pull/42",
          head_sha: SHA1,
        });
        expect(ship1.ending).toBe("ship");
        expect(ship1.task.delivery_stage).toBe("awaiting_review");
        expect(ship1.task.state).toBe("ready");
        expect(yield* controlComments()).toEqual([]);

        // 4. Turn 2 (initial review): T3 claims -> FRESH linked chat, no push credentials, cross-provider (Opus 5.5).
        yield* runner.tick();
        expect(launches).toHaveLength(2);
        const reviewLaunch = launches[1]!;
        const reviewerThreadId = reviewLaunch.threadId;
        expect(reviewerThreadId).not.toBe(builderThreadId);
        expect(reviewLaunch.runtimeMode).toBe("full-access");
        expect(reviewLaunch.initialText).toContain("read-only code review turn");
        expect(reviewLaunch.initialText).toContain(builderThreadId);
        expect(reviewLaunch.initialText).toContain("PR #42");
        expect(reviewLaunch.initialText).toContain(SHA1);
        expect(reviewLaunch.initialText).toContain("Depth: deep");
        expect(reviewLaunch.initialText).toContain("internal/store/v3.go");
        // Cross-provider rule: Astra-built -> Opus 5.5 reviews (NOT codex, NOT Fable 5.2).
        expect(reviewLaunch.modelSelection?.instanceId).toBe("claudeAgent");
        expect(reviewLaunch.modelSelection?.model).toBe("claude-opus-5-5");

        const reviewBinding = yield* factory.binding(reviewerThreadId);
        expect(reviewBinding).toBeDefined();
        const reviewClaim = yield* Authority.readClaim(reviewBinding!);
        expect(Authority.canShip(reviewClaim)).toBe(false);
        expect(yield* Authority.sessionVariables(reviewBinding!, neighborUrl)).toBeUndefined();
        // Server + client both reject ship on review turns.
        const shipOnReview = yield* Effect.exit(
          tools.endTurn(ThreadId.make(reviewerThreadId), {
            ending: "ship",
            pr_number: 42,
            pr_url: "https://github.com/org/app/pull/42",
            head_sha: SHA1,
          }),
        );
        expect(shipOnReview._tag).toBe("Failure");

        // Reviewer ends with structured proof-gated `repair`.
        const review1End = yield* tools.endTurn(ThreadId.make(reviewerThreadId), {
          ending: "repair",
          reviewed_head_sha: SHA1,
          summary: "Missing nil check on store path",
          finding: {
            file: "internal/store/v3.go",
            line: 42,
            repro: "Pass empty repo string to claimReadyV3; panics on dereference.",
            fix_plan: "Guard empty repo before dereferencing policy map.",
            severity: "p1",
          },
        });
        expect(review1End.ending).toBe("repair");
        expect(review1End.task.state).toBe("ready");

        // 5. Turn 3 (repair): T3 claims -> RESUMES BUILDER CHAT (not reviewer chat, not a fresh chat!).
        const launchesBeforeRepair = launches.length;
        const dispatchesBeforeRepair = dispatches.length;
        yield* runner.tick();
        expect(launches).toHaveLength(launchesBeforeRepair);
        const repairDispatch = dispatches
          .slice(dispatchesBeforeRepair)
          .find((d) => d.type === "message.dispatch");
        expect(repairDispatch).toBeDefined();
        expect(repairDispatch!.threadId).toBe(builderThreadId);
        expect(repairDispatch!.text).toContain("internal/store/v3.go:42");

        // Builder pushes SHA2 and re-ships on the same branch.
        const repairBinding = yield* factory.binding(builderThreadId);
        expect(repairBinding).toBeDefined();
        yield* workerClient.heartbeat(repairBinding!.lease_id, {
          ...factory.fence(repairBinding!),
          seq: repairBinding!.seq + 1,
          run_status: "running",
          provider_id: "codex",
          model_id: "gpt-6.3-astra",
          acknowledged_commands: [],
        });
        yield* controlPost("/pr-head", { head_sha: SHA2, branch: repairBinding!.branch_name });
        const ship2 = yield* tools.endTurn(ThreadId.make(builderThreadId), {
          ending: "ship",
          pr_number: 42,
          pr_url: "https://github.com/org/app/pull/42",
          head_sha: SHA2,
        });
        expect(ship2.ending).toBe("ship");
        expect(ship2.task.delivery_stage).toBe("awaiting_review");
        expect(ship2.task.state).toBe("ready");

        // 6. Turn 4 (re-review): T3 claims -> RESUMES REVIEWER CHAT (not builder chat, not a fresh chat!).
        const launchesBeforeReReview = launches.length;
        const dispatchesBeforeReReview = dispatches.length;
        yield* runner.tick();
        expect(launches).toHaveLength(launchesBeforeReReview);
        const reReviewDispatch = dispatches
          .slice(dispatchesBeforeReReview)
          .find((d) => d.type === "message.dispatch");
        expect(reReviewDispatch).toBeDefined();
        expect(reReviewDispatch!.threadId).toBe(reviewerThreadId);
        expect(reReviewDispatch!.text).toContain("Do not move goalposts");
        expect(reReviewDispatch!.text).toContain(SHA2);
        expect(reReviewDispatch!.text).toContain("Round 1/2");

        // Reviewer approves exact SHA2 with follow-up note (must NOT spawn extra tasks!).
        const approve1 = yield* tools.endTurn(ThreadId.make(reviewerThreadId), {
          ending: "approve",
          reviewed_head_sha: SHA2,
          summary: "Finding fixed, no regressions.",
          follow_up_notes: ["Optional cleanup: extract helper later"],
        });
        expect(approve1.ending).toBe("approve");
        expect(approve1.task.state).toBe("waiting_release");
        expect(approve1.task.delivery_stage).toBe("enqueue_pending");

        const commentsAfterApprove1 = yield* controlComments();
        expect(commentsAfterApprove1).toHaveLength(1);
        expect(commentsAfterApprove1[0]).toContain(`/merge ${SHA2}`);

        // Verify zero extra P2 tasks were silently spawned.
        const allTasks = yield* operatorClient.listTasks({});
        expect(allTasks.items).toHaveLength(1);
        expect(allTasks.items[0]!.id).toBe(taskId);

        // 7. Head movement voids prior approval and re-triggers review in reviewer chat!
        yield* controlPost("/pr-head", { head_sha: SHA3 });
        yield* controlPost("/poll");

        const afterMove = yield* operatorClient.inspectTask(taskId, "summary");
        expect(afterMove.state).toBe("ready");
        expect(afterMove.delivery_stage).toBe("awaiting_review");

        const dispatchesBeforeHeadMoveReview = dispatches.length;
        yield* runner.tick();
        expect(launches).toHaveLength(launchesBeforeReReview);
        const headMoveDispatch = dispatches
          .slice(dispatchesBeforeHeadMoveReview)
          .find((d) => d.type === "message.dispatch");
        expect(headMoveDispatch).toBeDefined();
        expect(headMoveDispatch!.threadId).toBe(reviewerThreadId);
        expect(headMoveDispatch!.text).toContain(SHA3);

        // Approve SHA3 -> /merge <SHA3> posted!
        const approve2 = yield* tools.endTurn(ThreadId.make(reviewerThreadId), {
          ending: "approve",
          reviewed_head_sha: SHA3,
          summary: "Head move verified.",
        });
        expect(approve2.ending).toBe("approve");
        expect(approve2.task.state).toBe("waiting_release");
        expect(approve2.task.delivery_stage).toBe("enqueue_pending");

        const commentsAfterApprove2 = yield* controlComments();
        expect(commentsAfterApprove2).toHaveLength(2);
        expect(commentsAfterApprove2[1]).toContain(`/merge ${SHA3}`);
      }).pipe(Effect.provide(runtimeLayer)),
  );

  it.effect(
    "real Factory + real T3: a chat message resumes a waiting emergency on a new lease",
    () =>
      Effect.gen(function* () {
        const { sql, workerClient, operatorClient, factory, launches, runner, tools } =
          yield* makeRuntime(neighborUrl);

        // Only emergency intake opens an emergency. A starter turn alone leaves an ordinary task.
        const { task_id: emergencyId } = yield* openEmergency(neighborUrl, {
          title: "Example outage",
          brief: "Contain the outage.",
          incident_key: "neighbor-incident-1",
          generation: 1,
        });
        const { id: repairId } = yield* operatorClient.createTask({
          title: "Example repair",
          source_kind: "agent",
          source_key: "neighbor-repair-1",
          created_by: "dan",
          autonomy: "auto",
          lane: "repair",
          priority: "p0",
          repo: "org/app",
          brief: "Repair the outage.",
          acceptance: "The outage is contained.",
          parent_emergency_task_id: emergencyId,
          starter_turn: "execute",
          auto_start: true,
        });
        yield* runner.tick();
        const threadOf = Effect.fnUntraced(function* (taskId: string) {
          for (const { threadId } of launches)
            if ((yield* factory.binding(threadId))?.factory_task_id === taskId) return threadId;
          return yield* Effect.die(`${taskId} was not launched`);
        });
        const emergencyThreadId = ThreadId.make(yield* threadOf(emergencyId));
        const repairBinding = (yield* factory.binding(yield* threadOf(repairId)))!;
        const first = (yield* factory.binding(emergencyThreadId))!;
        expect((yield* Authority.readClaim(first)).turn).toMatchObject({
          role: "emergency",
          turn_seq: 1,
        });

        yield* tools.endTurn(emergencyThreadId, { ending: "wait", wait_on_tasks: [repairId] });
        expect(yield* operatorClient.inspectTask(emergencyId, "summary")).toMatchObject({
          state: "waiting_release",
          is_emergency: true,
          wait_for: { kind: "tasks", task_ids: [repairId] },
        });
        expect((yield* factory.binding(emergencyThreadId))?.state).toBe("stopped");
        expect((yield* operatorClient.inspectTask(repairId, "summary")).state).toBe("running");

        const prepared = yield* prepareHumanChat(
          factory,
          sql,
          emergencyThreadId,
          { id: "human-followup-1", text: "Run recovery now" },
          2,
        );
        expect(prepared).toMatchObject({
          kind: "turn",
          turn: { task_id: emergencyId, role: "emergency", turn_seq: 2 },
          priorWaitTasks: [repairId],
        });
        const resumed = (yield* factory.binding(emergencyThreadId))!;
        expect(resumed).toMatchObject({ state: "active", factory_task_id: emergencyId });
        expect(resumed.lease_id).not.toBe(first.lease_id);
        expect(yield* Authority.sessionVariables(resumed, neighborUrl)).toMatchObject({
          FACTORY_TASK_ID: emergencyId,
          FACTORY_LEASE_ID: resumed.lease_id,
          FACTORY_FENCING_TOKEN: String(resumed.fencing_token),
          FACTORY_ATTEMPT: String(resumed.attempt_num),
        });
        const active = yield* operatorClient.inspectTask(emergencyId, "full");
        expect(active.state).toBe("running");
        expect(active.turns.at(-1)).toMatchObject({
          role: "emergency",
          turn_seq: 2,
          state: "active",
          thread_id: emergencyThreadId,
        });

        // The repair keeps its own lease, and Factory still honours it.
        expect((yield* operatorClient.inspectTask(repairId, "summary")).state).toBe("running");
        expect(
          (yield* workerClient.validate(repairBinding.lease_id, factory.fence(repairBinding)))
            .ownership,
        ).toBe("owned");

        const ended = yield* tools.endTurn(emergencyThreadId, {
          ending: "done",
          outcome: "completed",
        });
        expect(ended).toMatchObject({ ending: "done", task: { id: emergencyId, state: "done" } });
      }).pipe(Effect.provide(runtimeLayer)),
  );
}
