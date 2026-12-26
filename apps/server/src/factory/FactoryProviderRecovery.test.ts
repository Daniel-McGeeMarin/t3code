import { expect, it } from "@effect/vitest";
import { type OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { HttpServerResponse } from "effect/http";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ProcessRunner } from "../processRunner.ts";
import * as Authority from "./FactoryAuthority.ts";
import { FactoryClient, type Heartbeat } from "./FactoryClient.ts";
import * as Pull from "./FactoryPullRunner.ts";
import {
  deadline,
  environmentId,
  serveFactory,
  successfulProcess,
  thread,
  time,
} from "./factory.testkit.ts";

const threadId = ThreadId.make("work");
const primary = {
  instanceId: "first",
  model: "large",
  options: [
    { id: "serviceTier", value: "priority" },
    { id: "tools", value: true },
  ],
};
const chain = [
  { provider: "first", model: "large" },
  { provider: "second", model: "paused" },
  { provider: "third", model: "small", options: { effort: "high", tools: false } },
];
const policy = {
  backoff_seconds: [30, 300],
  skip_backoff_on: ["usage_limit", "permission_error", "validation_error"],
  downgrade_priority_on_speed_unavailable: true,
  circuit_breaker_threshold: 2,
  circuit_breaker_cooldown_seconds: 300,
};
const setup = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const beats: Heartbeat[] = [];
  const messages: Extract<OrchestrationV2Command, { type: "message.dispatch" }>[] = [];
  const control = { offline: false, cancel: false, failReceipt: false };
  const url = yield* serveFactory((req, text) => {
    const body = JSON.parse(text || "{}");
    const send = HttpServerResponse.jsonUnsafe;
    if (req.url.endsWith("/reconcile"))
      return send({
        draining: false,
        ownership_uncertain: false,
        leases: [{ lease_id: "lease", ownership: "owned", lease_expires_at: deadline }],
      });
    if (req.url.endsWith("/validate"))
      return send({ ownership: "owned", lease_expires_at: deadline });
    if (req.url.endsWith("/heartbeat")) {
      beats.push(body);
      if (control.failReceipt) return send({ message: "offline" }, { status: 503 });
      return send({
        accepted_seq: body.seq,
        commands: control.cancel
          ? [{ command_id: "stop", kind: "cancel", reason: "cancelled" }]
          : [],
        lease_expires_at: deadline,
      });
    }
    if (req.url === "/v1/agents/config" && !control.offline)
      return send({
        config: { version: 1, retry_policy: policy, roles: {} },
        updated_at: null,
        providers: [
          {
            provider_id: "second:paused",
            status: "paused",
            resets_at: null,
            last_error: null,
            alert_sent_at: null,
            updated_at: time,
          },
        ],
      });
    return send({ message: "unavailable" }, { status: 503 });
  });
  const client = new FactoryClient(url, "worker");
  yield* thread(threadId);
  const claim = {
    lease_id: "lease",
    fencing_token: 1,
    turn: { id: "turn", task_id: "task" },
    disallowed_tools: [],
    provider_chain: chain,
  };
  yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
    VALUES(${threadId},${environmentId},'task','lease',1,1,'auto','work','active',${JSON.stringify(claim)})`;
  const sent = yield* Effect.forEach([0, 1, 2, 3], () => Deferred.make<void>());
  const restart = Effect.gen(function* () {
    const factory = yield* Authority.make(client, environmentId);
    yield* factory.reconcile();
    return yield* Pull.make(
      factory,
      (cmd) =>
        Effect.gen(function* () {
          if (cmd.type === "message.dispatch") {
            messages.push(cmd);
            yield* Deferred.succeed(sent[messages.length - 1]!, undefined);
          }
          return { sequence: messages.length, storedEvents: [] };
        }),
      () => Effect.die("unexpected launch"),
    ).pipe(Effect.provideService(ProcessRunner, { run: () => Effect.succeed(successfulProcess) }));
  });
  const fail = (
    n: number,
    failure: object = { class: "transport_error", retryable: true, message: "Lost connection" },
  ) =>
    Effect.gen(function* () {
      const last = messages.at(-1);
      const modelSelection = last?.modelSelection ?? primary;
      const payload = {
        userMessageId: last?.messageId ?? "request",
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
      };
      const id = "run-" + n;
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,completed_at,payload_json)
      VALUES(${id},${threadId},${n},'first','failed',${time},${time},${JSON.stringify(payload)})`;
      yield* sql`INSERT INTO orchestration_v2_projection_turn_items(turn_item_id,thread_id,run_id,ordinal,type,status,updated_at,payload_json)
      VALUES(${"error-" + n},${threadId},${id},1,'error','failed',${time},${JSON.stringify({ failure })})`;
    });
  const state = sql<{
    provider_retry_json: string | null;
  }>`SELECT provider_retry_json FROM factory_leases`.pipe(
    Effect.map((rows) => rows[0]!.provider_retry_json),
  );
  return { sql, beats, messages, fail, restart, state, control, sent, claim };
});

it.effect(
  "recovers on the original deadline after restart and fails over only after both retries",
  () =>
    Effect.gen(function* () {
      const { beats, messages, fail, restart, sent, state } = yield* setup;
      yield* fail(1);
      yield* Effect.scoped(
        Effect.gen(function* () {
          const before = yield* restart;
          yield* before.wake(threadId);
          expect(beats.at(-1)).toMatchObject({
            run_status: "retrying",
            provider_id: "first:large",
            retry_attempt: 1,
            retry_next_at: "1970-01-01T00:00:30.000Z",
          });
          yield* TestClock.adjust("10 seconds");
        }),
      );
      const runner = yield* restart;
      yield* runner.tick();
      yield* TestClock.adjust("19 seconds");
      expect(messages).toHaveLength(0);
      yield* TestClock.adjust("1 second");
      yield* Deferred.await(sent[0]!);
      expect(messages[0]).toMatchObject({
        threadId,
        modelSelection: primary,
        expectedLatestRunId: "run-1",
      });
      yield* fail(2);
      yield* runner.wake(threadId);
      expect(beats.at(-1)).toMatchObject({
        retry_attempt: 2,
        retry_next_at: "1970-01-01T00:05:30.000Z",
      });
      yield* TestClock.adjust("5 minutes");
      yield* Deferred.await(sent[1]!);
      yield* fail(3);
      yield* runner.wake(threadId);
      expect(beats.at(-1)).toMatchObject({
        run_status: "retrying",
        retry_attempt: 0,
        failed_provider_id: "first:large",
        failed_model_id: "large",
      });
      expect(messages[2]).toMatchObject({
        threadId,
        modelSelection: {
          instanceId: "third",
          model: "small",
          options: [
            { id: "effort", value: "high" },
            { id: "tools", value: false },
          ],
        },
      });
      yield* fail(4, { class: "usage_limit", message: "quota", resetAt: deadline });
      yield* runner.wake(threadId);
      expect(beats.at(-1)).toMatchObject({
        run_status: "provider_error",
        failed_provider_id: "third:small",
        reset_at: deadline,
        all_fallbacks_exhausted: true,
      });
      expect(yield* state).toBeNull();
      expect(messages).toHaveLength(3);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect("downgrades only once and keeps the other options on the same model", () =>
  Effect.gen(function* () {
    const { beats, messages, fail, restart, sent } = yield* setup;
    const runner = yield* restart;
    const speed = { class: "provider_error", message: "requested_speed_unavailable" };
    yield* fail(1, speed);
    yield* runner.wake(threadId);
    yield* TestClock.adjust("1 second");
    expect(messages).toHaveLength(0);
    yield* TestClock.adjust("1 second");
    yield* Deferred.await(sent[0]!);
    expect(messages[0]).toMatchObject({
      threadId,
      modelSelection: {
        ...primary,
        options: [primary.options[1], { id: "serviceTier", value: "default" }],
      },
    });
    yield* fail(2, speed);
    yield* runner.wake(threadId);
    expect(beats.at(-1)).toMatchObject({
      retry_attempt: 1,
      retry_next_at: "1970-01-01T00:00:32.000Z",
    });
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect(
  "replays the failed provider report before using the claim backup when config is offline",
  () =>
    Effect.gen(function* () {
      const { beats, messages, fail, restart, control } = yield* setup;
      const runner = yield* restart;
      control.offline = true;
      control.failReceipt = true;
      yield* fail(1, { class: "permission_error", retryable: false, message: "Denied" });
      yield* runner.wake(threadId);
      expect(messages).toHaveLength(0);
      control.failReceipt = false;
      yield* TestClock.adjust("6 seconds");
      yield* runner.tick();
      expect(beats[1]).toEqual(beats[0]);
      expect(messages[0]).toMatchObject({
        threadId,
        modelSelection: { instanceId: "second", model: "paused" },
      });
    }).pipe(Effect.provide(Sqlite.layerMemory)),
);

it.effect.each(["human", "revoked", "cancel"])("drops a pending retry on %s", (reason) =>
  Effect.gen(function* () {
    const { sql, messages, fail, restart, state, control } = yield* setup;
    const runner = yield* restart;
    yield* fail(1);
    yield* runner.wake(threadId);
    expect(yield* state).not.toBeNull();
    if (reason === "human") {
      yield* sql`INSERT INTO orchestration_v2_projection_runs(run_id,thread_id,ordinal,provider,status,requested_at,payload_json)
        VALUES('new',${threadId},2,'first','running',${time},'{"userMessageId":"human"}')`;
      yield* runner.wake(threadId);
    } else if (reason === "revoked") yield* sql`UPDATE factory_leases SET state='revoked'`;
    else {
      control.cancel = true;
      yield* runner.wake(threadId);
    }
    yield* TestClock.adjust("31 seconds");
    expect(messages).toHaveLength(0);
    expect(yield* state).toBeNull();
  }).pipe(Effect.provide(Sqlite.layerMemory)),
);
