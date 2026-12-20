import { routineSpan } from "@t3tools/shared/routineSpan";
import * as Deferred from "effect/Deferred";
import * as Schema from "effect/Schema";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import {
  EnvironmentId,
  ProviderInstanceId,
  CommandId,
  MessageId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Random from "effect/Random";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import * as NodePath from "@effect/platform-node/NodePath";
import type { OrchestratorV2Shape } from "../orchestration-v2/Orchestrator.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import * as ServerConfig from "../config.ts";
import { digest } from "./BoardProjection.ts";
import { canShip, readClaim, type Authority, type Binding } from "./FactoryAuthority.ts";
import type { Claim, Command, Heartbeat } from "./FactoryClient.ts";
import * as Liveness from "./FactoryLiveness.ts";
import * as Progress from "./FactoryProgress.ts";
import * as WorktreePruner from "./FactoryWorktreePruner.ts";
import { makeLaunchDefaults } from "./GraphActions.ts";
import { encodeJson, FactoryError, invalid } from "./ThreadLedger.ts";

const decode = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const turnMessage = (b: Binding, claim: Claim) => {
  const { task, turn, prior_turns } = claim;
  const shipping = canShip(claim);
  const wait = claim.wait_for ?? task.wait_for;
  const history = prior_turns.map((prior) => {
    const link =
      prior.thread_id && prior.environment_id
        ? formatThreadLink(
            {
              threadId: ThreadId.make(prior.thread_id),
              environmentId: EnvironmentId.make(prior.environment_id),
            },
            prior.thread_id,
          )
        : prior.thread_id;
    return [
      `- Turn ${prior.turn_seq} (${prior.role}, ${prior.ending || prior.state})`,
      prior.brief,
      link,
    ]
      .filter(Boolean)
      .join(" ");
  });
  return {
    messageId: MessageId.make(
      turn.thread_bookmark_msg_id ?? `factory:turn:${turn.id}:${b.attempt_num}`,
    ),
    attachments: [],
    text: [
      `Factory turn ${turn.turn_seq} · ${turn.role}`,
      turn.role === "emergency"
        ? [
            `incident_key: ${task.incident_key || "unavailable"}`,
            `Alarm: ${claim.alarm_state || task.alarm_state}${task.alarm_fire_at ? " until " + task.alarm_fire_at : ""}. Use t3_factory_alarm (ring_now, cancel or snooze) with a reason.`,
            `Finish with t3_factory_turn_end (done${shipping ? " | ship" : ""} | wait). For wait, list tasks in wait_on_tasks. All must be done to resume. Mark emergency_phase contained or non_fire when applicable.`,
          ].join("\n")
        : "Preserve and verify prior work. End this turn with t3_factory_turn_end. Use needs_human for a human decision.",
      !shipping &&
        "Shipping is disabled for this turn. Do not use shipment tools or the ship ending.",
      "## Task",
      task.title,
      task.brief,
      task.acceptance && `Acceptance: ${task.acceptance}`,
      turn.brief && "## This turn",
      turn.brief,
      wait && "## Wait for",
      wait && encodeJson(wait),
      history.length > 0 && "## Prior turns (use t3_thread_read for details)",
      ...history,
      claim.previous_attempt && "## Previous attempt",
      claim.previous_attempt && encodeJson(claim.previous_attempt),
    ]
      .filter(Boolean)
      .join("\n"),
  };
};

const selection = (hint: Claim["provider_hint"]) => {
  if (!hint) return Effect.undefined;
  const match = /^([^:/\s]+)[:/]([^\s]+)$/u.exec(hint);
  return match
    ? Effect.succeed({ instanceId: ProviderInstanceId.make(match[1]!), model: match[2]! })
    : Effect.fail(invalid("Invalid Factory provider and model hint."));
};

export const makeLauncher = Effect.gen(function* () {
  const launch = yield* ThreadLaunchService;
  const defaults = yield* makeLaunchDefaults;
  return Effect.fn("Factory.launch")(function* (b: Binding) {
    const lease = yield* readClaim(b);
    const { task, previous_attempt } = lease;
    const workspace = task.repo?.split("/").at(-1) ?? "";
    const { launchOptions } = yield* defaults({
      workspace,
      requireWorkspace: Boolean(workspace),
      previousThreadId: undefined,
      projectId: undefined,
    });
    const commandId = CommandId.make("factory:launch:" + b.thread_id);
    const verified = lease.previous_attempt?.last_verified_head;
    // Autonomous retries carry prior work in the order, never in their checkout base.
    const prior = b.autonomy === "auto" ? undefined : (verified ?? previous_attempt?.branch_name);
    const checkBase = (ref?: string) => {
      const workspaceStrategy = {
        type: "worktree",
        branch: b.branch_name,
        baseRef: ref ?? "origin/HEAD",
        startFromOrigin: ref === undefined,
      } as const;
      return launch
        .checkWorktreeBase({
          commandId,
          projectId: launchOptions.projectId,
          workspaceStrategy,
        })
        .pipe(Effect.as(workspaceStrategy));
    };
    // Revocation can precede branch creation. Never silently abandon a verified commit.
    const workspaceStrategy = workspace
      ? yield* checkBase(prior).pipe(
          Effect.catchTags({
            ThreadLaunchBaseRefError: (error) =>
              prior && !verified ? checkBase() : Effect.fail(error),
          }),
        )
      : launchOptions.workspaceStrategy;
    const providerSelection = yield* selection(lease.provider_hint);
    yield* launch.launch({
      ...launchOptions,
      commandId,
      workspaceStrategy,
      isFactory: true,
      title: task.title,
      threadId: ThreadId.make(b.thread_id),
      ...(providerSelection ? { modelSelection: providerSelection } : {}),
      initialMessage: turnMessage(b, lease),
    });
  });
});

export const make = Effect.fn("FactoryPullRunner.make")(function* (
  factory: Authority,
  dispatch: OrchestratorV2Shape["dispatch"],
  launch: Effect.Success<typeof makeLauncher>,
) {
  const sql = yield* SqlClient.SqlClient;
  const { client, identity } = factory;
  const { observe, live } = yield* Progress.make;
  const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const pruner = Option.isSome(config)
    ? yield* WorktreePruner.make(config.value.worktreesDir).pipe(
        Effect.provide(Layer.merge(NodeFileSystem.layer, NodePath.layer)),
      )
    : undefined;
  const next = new Map<string, number>();
  let claimId: string | undefined;

  const stop = (b: Binding, id: string, reason: string) =>
    dispatch({
      type: "thread.stop",
      threadId: ThreadId.make(b.thread_id),
      commandId: CommandId.make(id),
      reason,
    });
  const apply = Effect.fn("Factory.command")(function* (b: Binding, cmd: Command) {
    const key = "factory:command:" + digest(b.lease_id, b.fencing_token, cmd.command_id);
    const [seen] =
      yield* sql`SELECT 1 FROM factory_commands WHERE lease_id=${b.lease_id} AND command_id=${cmd.command_id}`;
    if (!seen) {
      // The orchestrator's durable command receipt covers a crash between dispatch and INSERT.
      if (cmd.kind === "cancel") {
        const [current] =
          yield* sql`UPDATE factory_leases SET state='cancelling' WHERE lease_id=${b.lease_id} AND state IN ('active','cancelling') RETURNING lease_id`;
        if (!current) return;
        yield* stop(b, key, cmd.reason);
      } else {
        yield* factory.requireOwned(b);
        const run = yield* live(b.thread_id, (yield* readClaim(b)).previousRunOrdinal);
        const steer = cmd.kind === "steer" && run?.status === "running" && run.run_id;
        yield* dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(key),
          messageId: MessageId.make(key),
          threadId: ThreadId.make(b.thread_id),
          createdBy: "agent",
          creationSource: "server",
          text: cmd.instruction || cmd.reason,
          attachments: [],
          dispatchMode: steer
            ? { type: "steer_active", targetRunId: RunId.make(steer) }
            : { type: "queue_after_active" },
        });
      }
    }
    yield* sql`INSERT INTO factory_commands(lease_id,command_id) VALUES(${b.lease_id},${cmd.command_id})
      ON CONFLICT(lease_id,command_id) DO UPDATE SET acknowledged=0`;
  });
  const heartbeat = Effect.fn("Factory.heartbeat")(function* (b: Binding, launchFailed = false) {
    let body: Heartbeat;
    if (b.pending_json) {
      body = (yield* decode(b.pending_json).pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({ status: 400, message: "Invalid stored Factory lease data.", cause }),
        ),
      )) as Heartbeat;
      body.boot_generation = identity.boot_generation;
    } else {
      const claim = yield* readClaim(b);
      const { row, cycles, diff, cursor, checkpoint } = yield* observe(b, claim.previousRunOrdinal);
      const facts = Liveness.facts(row);
      const acks = yield* sql<{
        command_id: string;
      }>`SELECT command_id FROM factory_commands WHERE lease_id=${b.lease_id} AND acknowledged=0`;
      body = {
        ...factory.fence(b),
        seq: b.seq + 1,
        ...facts,
        ...(launchFailed
          ? ({
              run_status: "crashed",
              error_code: "launch_failed",
              error_message: "Factory turn launch failed.",
            } as const)
          : {}),
        ...(b.state === "cancelling" && !Liveness.needsStop(row)
          ? ({ run_status: "stopped" } as const)
          : {}),
        ...(claim.turn.thread_bookmark_msg_id
          ? { thread_bookmark_msg_id: claim.turn.thread_bookmark_msg_id }
          : {}),
        cycles,
        checkpoint,
        acknowledged_commands: acks.map((a) => a.command_id),
      };
      yield* sql`UPDATE factory_leases SET pending_json=${encodeJson(body)},cursor=${cursor},diff=${diff} WHERE lease_id=${b.lease_id}`;
    }
    yield* factory.checkOwner;
    const reply = yield* client.heartbeat(b.lease_id, body);
    yield* factory.checkOwner;
    if (
      reply.accepted_seq !== body.seq ||
      !(Date.parse(reply.lease_expires_at) > (yield* Clock.currentTimeMillis)) ||
      !Array.isArray(reply.commands)
    )
      return yield* invalid("Invalid Factory heartbeat receipt.");
    if (reply.task && reply.task.id !== b.factory_task_id)
      return yield* invalid("Unexpected Factory heartbeat task.");
    const released =
      body.run_status === "stopped" || !!(reply.task && reply.task.state !== "running");
    if (!released && !factory.draining()) {
      for (const cmd of reply.commands) {
        if (!cmd?.command_id || !cmd.reason) return yield* invalid("Incomplete Factory command.");
        if (
          cmd.kind !== "cancel" &&
          cmd.kind !== "steer" &&
          cmd.kind !== "nudge" &&
          cmd.kind !== "wake"
        )
          return yield* invalid("Unknown Factory command.");
        if (!factory.uncertain(b.lease_id) || cmd.kind === "cancel") yield* apply(b, cmd);
      }
    }
    yield* sql.withTransaction(
      Effect.gen(function* () {
        for (const id of body.acknowledged_commands) {
          if (!reply.commands.some((cmd) => cmd.command_id === id))
            yield* sql`UPDATE factory_commands SET acknowledged=1 WHERE lease_id=${b.lease_id} AND command_id=${id}`;
        }
        yield* sql`UPDATE factory_leases SET seq=${body.seq},pending_json=NULL,
        state=CASE WHEN ${released ? 1 : 0}=1 THEN 'stopped' ELSE state END WHERE lease_id=${b.lease_id}`;
      }),
    );
    if (released) next.delete(b.lease_id);
    else
      next.set(
        b.lease_id,
        (yield* Clock.currentTimeMillis) + 45000 + Math.floor((yield* Random.next) * 10001),
      );
  });
  const failures = new Map<string, { count: number; retryAt: number }>();
  const service = Effect.fn("Factory.serviceLease", { attributes: routineSpan })(function* (
    b: Binding,
  ) {
    yield* factory.checkOwner;
    if (b.state === "revoked") {
      const row = yield* live(b.thread_id);
      if (row) yield* dispatch(Liveness.revocationStop(b.thread_id, b.lease_id));
      const after = yield* live(b.thread_id);
      if (!Liveness.needsStop(after))
        yield* sql`UPDATE factory_leases SET state='stopped' WHERE lease_id=${b.lease_id}`;
      next.delete(b.lease_id);
      return;
    }
    // Keep heartbeating to receive an operator cancellation during reconciliation.
    if (factory.uncertain(b.lease_id) && b.state === "launching") return;
    if (b.state === "launching") {
      return yield* factory.launching(
        b.thread_id,
        Effect.gen(function* () {
          yield* factory.checkOwner;
          const claim = yield* readClaim(b);
          if (claim.previousRunOrdinal !== undefined) {
            const modelSelection = yield* selection(claim.provider_hint);
            const message = turnMessage(b, claim);
            yield* dispatch({
              type: "message.dispatch",
              threadId: ThreadId.make(b.thread_id),
              commandId: CommandId.make(message.messageId),
              createdBy: "agent",
              creationSource: "server",
              ...message,
              ...(modelSelection ? { modelSelection } : {}),
              dispatchMode: { type: "queue_after_active" },
            });
          } else yield* launch(b);
          yield* factory.checkOwner;
          const [active] =
            yield* sql<Binding>`UPDATE factory_leases SET state='active' WHERE lease_id=${b.lease_id} AND state='launching' RETURNING *`;
          if (active) yield* heartbeat(active);
        }),
      );
    }
    if ((next.get(b.lease_id) ?? 0) <= (yield* Clock.currentTimeMillis)) yield* heartbeat(b);
  });
  const isolated = Effect.fn("Factory.serviceOne", { attributes: routineSpan })(function* (
    b: Binding,
  ) {
    const prior = failures.get(b.lease_id);
    if (
      factory.draining() ||
      (prior && b.state !== "revoked" && prior.retryAt > (yield* Clock.currentTimeMillis))
    )
      return;
    return yield* service(b).pipe(
      Effect.tap(() => Effect.sync(() => failures.delete(b.lease_id))),
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.gen(function* () {
          if (factory.draining()) return;
          const count = (prior?.count ?? 0) + 1;
          failures.set(b.lease_id, {
            count,
            retryAt: (yield* Clock.currentTimeMillis) + Math.min(60_000, 5000 * 2 ** (count - 1)),
          });
          factory.markUncertain(b.lease_id);
          yield* Effect.logWarning("Factory lease service failed", {
            lease: b.lease_id,
            count,
            cause,
          });
          if (b.state === "launching") {
            yield* Effect.gen(function* () {
              const current = yield* factory.binding(b.thread_id);
              if (current?.state !== "launching" || current.lease_id !== b.lease_id) return;
              yield* heartbeat(current, true);
            }).pipe(
              Effect.catchCause(() =>
                Effect.logWarning(
                  "Failed to report launch failure. Retrying after reconciliation.",
                  {
                    lease: b.lease_id,
                  },
                ),
              ),
            );
          }
        }).pipe(Effect.as(false)),
      ),
    );
  });
  const insertClaim = Effect.fn("Factory.insertClaim")(function* (lease: Claim) {
    if (
      !(Date.parse(lease.lease_expires_at) > (yield* Clock.currentTimeMillis)) ||
      !lease.lease_id ||
      !lease.task?.id ||
      !lease.task.title ||
      !Number.isSafeInteger(lease.fencing_token) ||
      lease.fencing_token < 1 ||
      lease.attempt_num < 1 ||
      !Number.isSafeInteger(lease.attempt_num) ||
      !["active", "launch_pending"].includes(lease.phase) ||
      !lease.turn?.id ||
      lease.turn.task_id !== lease.task.id ||
      !Array.isArray(lease.prior_turns) ||
      !Array.isArray(lease.disallowed_tools) ||
      lease.task.state !== "running"
    )
      return yield* invalid("Invalid Factory lease.");
    const { turns: prior_turns } = yield* factory.locateTurns(lease.task.id, lease.prior_turns);
    const prior =
      lease.reuse_thread &&
      prior_turns
        .filter(
          (t) =>
            t.task_id === lease.task.id &&
            t.environment_id === identity.environment_id &&
            t.thread_id,
        )
        .sort((a, b) => b.turn_seq - a.turn_seq)[0];
    const thread = (prior && prior.thread_id) || "factory-turn-" + lease.turn.id;
    // Reclaiming the same turn after a provider failure also needs a new message.
    // Persist the launch mode and bookmark before dispatch so replay uses the same command.
    const [existing] = yield* sql<{ ordinal: number; cursor: string }>`
      SELECT coalesce((SELECT max(ordinal) FROM orchestration_v2_projection_runs WHERE thread_id=t.thread_id),0) ordinal,
        coalesce((SELECT max(updated_at || ':' || turn_item_id) FROM orchestration_v2_projection_turn_items
          WHERE thread_id=t.thread_id AND type IN ('command_execution','dynamic_tool','file_change')
            AND status IN ('completed','failed')),'') cursor
      FROM orchestration_v2_projection_threads t WHERE t.thread_id=${thread} AND t.deleted_at IS NULL`;
    const stored = {
      ...lease,
      prior_turns,
      ...(prior || existing ? { previousRunOrdinal: existing?.ordinal ?? 0 } : {}),
      turn: {
        ...lease.turn,
        thread_id: thread,
        environment_id: identity.environment_id,
        thread_bookmark_msg_id: `factory:turn:${lease.turn.id}:${lease.attempt_num}`,
      },
    };
    const [binding] =
      yield* sql<Binding>`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,
          fencing_token,attempt_num,autonomy,branch_name,lease_json,cursor) VALUES(${thread},${identity.environment_id},
          ${lease.task.id},${lease.lease_id},${lease.fencing_token},${lease.attempt_num},${lease.task.autonomy === "human" ? "human" : "auto"},
          ${lease.branch_name ?? "work/" + thread},${encodeJson(stored)},${existing?.cursor ?? ""}) ON CONFLICT(lease_id) DO NOTHING
          ON CONFLICT(thread_id) DO UPDATE SET lease_id=excluded.lease_id, fencing_token=excluded.fencing_token,
            attempt_num=excluded.attempt_num, autonomy=excluded.autonomy, branch_name=excluded.branch_name,
            lease_json=excluded.lease_json, state='launching', seq=0, human_resumed_ordinal=NULL, pending_json=NULL, cursor=excluded.cursor, diff=NULL, progress=NULL, receipt_json=NULL
          WHERE factory_leases.state IN ('stopped','shipped') AND factory_leases.factory_task_id=excluded.factory_task_id
            AND factory_leases.environment_id=excluded.environment_id AND factory_leases.attempt_num<excluded.attempt_num RETURNING *`;
    return binding ?? null;
  });

  factory.registerClaimTask((taskId) =>
    Effect.gen(function* () {
      if (factory.draining() || !factory.connected() || factory.hasUncertain()) return null;
      const inventoryRows = yield* factory.inventory;
      if (inventoryRows.length >= factory.slots) return null;
      const lease = yield* client.claim({
        ...identity,
        claim_id: SecureRandom.uuidV4Unsafe(),
        lanes: ["repair", "product", "hardening"],
        task_id: taskId,
      });
      if (!lease || factory.draining() || !factory.connected()) return null;
      yield* factory.checkOwner;
      const binding = yield* insertClaim(lease);
      if (!binding) return null;
      const launchSucceeded = yield* isolated(binding);
      const [currentBinding] = yield* sql<{
        state: Binding["state"];
        threadExists: number;
      }>`SELECT l.state,
          EXISTS(SELECT 1 FROM orchestration_v2_projection_threads t
            WHERE t.thread_id=l.thread_id AND t.deleted_at IS NULL) threadExists
        FROM factory_leases l WHERE l.lease_id=${binding.lease_id}`;
      return launchSucceeded && (currentBinding?.state === "active" || currentBinding?.threadExists)
        ? ThreadId.make(binding.thread_id)
        : null;
    }).pipe(Effect.orElseSucceed(() => null)),
  );
  const tick = Effect.fn("Factory.pull")(
    function* () {
      if (factory.draining()) return;
      if (!factory.connected() || factory.hasUncertain()) {
        yield* factory.reconcile();
        if (!factory.connected()) return;
        if (!factory.hasUncertain() && !failures.size) next.clear();
      }
      const rows = yield* factory.inventory;
      const ids = new Set(rows.map((row) => row.lease_id));
      for (const leaseId of next.keys()) if (!ids.has(leaseId)) next.delete(leaseId);
      for (const id of failures.keys()) if (!ids.has(id)) failures.delete(id);
      yield* Effect.forEach(rows, (row) => isolated(row), {
        concurrency: Math.min(16, Math.max(4, factory.slots)),
        discard: true,
      });
      if (factory.draining()) return;
      // Service calls may have stopped revoked/cancelling leases. Re-read the
      // durable inventory before enforcing slots so a stale snapshot cannot
      // keep a freed lane occupied.
      const current = yield* factory.inventory;
      const claimedBindings: Binding[] = [];
      for (
        let i = current.length;
        i < factory.slots && factory.connected() && !factory.draining();
        i++
      ) {
        claimId ??= SecureRandom.uuidV4Unsafe();
        const lease = yield* client
          .claim({ ...identity, claim_id: claimId, lanes: ["repair", "product", "hardening"] })
          .pipe(
            Effect.tapError((e) =>
              Effect.sync(() => {
                if (e.status < 500) claimId = undefined;
              }),
            ),
          );
        yield* factory.checkOwner;
        if (!lease) {
          claimId = undefined;
          break;
        }
        const b = yield* insertClaim(lease);
        claimId = undefined;
        if (!b) continue;
        if (!factory.connected() || factory.draining()) break;
        claimedBindings.push(b);
      }
      if (claimedBindings.length)
        yield* Effect.forEach(claimedBindings, (b) => isolated(b), {
          concurrency: Math.min(8, Math.max(2, factory.slots)),
          discard: true,
        });
      if (pruner && (yield* Clock.currentTimeMillis) - pruner.lastSweep >= 60_000)
        yield* Effect.forkDetach(
          pruner
            .sweep()
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("Factory worktree pruning failed", { cause }),
              ),
            ),
        );
    },
    Effect.onError(() => Effect.sync(factory.disconnect)),
  );
  const run = Effect.forever(
    tick().pipe(
      Effect.catch((error) =>
        Effect.logWarning("Factory pull suspended until reconciliation", { error }),
      ),
      Effect.andThen(Effect.sleep("5 seconds")),
    ),
  );
  const loss = factory.loss;
  return { tick, run: loss ? Effect.raceFirst(run, Deferred.await(loss)) : run };
});
