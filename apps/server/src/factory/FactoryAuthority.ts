import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type * as SqlError from "effect/sql/SqlError";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { OwnershipLoss } from "../serverActivation.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import {
  FactoryClient,
  type API,
  type Claim,
  type Turn,
  type TurnEnd,
  type TurnResult,
} from "./FactoryClient.ts";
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
  provider_retry_json?: string | null;
  cursor: string;
  progress: string | null;
  diff: string | null;
  receipt_json: string | null;
  human_resumed_ordinal: number | null;
  revoked_at?: number | null;
};

export const threadBinding = (sql: SqlClient.SqlClient, thread: string) =>
  sql<Binding>`SELECT * FROM factory_leases WHERE thread_id=${thread}`.pipe(
    Effect.map((rows) => rows[0]),
  );

export type ContinuationVerdict = "allow" | "deny" | "retry";

const terminal = (b: Binding) => b.state === "stopped" || b.state === "shipped";

const humanResumed = (b: Binding, ordinal?: number) =>
  b.human_resumed_ordinal !== null && (ordinal === undefined || ordinal >= b.human_resumed_ordinal);

export const leaseProof = ({ lease_id, fencing_token }: Binding) => ({ lease_id, fencing_token });

const decode = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
export const readClaim = Effect.fn("Factory.readClaim")(function* (b: Binding) {
  const claim = (yield* decode(b.lease_json).pipe(
    Effect.mapError(() => invalid("Invalid Factory claim.")),
  )) as Claim & { previousRunOrdinal?: number };
  if (
    !claim?.turn?.id ||
    claim.turn.task_id !== b.factory_task_id ||
    claim.lease_id !== b.lease_id ||
    claim.fencing_token !== b.fencing_token ||
    !Array.isArray(claim.disallowed_tools)
  )
    return yield* invalid("Invalid Factory turn binding.");
  return claim;
});

export const isReviewEnding = (ending: TurnEnd["ending"]) =>
  ending === "approve" ||
  ending === "repair" ||
  ending === "redesign" ||
  ending === "escalate_human";

export const canShip = (claim: Claim) =>
  claim.turn.role !== "plan" &&
  claim.turn.role !== "review" &&
  claim.shipping_allowed !== false &&
  !claim.disallowed_tools.includes("ship");

const variables = (b: Binding, url: string, incidentKey?: string | null) => ({
  ...(incidentKey ? { FACTORY_INCIDENT_KEY: incidentKey } : {}),
  FACTORY_TASK_ID: b.factory_task_id,
  FACTORY_LEASE_ID: b.lease_id,
  FACTORY_FENCING_TOKEN: String(b.fencing_token),
  FACTORY_ATTEMPT: String(b.attempt_num),
  ...urlVariable(url),
});

const urlVariable = (url: string) => ({
  GRAPHIDE_FACTORY_URL: url,
});

/** Starts the name of every variable that configures this server's Factory connection. */
export const FACTORY_ENV_PREFIX = Object.keys(urlVariable(""))[0]!.slice(0, -"URL".length);

/** Marks a session as a review. The rest depends on the environment its adapter starts from. */
export const reviewSessionVariables: Record<string, string> = { T3_REVIEW_SESSION: "1" };

export const sessionVariables = Effect.fn("Factory.sessionVariables")(
  function* (b: Binding, url: string) {
    const claim = yield* readClaim(b);
    if (!canShip(claim)) return undefined;
    return variables(b, url, claim.task?.incident_key);
  },
  Effect.orElseSucceed(() => undefined),
);

const isReview = (b: Binding) =>
  readClaim(b).pipe(
    Effect.map((claim) => claim.turn.role === "review"),
    Effect.orElseSucceed(() => false),
  );

/** What a leased provider session starts with. A review gets no credentials and cannot push. */
export const leasedSessionVariables = Effect.fn("Factory.leasedSessionVariables")(function* (
  b: Binding,
  url: string,
): Effect.fn.Return<Record<string, string> | undefined> {
  return (yield* isReview(b)) ? reviewSessionVariables : yield* sessionVariables(b, url);
});

/**
 * A review runs with full access so its shell never waits for approval. This is what keeps it
 * from changing anything through T3's tools. It holds after the verdict, while the agent may
 * still be running, until a person takes the chat over.
 */
export const refuseReviewer = Effect.fn("Factory.refuseReviewer")(function* (
  b: Binding | undefined,
  action: string,
) {
  if (b && !(terminal(b) && humanResumed(b)) && (yield* isReview(b)))
    return yield* new FactoryError({
      status: 403,
      code: "forbidden",
      message: `A review turn cannot ${action}. End it with t3_factory_turn_end.`,
    });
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
  // Some responses identify a turn before its thread link has been published.
  // Fill only missing locators for this exact task, turn and environment.
  const locateTurns = Effect.fn("Factory.locateTurns")(function* (
    taskId: string,
    turns: Turn[],
    active?: API["ActiveAgent"] | null,
  ) {
    if (!active && turns.length === 0) return { turns, active };
    const candidates = turns.flatMap((t) => [t.thread_id, "factory-turn-" + t.id]).filter(Boolean);
    const rows = yield* sql<{
      thread_id: string;
      turn_id: string;
      bookmark: string | null;
      state: string;
    }>`
      WITH bindings AS (
        SELECT l.thread_id,l.lease_json,l.state
        FROM factory_leases l JOIN orchestration_v2_projection_threads t ON t.thread_id=l.thread_id
        WHERE l.factory_task_id=${taskId} AND l.environment_id=${environment_id} AND t.deleted_at IS NULL
          AND (l.state IN ('active','launching') OR l.thread_id IN (SELECT value FROM json_each(${encodeJson(candidates)})))
      )
      SELECT b.thread_id,json_extract(p.value,'$.id') turn_id,
        json_extract(p.value,'$.thread_bookmark_msg_id') bookmark,'stopped' state
      FROM bindings b,json_each(b.lease_json,'$.prior_turns') p
      WHERE json_extract(p.value,'$.thread_id')=b.thread_id AND json_extract(p.value,'$.environment_id')=${environment_id}
        AND json_extract(p.value,'$.task_id')=${taskId}
      UNION ALL
      SELECT thread_id,json_extract(lease_json,'$.turn.id'),json_extract(lease_json,'$.turn.thread_bookmark_msg_id'),state
      FROM bindings`;
    const byId = new Map(rows.map((row) => [row.turn_id, row]));
    const link = (turnId: string, thread?: string | null, env?: string | null) => {
      const row = byId.get(turnId);
      if (!row || (thread && thread !== row.thread_id) || (env && env !== environment_id)) return;
      return row;
    };
    const current = active && link(active.turn_id, active.thread_id, active.environment_id);
    return {
      active:
        active && current && current.state === "active"
          ? {
              ...active,
              thread_id: current.thread_id,
              environment_id,
              thread_bookmark_msg_id: active.thread_bookmark_msg_id || current.bookmark,
            }
          : active,
      turns: turns.map((turn) => {
        const row = turn.task_id === taskId && link(turn.id, turn.thread_id, turn.environment_id);
        return row
          ? {
              ...turn,
              thread_id: row.thread_id,
              environment_id,
              thread_bookmark_msg_id: turn.thread_bookmark_msg_id || row.bookmark,
            }
          : turn;
      }),
    };
  });
  const inspectTask = Effect.fn("Factory.inspectTask")(function* (
    taskId: string,
    detail: "summary" | "full",
  ) {
    const task = yield* client.inspectTask(taskId, detail);
    if (task.id !== taskId) return yield* invalid("Unexpected Factory task.");
    const located = yield* locateTurns(taskId, task.turns ?? [], task.active_agent).pipe(
      Effect.mapError(
        (cause) =>
          new FactoryError({
            status: 503,
            message: "Cannot read local Factory thread links.",
            cause,
          }),
      ),
    );
    return { ...task, turns: located.turns, active_agent: located.active ?? null };
  });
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
            WHEN json_extract(pending_json,'$.seq') <= ${seq} AND json_extract(pending_json,'$.run_status')='stopped' THEN 'stopped'
            WHEN ${cancel ? 1 : 0} THEN 'cancelling'
            ELSE state END
          WHERE lease_id=${row.lease_id} AND state IN ('launching','active','cancelling')`;
      }
      if (directive?.ownership === "revoked" || String(directive?.ownership) === "abandoned") {
        yield* sql`UPDATE factory_leases SET state='revoked', revoked_at=COALESCE(revoked_at, ${now})
          WHERE lease_id=${row.lease_id} AND state NOT IN ('shipped','stopped')`;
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
      const current = yield* binding(b.thread_id);
      return (
        current?.state === "active" &&
        current.lease_id === b.lease_id &&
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
  // Admission and recovery only need the local terminal fence. Provider start still
  // validates active leases with the owner, outside the orchestration lock.
  const blocksWake = Effect.fn("Factory.blocksWake")(function* (thread: string, ordinal?: number) {
    const b = yield* binding(thread);
    return b !== undefined && terminal(b) && !humanResumed(b, ordinal);
  });
  type ContinueOptions =
    | boolean
    | {
        readonly humanFollowup?: boolean;
        readonly allowHumanResumed?: boolean;
        readonly continuationOrdinal?: number;
      };
  /** The lease to check with its owner, or the answer when the local row settles it. */
  const localAdmission = Effect.fn("Factory.localAdmission")(function* (
    thread: string,
    options: ContinueOptions,
  ) {
    const ready = launches.get(thread);
    if (ready) yield* Deferred.await(ready);
    const b = yield* binding(thread);
    if (!b) return true;
    if (!terminal(b)) return b;
    const {
      humanFollowup = false,
      allowHumanResumed = true,
      continuationOrdinal,
    } = typeof options === "boolean"
      ? { humanFollowup: options, allowHumanResumed: options }
      : options;
    return humanFollowup || (allowHumanResumed && humanResumed(b, continuationOrdinal));
  });
  const canContinue = Effect.fn("Factory.canContinue")(
    function* (thread: string, options: ContinueOptions = {}) {
      const admission = yield* localAdmission(thread, options);
      return typeof admission === "boolean" ? admission : yield* validate(admission);
    },
    Effect.orElseSucceed(() => false),
  );
  /**
   * Like `canContinue`, but tells a lost lease from one whose owner cannot answer yet. A dropped
   * continuation never comes back, so only a definite answer may deny it.
   */
  const checkContinuation = Effect.fn("Factory.checkContinuation")(
    function* (
      thread: string,
      options: ContinueOptions = {},
    ): Effect.fn.Return<ContinuationVerdict, SqlError.SqlError> {
      const b = yield* localAdmission(thread, options);
      if (typeof b === "boolean") return b ? "allow" : "deny";
      if (b.state === "revoked" || b.state === "cancelling" || b.environment_id !== environment_id)
        return "deny";
      if (!isConnected() || uncertainLeases.has(b.lease_id)) return "retry";
      const check = yield* Effect.result(client.validate(b.lease_id, fence(b)));
      if (check._tag === "Failure") {
        if ([404, 409, 410].includes(check.failure.status)) return "deny";
        uncertainLeases.add(b.lease_id);
        return "retry";
      }
      const { ownership, lease_expires_at } = check.success;
      if (ownership === "revoked" || String(ownership) === "abandoned") return "deny";
      if (
        ownership !== "owned" ||
        !(Date.parse(lease_expires_at ?? "") > (yield* Clock.currentTimeMillis))
      ) {
        uncertainLeases.add(b.lease_id);
        return "retry";
      }
      const current = yield* binding(thread);
      return current?.lease_id === b.lease_id && active(current) ? "allow" : "retry";
    },
    // A failed local read says nothing about who owns the lease.
    Effect.orElseSucceed((): ContinuationVerdict => "retry"),
  );
  const requireOwned = Effect.fn("Factory.requireOwned")(function* (b: Binding) {
    if (!(yield* validate(b)))
      return yield* new FactoryError({
        status: 409,
        message: "Factory lease is no longer confirmed.",
      });
  });
  type ClaimTask = (taskId: string) => Effect.Effect<ThreadId | null, FactoryError>;
  let claimTask: ClaimTask | undefined;
  const endTurn = Effect.fn("Factory.endTurn")(function* (b: Binding, input: TurnEnd) {
    const claim = yield* readClaim(b);
    if (isReviewEnding(input.ending) && claim.turn.role !== "review")
      return yield* invalid("Only a review turn can submit a review verdict.");
    if (input.ending === "ship" && !canShip(claim))
      return yield* invalid("Shipping is disabled for this turn.");
    const matches = (result: TurnResult) =>
      result?.task?.id === b.factory_task_id &&
      result.turn_id === claim.turn.id &&
      result.ending === input.ending;
    if (b.receipt_json) {
      const receipt = (yield* decode(b.receipt_json).pipe(
        Effect.mapError(() => invalid("Invalid Factory receipt.")),
      )) as TurnResult;
      if (!matches(receipt)) return yield* invalid("This turn has already ended.");
      return receipt;
    }
    yield* requireOwned(b);
    const result = yield* client.endTurn(claim.turn.id, { ...input, ...leaseProof(b) });
    if (!matches(result)) return yield* invalid("Unexpected Factory turn receipt.");
    yield* sql`UPDATE factory_leases SET receipt_json=${encodeJson(result)},state='stopped',pending_json=NULL
      WHERE lease_id=${b.lease_id} AND fencing_token=${b.fencing_token}`;
    return result;
  });
  return {
    client,
    operator,
    identity,
    slots,
    actor,
    binding,
    locateTurns,
    inspectTask,
    inventory,
    fence,
    reconcile,
    validate,
    requireOwned,
    blocksWake,
    canContinue,
    checkContinuation,
    markHumanResumed,
    launching,
    endTurn,
    registerClaimTask: (handler: ClaimTask) => {
      claimTask = handler;
    },
    claimTask: (taskId: string) => (claimTask ? claimTask(taskId) : Effect.succeed(null)),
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
