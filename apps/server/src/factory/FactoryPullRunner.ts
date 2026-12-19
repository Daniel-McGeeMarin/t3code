import { routineSpan } from "@t3tools/shared/routineSpan";
import * as Deferred from "effect/Deferred";
import * as Schema from "effect/Schema";
import { CommandId, MessageId, RunId, ThreadId } from "@t3tools/contracts";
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
import { proof, variables, type Authority, type Binding } from "./FactoryAuthority.ts";
import type { API } from "./FactoryClient.ts";
import * as Liveness from "./FactoryLiveness.ts";
import * as Progress from "./FactoryProgress.ts";
import * as WorktreePruner from "./FactoryWorktreePruner.ts";
import { makeLaunchDefaults } from "./GraphActions.ts";
import { encodeJson, FactoryError, invalid } from "./ThreadLedger.ts";

const decode = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

export function originPrompt(origin: API["Task"]["origin"] | undefined): string {
  if (!origin) return "Origin: not recorded.";
  switch (origin.kind) {
    case "chat":
      return [
        `Origin chat: thread ${origin.thread_id} on environment ${origin.environment_id}.`,
        ...(origin.pr_url ? [`Origin PR: ${origin.pr_url}`] : []),
        "Read the origin chat with t3_thread_read and the origin PR before editing. Use them as context; the Brief and Acceptance below remain the work order. If the origin is unreachable, say so in your first status note and continue from the Brief.",
      ].join("\n");
    case "incident":
      return [
        `Origin chat: War Room for incident ${origin.incident_key} (thread ${origin.thread_id} on environment ${origin.environment_id}).`,
        ...(origin.pr_url ? [`Origin PR: ${origin.pr_url}`] : []),
        "Read the origin chat with t3_thread_read and the origin PR before editing. Use them as context; the Brief and Acceptance below remain the work order. If the origin is unreachable, say so in your first status note and continue from the Brief.",
      ].join("\n");
    case "system":
      return `Origin: automated (${origin.incident_key ?? "system"}). No originating chat exists. The Brief and the evidence notes are the full context.`;
    case "legacy":
      return "Origin: not recorded.";
  }
}

export const makeLauncher = Effect.gen(function* () {
  const launch = yield* ThreadLaunchService;
  const defaults = yield* makeLaunchDefaults;
  return Effect.fn("Factory.launch")(function* (b: Binding, url: string) {
    const { task, previous_attempt } = (yield* decode(b.lease_json).pipe(
      Effect.mapError(
        (cause) =>
          new FactoryError({ status: 400, message: "Invalid stored Factory lease data.", cause }),
      ),
    )) as API["Lease"];
    const workspace = task.repo?.split("/").at(-1) ?? task.project ?? "";
    if (!workspace && b.autonomy !== "human")
      return yield* invalid("Factory task requires a repository or project.");
    const { launchOptions } = yield* defaults({
      workspace,
      requireWorkspace: Boolean(workspace),
      previousThreadId: undefined,
      projectId: undefined,
    });
    const commandId = CommandId.make("factory:launch:" + b.thread_id);
    const verified = previous_attempt?.last_verified_head;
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
    const metadata = {
      title: task.title,
      brief: task.brief,
      acceptance: task.acceptance,
      autonomy: task.autonomy,
      branch_name: b.branch_name,
      prior_attempt_context: previous_attempt ?? null,
      environment: variables(b, url),
      origin: task.origin,
    };
    yield* launch.launch({
      ...launchOptions,
      commandId,
      workspaceStrategy,
      isFactory: true,
      title: task.landmark || task.title,
      threadId: ThreadId.make(b.thread_id),
      initialMessage: {
        messageId: MessageId.make("factory:order:" + b.thread_id),
        attachments: [],
        text: [
          workspace
            ? "Execute this Factory work order in its isolated checkout. Preserve prior work and verify it before continuing."
            : "Execute this Factory work order in this workspace. Preserve prior work and verify it before continuing.",
          'If a PR merged into the default branch already fixed this task, call t3_factory_task(action:"already_fixed", prNumber:<N>, summary:"...") instead of raising an Andon gate.',
          "After shipping, call t3_factory_task complete with the same intent_id, pr_number and pr_url. Factory verifies the receipt and owns merge reconciliation.",
          ...(Liveness.canCloseNoChange(task) ? [Liveness.closeNoChangeGuidance] : []),
          "Whenever you pause for a human (review, needs_human, or an Andon gate), assume they are opening this thread cold. Lead in plain English with what happened in real life, what you built or found and why you need them, then give numbered choices with concrete behavior and your recommendation. Keep real systems terms. Never mirror the technical metadata block or dump raw function names, config keys, SHAs, or bare task IDs in the lead summary. Put technical details below or provide them on request.",
          "## Origin (read before your first edit)",
          originPrompt(task.origin),
          "## Task",
          `Title: ${task.title}`,
          ...(task.brief?.trim() ? [`Brief: ${task.brief}`] : []),
          ...(task.acceptance?.trim() ? [`Acceptance: ${task.acceptance}`] : []),
          "## Technical metadata (internal for worker, do not mirror verbatim when messaging the human)",
          encodeJson(metadata),
        ].join("\n"),
      },
    });
  });
});

export const make = Effect.fn("FactoryPullRunner.make")(function* (
  factory: Authority,
  dispatch: OrchestratorV2Shape["dispatch"],
  launch: Effect.Success<typeof makeLauncher>,
  { idleGraceMs = 45_000 }: { idleGraceMs?: number } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const { client, identity } = factory;
  const { observe, live } = yield* Progress.make;
  const liveness = yield* Liveness.make(factory, dispatch, live, idleGraceMs);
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
  const apply = Effect.fn("Factory.command")(function* (b: Binding, cmd: API["Command"]) {
    const key = "factory:command:" + digest(b.lease_id, b.fencing_token, cmd.command_id);
    const [seen] =
      yield* sql`SELECT 1 FROM factory_commands WHERE lease_id=${b.lease_id} AND command_id=${cmd.command_id}`;
    if (!seen) {
      // The orchestrator's durable command receipt covers a crash between dispatch and INSERT.
      if (cmd.kind === "cancel") {
        yield* sql`UPDATE factory_leases SET state='cancelling' WHERE lease_id=${b.lease_id} AND state='active'`;
        yield* stop(b, key, cmd.reason);
      } else {
        yield* factory.requireOwned(b);
        const run = yield* live(b.thread_id);
        const steer = run?.status === "running" && run.run_id;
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
  const heartbeat = Effect.fn("Factory.heartbeat")(function* (b: Binding) {
    let body: API["Heartbeat"];
    if (b.pending_json) {
      body = (yield* decode(b.pending_json).pipe(
        Effect.mapError(
          (cause) =>
            new FactoryError({ status: 400, message: "Invalid stored Factory lease data.", cause }),
        ),
      )) as API["Heartbeat"];
      body.boot_generation = identity.boot_generation;
    } else {
      const { activity, cycles, progress, diff, cursor, checkpoint, lastCommit } =
        yield* observe(b);
      const acks = yield* sql<{
        command_id: string;
      }>`SELECT command_id FROM factory_commands WHERE lease_id=${b.lease_id} AND acknowledged=0`;
      body = {
        ...factory.fence(b),
        seq: b.seq + 1,
        activity,
        cycles,
        checkpoint,
        acknowledged_commands: acks.map((a) => a.command_id),
        ...(lastCommit ? { last_commit_at: lastCommit } : {}),
        ...(progress ? { last_progress_at: progress } : {}),
      };
      yield* sql`UPDATE factory_leases SET pending_json=${encodeJson(body)},cursor=${cursor},diff=${diff},progress=${progress} WHERE lease_id=${b.lease_id}`;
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
    if (body.activity !== "stopped" && !factory.draining()) {
      for (const cmd of reply.commands) {
        if (!cmd?.command_id || !cmd.reason) return yield* invalid("Incomplete Factory command.");
        if (cmd.kind !== "cancel" && cmd.kind !== "steer" && String(cmd.kind) !== "nudge")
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
        state=CASE WHEN ${body.activity}='stopped' THEN 'stopped' ELSE state END WHERE lease_id=${b.lease_id}`;
      }),
    );
    if (body.activity === "stopped") next.delete(b.lease_id);
    else
      next.set(
        b.lease_id,
        (yield* Clock.currentTimeMillis) + 45000 + Math.floor((yield* Random.next) * 10001),
      );
    return reply.task?.id === b.factory_task_id ? reply.task : undefined;
  });
  const failures = new Map<string, { count: number; retryAt: number }>();
  const service = Effect.fn("Factory.serviceLease", { attributes: routineSpan })(function* (
    b: Binding,
    claimed: boolean,
    prefetchedTask?: API["Task"] | API["HeartbeatTask"],
  ) {
    yield* factory.checkOwner;
    if (b.state === "revoked") {
      const row = yield* live(b.thread_id);
      if (row) yield* dispatch(Liveness.revocationStop(b.thread_id));
      const after = yield* live(b.thread_id);
      if (!Liveness.needsStop(after))
        yield* sql`UPDATE factory_leases SET state='stopped' WHERE lease_id=${b.lease_id}`;
      next.delete(b.lease_id);
      return;
    }
    // Keep heartbeating to receive an operator cancellation during reconciliation.
    if (factory.uncertain(b.lease_id) && b.state === "launching") return;
    if (b.state === "launching") {
      if (!claimed && (yield* client.task(b.factory_task_id)).gate)
        return yield* invalid("Waiting for launch gate resolution.");
      return yield* factory.launching(
        b.thread_id,
        Effect.gen(function* () {
          yield* factory.checkOwner;
          yield* launch(b, client.url);
          yield* factory.checkOwner;
          const [active] =
            yield* sql<Binding>`UPDATE factory_leases SET state='active' WHERE lease_id=${b.lease_id} AND state='launching' RETURNING *`;
          if (active) yield* heartbeat(active);
        }),
      );
    }
    const heartbeatTask =
      (next.get(b.lease_id) ?? 0) <= (yield* Clock.currentTimeMillis)
        ? yield* heartbeat(b)
        : undefined;
    if (
      b.state === "active" &&
      factory.connected() &&
      !factory.uncertain(b.lease_id) &&
      (yield* factory.binding(b.thread_id))?.state === "active"
    )
      yield* liveness.poll(b, heartbeatTask ?? prefetchedTask);
  });
  const isolated = Effect.fn("Factory.serviceOne", { attributes: routineSpan })(function* (
    b: Binding,
    claimed = false,
    prefetchedTask?: API["Task"] | API["HeartbeatTask"],
  ) {
    const prior = failures.get(b.lease_id);
    if (
      factory.draining() ||
      (prior && b.state !== "revoked" && prior.retryAt > (yield* Clock.currentTimeMillis))
    )
      return;
    return yield* service(b, claimed, prefetchedTask).pipe(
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
              if (current?.state !== "launching") return;
              const task = yield* client.task(b.factory_task_id);
              if (task.gate || factory.draining()) return;
              yield* client.gate(task.id, {
                expected_revision: task.revision,
                proof: proof(b),
                decision: {
                  kind: "andon",
                  question:
                    "Launch failed. Check the local project and base revision before retrying.",
                  options: [{ id: "retry", effect: "resume" }],
                  recommended: "retry",
                },
              });
            }).pipe(
              Effect.catchCause(() =>
                Effect.logWarning("Failed to raise launch gate. Retrying after reconciliation.", {
                  lease: b.lease_id,
                }),
              ),
            );
          }
        }).pipe(Effect.as(false)),
      ),
    );
  });
  const insertClaim = Effect.fn("Factory.insertClaim")(function* (lease: API["Lease"]) {
    if (
      !(Date.parse(lease.lease_expires_at) > (yield* Clock.currentTimeMillis)) ||
      !lease.lease_id ||
      !lease.task?.id ||
      !lease.task.brief ||
      !lease.task.acceptance ||
      !["auto", "human"].includes(lease.task.autonomy) ||
      !Number.isSafeInteger(lease.fencing_token) ||
      lease.fencing_token < 1 ||
      lease.attempt_num < 1 ||
      !Number.isSafeInteger(lease.attempt_num) ||
      lease.phase !== "launch_pending" ||
      lease.task.state !== "running"
    )
      return yield* invalid("Invalid Factory lease.");
    const thread = "factory-" + digest(identity.environment_id, lease.lease_id);
    const [binding] =
      yield* sql<Binding>`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,
          fencing_token,attempt_num,autonomy,branch_name,lease_json) VALUES(${thread},${identity.environment_id},
          ${lease.task.id},${lease.lease_id},${lease.fencing_token},${lease.attempt_num},${lease.task.autonomy},
          ${lease.branch_name ?? "work/" + thread},${encodeJson(lease)}) ON CONFLICT(lease_id) DO NOTHING RETURNING *`;
    return binding ?? null;
  });

  factory.registerClaimTask((taskId) =>
    Effect.gen(function* () {
      if (factory.draining() || !factory.connected() || factory.hasUncertain()) return null;
      const inventoryRows = yield* factory.inventory;
      if (inventoryRows.filter(liveness.occupied).length >= factory.slots) return null;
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
      const launchSucceeded = yield* isolated(binding, true);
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
      liveness.prune(ids);
      for (const leaseId of next.keys()) if (!ids.has(leaseId)) next.delete(leaseId);
      for (const id of failures.keys()) if (!ids.has(id)) failures.delete(id);
      const activeRows = rows.filter((row) => row.state === "active");
      const prefetched = new Map<string, API["Task"]>();
      if (activeRows.length) {
        const batch = yield* client.tasksBatch(activeRows.map((row) => row.factory_task_id)).pipe(
          Effect.map(
            (result) =>
              new Map(
                (Array.isArray(result.items) ? result.items : []).map(
                  (task) => [task.id, task] as const,
                ),
              ),
          ),
          Effect.catchTags({
            FactoryError: () => Effect.succeed(new Map<string, API["Task"]>()),
          }),
        );
        for (const row of activeRows) {
          const task = batch.get(row.factory_task_id);
          if (task) prefetched.set(row.lease_id, task);
        }
      }
      yield* Effect.forEach(rows, (row) => isolated(row, false, prefetched.get(row.lease_id)), {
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
        let i = current.filter(liveness.occupied).length;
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
        yield* Effect.forEach(claimedBindings, (b) => isolated(b, true), {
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
