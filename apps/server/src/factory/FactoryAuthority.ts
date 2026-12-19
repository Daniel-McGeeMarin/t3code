import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { ThreadId } from "@t3tools/contracts";
import { OwnershipLoss } from "../serverActivation.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { FactoryClient, type API } from "./FactoryClient.ts";
import { encodeJson, FactoryError, invalid } from "./ThreadLedger.ts";

export type Binding = API["Proof"] & {
  thread_id: string;
  factory_task_id: string;
  environment_id: string;
  autonomy: "auto" | "human";
  branch_name: string;
  state: "launching" | "active" | "cancelling" | "revoked" | "stopped" | "shipped";
  lease_json: string;
  seq: number;
  pending_json: string | null;
  cursor: string;
  progress: string | null;
  diff: string | null;
  receipt_json: string | null;
  human_resumed_ordinal: number | null;
};

export const threadBinding = (sql: SqlClient.SqlClient, thread: string) =>
  sql<Binding>`SELECT * FROM factory_leases WHERE thread_id=${thread}`.pipe(
    Effect.map((rows) => rows[0]),
  );

const terminal = (b: Binding) => b.state === "stopped" || b.state === "shipped";

export const proof = ({ lease_id, fencing_token, attempt_num }: Binding): API["Proof"] => ({
  lease_id,
  fencing_token,
  attempt_num,
});

export const variables = (b: Binding, url: string) => ({
  FACTORY_TASK_ID: b.factory_task_id,
  FACTORY_LEASE_ID: b.lease_id,
  FACTORY_FENCING_TOKEN: String(b.fencing_token),
  FACTORY_ATTEMPT: String(b.attempt_num),
  GRAPHIDE_FACTORY_URL: url,
});

export const make = Effect.fn("FactoryAuthority.make")(function* (
  client: FactoryClient,
  environment_id: string,
  slots = 1,
  actor = environment_id,
  operatorClient?: FactoryClient,
) {
  const sql = yield* SqlClient.SqlClient;
  const loss = yield* OwnershipLoss;
  const checkOwner = Effect.suspend(() =>
    loss && Deferred.isDoneUnsafe(loss)
      ? Effect.fail(invalid("Server ownership lost."))
      : Effect.void,
  );
  const operator = operatorClient
    ? Effect.succeed(operatorClient)
    : Effect.fail(
        new FactoryError({ status: 403, message: "Factory operator credentials required." }),
      );
  const [boot] = yield* sql.withTransaction(
    Effect.gen(function* () {
      yield* checkOwner;
      const rows = yield* sql<{
        generation: number;
      }>`INSERT INTO factory_boots VALUES(${environment_id},1)
      ON CONFLICT(environment_id) DO UPDATE SET generation=generation+1 RETURNING generation`;
      yield* checkOwner;
      return rows;
    }),
  );
  const identity = { environment_id, boot_generation: boot!.generation };
  const binding = (thread: string) => threadBinding(sql, thread);
  const inventory = sql<Binding>`SELECT * FROM factory_leases WHERE environment_id=${environment_id}
      AND state NOT IN ('stopped','shipped')`;
  const fence = (b: Binding) => ({
    ...identity,
    thread_id: b.thread_id,
    fencing_token: b.fencing_token,
  });
  const uncertainLeases = new Set<string>();
  let connected = false;
  let draining = false;
  const disconnect = () => {
    connected = false;
  };
  const isDraining = () => draining || (loss !== undefined && Deferred.isDoneUnsafe(loss));
  const isConnected = () => connected && !isDraining();
  const reconcile = Effect.fn("Factory.reconcile")(function* (shutdown = false) {
    yield* checkOwner;
    if (shutdown) {
      disconnect();
      draining = true;
    } else if (draining) return;
    const rows = yield* inventory;
    yield* checkOwner;
    const result = yield* client.reconcile(environment_id, {
      boot_generation: identity.boot_generation,
      draining,
      leases: rows.map(({ lease_id, thread_id, fencing_token }) => ({
        lease_id,
        thread_id,
        fencing_token,
      })),
    });
    yield* checkOwner;
    const now = yield* Clock.currentTimeMillis;
    if (!Array.isArray(result.leases)) return yield* invalid("Invalid Factory inventory.");
    const pending = new Set<string>();
    let uncertain = result.leases.length !== rows.length;
    for (const row of rows) {
      const directive = result.leases.find((l) => l.lease_id === row.lease_id);
      const seq = typeof directive?.accepted_seq === "number" ? directive.accepted_seq : null;
      const cancel = directive?.cancel_requested === true;
      if (
        (seq !== null && (seq > row.seq || row.pending_json !== null)) ||
        (cancel && row.state !== "cancelling")
      ) {
        // Compare against the durable payload, including a final stop whose reply was lost.
        yield* sql`UPDATE factory_leases SET
          seq=MAX(seq,coalesce(${seq},seq)),
          pending_json=CASE WHEN json_extract(pending_json,'$.seq') <= ${seq} THEN NULL ELSE pending_json END,
          state=CASE
            WHEN json_extract(pending_json,'$.seq') <= ${seq} AND json_extract(pending_json,'$.activity')='stopped' THEN 'stopped'
            WHEN ${cancel ? 1 : 0} THEN 'cancelling'
            ELSE state END
          WHERE lease_id=${row.lease_id} AND state IN ('launching','active','cancelling')`;
      }
      if (directive?.ownership === "revoked" || String(directive?.ownership) === "abandoned") {
        yield* sql`UPDATE factory_leases SET state='revoked' WHERE lease_id=${row.lease_id} AND state NOT IN ('shipped','stopped')`;
      } else if (directive?.ownership === "ownership_uncertain") {
        pending.add(row.lease_id);
      } else if (
        directive?.ownership !== "owned" ||
        !(Date.parse(directive.lease_expires_at ?? "") > now)
      ) {
        uncertain = true;
      }
    }
    uncertainLeases.clear();
    for (const id of pending) uncertainLeases.add(id);
    connected = !uncertain && result.ownership_uncertain === false && result.draining === draining;
  });
  const active = (b: Binding) =>
    b.state === "active" &&
    b.environment_id === environment_id &&
    isConnected() &&
    !uncertainLeases.has(b.lease_id);
  const validate = Effect.fn("Factory.validate")(
    function* (b: Binding) {
      if (!active(b)) return false;
      const check = yield* client.validate(b.lease_id, fence(b));
      if (
        check.ownership !== "owned" ||
        !(Date.parse(check.lease_expires_at ?? "") > (yield* Clock.currentTimeMillis))
      ) {
        uncertainLeases.add(b.lease_id);
        return false;
      }
      return (
        (yield* binding(b.thread_id))?.state === "active" &&
        isConnected() &&
        !uncertainLeases.has(b.lease_id)
      );
    },
    (effect, b) =>
      Effect.onError(effect, () =>
        Effect.sync(() => {
          uncertainLeases.add(b.lease_id);
        }),
      ),
  );
  // ThreadLaunchService schedules preparation before it returns. Hold provider
  // starts until the first heartbeat has bound that thread on the server.
  const launches = new Map<string, Deferred.Deferred<void>>();
  const launching = <A, E>(thread: string, effect: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Deferred.make<void>().pipe(
        Effect.tap((ready) => Effect.sync(() => launches.set(thread, ready))),
      ),
      () => effect,
      (ready) =>
        Effect.sync(() => launches.delete(thread)).pipe(
          Effect.andThen(Deferred.succeed(ready, undefined)),
        ),
    );
  const markHumanResumed = Effect.fn("Factory.markHumanResumed")(function* (
    thread: string,
    ordinal: number,
  ) {
    yield* sql`UPDATE factory_leases
      SET human_resumed_ordinal = COALESCE(human_resumed_ordinal, ${ordinal})
      WHERE thread_id = ${thread} AND state IN ('stopped', 'shipped')`;
  });
  const canContinue = Effect.fn("Factory.canContinue")(
    function* (
      thread: string,
      options:
        | boolean
        | {
            readonly humanFollowup?: boolean;
            readonly allowHumanResumed?: boolean;
            readonly continuationOrdinal?: number;
          } = {},
    ) {
      const ready = launches.get(thread);
      if (ready) yield* Deferred.await(ready);
      const b = yield* binding(thread);
      if (!b) return true;
      const humanFollowup =
        typeof options === "boolean" ? options : (options.humanFollowup ?? false);
      const allowHumanResumed =
        typeof options === "boolean" ? options : (options.allowHumanResumed ?? true);
      const continuationOrdinal =
        typeof options === "object" ? options.continuationOrdinal : undefined;
      if (terminal(b)) {
        if (humanFollowup) return true;
        if (allowHumanResumed && b.human_resumed_ordinal !== null) {
          return continuationOrdinal === undefined || continuationOrdinal >= b.human_resumed_ordinal;
        }
        return false;
      }
      return yield* validate(b);
    },
    Effect.orElseSucceed(() => false),
  );
  const requireOwned = Effect.fn("Factory.requireOwned")(function* (b: Binding) {
    if (!(yield* validate(b)))
      return yield* new FactoryError({
        status: 409,
        message: "Factory lease is no longer confirmed.",
      });
  });
  const andon = Effect.fn("Factory.andon")(function* (
    thread: string,
    question: string,
    expectedRevision?: number,
  ) {
    const b = yield* binding(thread);
    if (!b) return;
    yield* requireOwned(b);
    const task = yield* client.task(b.factory_task_id);
    if (expectedRevision !== undefined && (task.gate || task.revision !== expectedRevision)) return;
    // Factory holds one gate and cannot reword it, so an open andon already asks.
    if (task.gate?.kind === "andon") return task;
    return yield* client.gate(b.factory_task_id, {
      expected_revision: task.revision,
      proof: proof(b),
      decision: {
        kind: "andon",
        question,
        options: [{ id: "resume", effect: "resume" }],
      },
    });
  });
  type Resolution = Effect.Effect<API["Task"], FactoryError>;
  type AndonHandler = (
    b: Binding,
    resolve: Resolution,
    resume: boolean,
    note?: string,
  ) => Resolution;
  let resolveAndon: AndonHandler | undefined;
  type ClaimTask = (taskId: string) => Effect.Effect<ThreadId | null, FactoryError>;
  let claimTask: ClaimTask | undefined;
  const resolve = Effect.fn("Factory.resolveGate")(function* (
    current: API["Task"],
    option: string,
    note?: string,
  ) {
    const gate = current.gate;
    const choice = gate?.options.find((o) => o.id === option);
    if (!gate || !choice) return yield* invalid("Choose an option from the current gate.");
    const client = yield* operator;
    const alerts = yield* sql<{
      thread_id: string;
      triggered_at: string;
      reason: string | null;
    }>`SELECT thread_id,triggered_at,reason FROM thread_alerts WHERE source='agent' AND thread_id IN (
      SELECT thread_id FROM factory_leases WHERE factory_task_id=${current.id}
      AND environment_id=${environment_id} AND state IN ('active','launching','cancelling'))`;
    const resolution = client
      .resolveGate(current.id, {
        expected_revision: current.revision,
        task_revision: gate.task_revision,
        option,
        ...(note !== undefined ? { note } : {}),
      })
      .pipe(
        Effect.filterOrFail(
          (changed) => changed.id === current.id && changed.gate === null,
          () => invalid("Factory did not confirm gate resolution."),
        ),
      );
    const [worker] =
      gate.kind === "andon" && resolveAndon
        ? yield* sql<Binding>`SELECT * FROM factory_leases WHERE environment_id=${environment_id}
          AND factory_task_id=${current.id} AND state='active'`
        : [];
    yield* worker && resolveAndon
      ? resolveAndon(worker, resolution, choice.effect === "resume", note)
      : resolution;
    for (const alert of alerts)
      yield* sql`DELETE FROM thread_alerts WHERE source='agent' AND thread_id=${alert.thread_id} AND triggered_at=${alert.triggered_at} AND reason IS ${alert.reason}`;
  });
  const clearAndon = Effect.fn("Factory.clearAndon")(function* (thread: string) {
    const b = yield* binding(thread);
    if (!b || terminal(b) || b.state === "revoked") return;
    const task = yield* client.task(b.factory_task_id);
    if (task.id !== b.factory_task_id) return yield* invalid("Unexpected Factory task.");
    if (task.gate?.kind !== "andon") return;
    const resume = task.gate.options.find((o) => o.effect === "resume");
    if (!resume) return yield* invalid("Resolve this gate in the graph.");
    yield* resolve(task, resume.id);
  });
  const fixedReceipt = Schema.Struct({
    task_id: Schema.String,
    pr_number: Schema.Int,
    pr_url: Schema.NonEmptyString,
    merged_sha: Schema.NonEmptyString,
  });
  const decodeFixed = Schema.decodeUnknownEffect(fixedReceipt);
  const decodeReceipt = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
  const saveResolution = (b: Binding, receipt: object) =>
    sql.withTransaction(
      Effect.gen(function* () {
        yield* checkOwner;
        const saved =
          yield* sql`UPDATE factory_leases SET receipt_json=${encodeJson(receipt)},state='shipped'
        WHERE lease_id=${b.lease_id} AND state='active' RETURNING lease_id`;
        if (!saved.length) return yield* invalid("Factory lease is no longer active.");
        yield* sql`DELETE FROM thread_alerts WHERE source='agent' AND thread_id=${b.thread_id}`;
      }),
    );
  const decodeClosed = Schema.decodeEffect(
    Schema.fromJsonString(
      Schema.Struct({ task_id: Schema.String, outcome: Schema.Literal("closed") }),
    ),
  );
  const closeNoChange = Effect.fn("Factory.closeNoChange")(function* (
    b: Binding,
    input: { summary: string },
  ) {
    const summary = input.summary.trim();
    if ([...summary].length < 12)
      return yield* invalid(
        "Provide at least 12 characters of evidence for closing without changes.",
      );
    const badReceipt = () => invalid("Factory did not confirm closure without changes.");
    if (b.receipt_json) {
      const stored = yield* decodeClosed(b.receipt_json).pipe(Effect.mapError(badReceipt));
      if (stored.task_id !== b.factory_task_id) return yield* badReceipt();
    } else {
      if (!active(b)) return yield* invalid("Factory lease is not active.");
      const { task } = yield* client.closeNoChange(b.factory_task_id, { proof: proof(b), summary });
      if (
        task?.id !== b.factory_task_id ||
        task.state !== "done" ||
        task.done?.outcome !== "closed"
      )
        return yield* badReceipt();
      yield* saveResolution(b, { task_id: task.id, outcome: task.done.outcome });
    }
    return { ok: true, outcome: "closed" } as const;
  });
  const alreadyFixed = Effect.fn("Factory.alreadyFixed")(function* (
    b: Binding,
    { prNumber, summary }: { prNumber: number; summary: string },
  ) {
    const badReceipt = () => invalid("Factory did not confirm this merged pull request.");
    if (b.receipt_json) {
      const stored = yield* decodeReceipt(b.receipt_json).pipe(
        Effect.flatMap(decodeFixed),
        Effect.mapError(badReceipt),
      );
      if (stored.task_id !== b.factory_task_id || stored.pr_number !== prNumber)
        return yield* badReceipt();
      return stored;
    }
    // As with /ship, the fenced endpoint can replay a lost response after the remote lease closes.
    if (!active(b)) return yield* invalid("Factory lease is not active.");
    const result = yield* client.alreadyFixed(b.factory_task_id, {
      proof: proof(b),
      pr_number: prNumber,
      summary,
    });
    if (
      result.task?.id !== b.factory_task_id ||
      result.task.state !== "done" ||
      result.pr_number !== prNumber
    )
      return yield* badReceipt();
    const receipt = yield* decodeFixed({ ...result, task_id: result.task.id }).pipe(
      Effect.mapError(badReceipt),
    );
    yield* saveResolution(b, receipt);
    return receipt;
  });
  const complete = Effect.fn("Factory.complete")(function* (
    b: Binding,
    input: { intent_id?: string; pr_number?: number; pr_url?: string },
  ) {
    if (b.receipt_json) {
      const stored = (yield* decodeReceipt(b.receipt_json).pipe(
        Effect.mapError(() => invalid("Invalid stored Factory ship receipt.")),
      )) as API["ShipReceipt"];
      if (stored?.state !== "shipped" || stored.task_id !== b.factory_task_id)
        return yield* invalid("Invalid stored Factory ship receipt.");
      return stored;
    }
    if (!active(b)) return yield* invalid("Factory lease is not active.");
    let { intent_id, pr_number, pr_url } = input;
    if (!intent_id) {
      const task = yield* client.task(b.factory_task_id);
      if (task.state === "shipped") intent_id = task.delivery_intent_id;
    }
    if (!pr_number && !pr_url) {
      const [link] = yield* sql<{ url: string; number: number }>`SELECT
        json_extract(payload_json,'$.pullRequests[0].url') url,
        json_extract(payload_json,'$.pullRequests[0].number') number
        FROM orchestration_v2_projection_threads WHERE thread_id=${b.thread_id}
        AND json_array_length(payload_json,'$.pullRequests')=1`;
      pr_number = link?.number;
      pr_url = link?.url;
    }
    if (!intent_id || !pr_number || !pr_url)
      return yield* invalid(
        "Provide the accepted ship request's intent_id, pr_number and pr_url to verify shipment.",
      );
    // /ship replays the original fenced receipt even after the worker lease has settled.
    const receipt = yield* client.ship(b.factory_task_id, {
      ...proof(b),
      intent_id,
      pr_number,
      pr_url,
    });
    if (
      receipt.task_id !== b.factory_task_id ||
      receipt.intent_id !== intent_id ||
      receipt.state !== "shipped" ||
      !["enqueue_pending", "enqueued"].includes(receipt.stage) ||
      !Number.isSafeInteger(receipt.revision) ||
      receipt.revision < 1 ||
      !Number.isFinite(Date.parse(receipt.accepted_at))
    )
      return yield* invalid("Factory did not accept this shipment.");
    yield* sql`UPDATE factory_leases SET receipt_json=${encodeJson(receipt)},state='shipped' WHERE lease_id=${b.lease_id}`;
    return receipt;
  });
  return {
    client,
    operator,
    identity,
    slots,
    actor,
    binding,
    inventory,
    fence,
    reconcile,
    validate,
    requireOwned,
    canContinue,
    markHumanResumed,
    launching,
    andon,
    clearAndon,
    onAndonResolution: (handler: AndonHandler) => {
      resolveAndon = handler;
    },
    registerClaimTask: (handler: ClaimTask) => {
      claimTask = handler;
    },
    claimTask: (taskId: string) => (claimTask ? claimTask(taskId) : Effect.succeed(null)),
    resolve,
    alreadyFixed,
    closeNoChange,
    complete,
    uncertain: (lease: string) => uncertainLeases.has(lease),
    hasUncertain: () => uncertainLeases.size > 0,
    disconnect,
    checkOwner,
    loss,
    markUncertain: (lease: string) => uncertainLeases.add(lease),
    connected: isConnected,
    draining: isDraining,
  };
});

export type Authority = Effect.Success<ReturnType<typeof make>>;
export class FactoryAuthority extends Context.Reference<Authority | undefined>(
  "t3/FactoryAuthority",
  {
    defaultValue: () => undefined,
  },
) {}

const configuration = Effect.flatMap(
  HostProcess.Environment,
  // An unconfigured server can still serve personal tasks.
  (env) => {
    const url = env.GRAPHIDE_FACTORY_URL?.trim().replace(/\/+$/, "");
    if (!url) return Effect.undefined;
    const token = env.GRAPHIDE_FACTORY_TOKEN?.trim();
    const slots = Number(env.GRAPHIDE_FACTORY_SLOTS ?? 1);
    if (!token || !Number.isSafeInteger(slots) || slots < 1) {
      return Effect.die("Factory requires a worker bearer token and a positive slot count.");
    }
    const operatorToken = env.GRAPHIDE_FACTORY_OPERATOR_TOKEN?.trim();
    return Effect.succeed([
      new FactoryClient(url, token),
      slots,
      env.GRAPHIDE_FACTORY_ACTOR?.trim() || undefined,
      operatorToken ? new FactoryClient(url, operatorToken) : undefined,
    ] as const);
  },
);

export const layer = Layer.effect(
  FactoryAuthority,
  Effect.gen(function* () {
    const config = yield* configuration;
    if (!config) return undefined;
    const [client, slots, actor, operator] = config;
    const identity = yield* ServerEnvironmentIdentity;
    return yield* make(client, yield* identity.getEnvironmentId, slots, actor, operator).pipe(
      Effect.orDie,
    );
  }),
);
