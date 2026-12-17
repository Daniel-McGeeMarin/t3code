import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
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
};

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
  operator: FactoryClient = client,
) {
  const sql = yield* SqlClient.SqlClient;
  const [boot] = yield* sql<{
    generation: number;
  }>`INSERT INTO factory_boots VALUES(${environment_id},1)
    ON CONFLICT(environment_id) DO UPDATE SET generation=generation+1 RETURNING generation`;
  const identity = { environment_id, boot_generation: boot!.generation };
  const binding = (thread: string) =>
    sql<Binding>`SELECT * FROM factory_leases WHERE thread_id=${thread}`.pipe(
      Effect.map((rows) => rows[0]),
    );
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
  const reconcile = Effect.fn("Factory.reconcile")(function* (shutdown = false) {
    disconnect();
    if (shutdown) draining = true;
    const rows = yield* inventory;
    const result = yield* client.reconcile(environment_id, {
      boot_generation: identity.boot_generation,
      draining,
      leases: rows.map(({ lease_id, thread_id, fencing_token }) => ({
        lease_id,
        thread_id,
        fencing_token,
      })),
    });
    const now = yield* Clock.currentTimeMillis;
    if (!Array.isArray(result.leases)) return yield* invalid("Invalid Factory inventory.");
    uncertainLeases.clear();
    let uncertain = result.ownership_uncertain !== false || result.leases.length !== rows.length;
    for (const row of rows) {
      const directive = result.leases.find((l) => l.lease_id === row.lease_id);
      if (directive?.ownership === "revoked" || String(directive?.ownership) === "abandoned") {
        yield* sql`UPDATE factory_leases SET state='revoked' WHERE lease_id=${row.lease_id} AND state NOT IN ('shipped','stopped')`;
      } else if (directive?.ownership === "ownership_uncertain") {
        uncertainLeases.add(row.lease_id);
      } else if (
        directive?.ownership !== "owned" ||
        !(Date.parse(directive.lease_expires_at ?? "") > now)
      ) {
        uncertain = true;
      }
    }
    connected = !uncertain && result.draining === draining;
  });
  const validate = Effect.fn("Factory.validate")(
    function* (b: Binding) {
      if (
        !connected ||
        draining ||
        uncertainLeases.has(b.lease_id) ||
        b.environment_id !== environment_id ||
        b.state !== "active"
      )
        return false;
      const check = yield* client.validate(b.lease_id, fence(b));
      if (
        check.ownership !== "owned" ||
        !(Date.parse(check.lease_expires_at ?? "") > (yield* Clock.currentTimeMillis))
      ) {
        disconnect();
        return false;
      }
      return connected && !draining && (yield* binding(b.thread_id))?.state === "active";
    },
    Effect.onError(() => Effect.sync(disconnect)),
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
  const canContinue = Effect.fn("Factory.canContinue")(
    function* (thread: string) {
      const ready = launches.get(thread);
      if (ready) yield* Deferred.await(ready);
      const b = yield* binding(thread);
      return !b || (yield* validate(b));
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
  const andon = Effect.fn("Factory.andon")(function* (thread: string, question: string) {
    const b = yield* binding(thread);
    if (!b) return;
    yield* requireOwned(b);
    const task = yield* client.task(b.factory_task_id);
    if (task.gate?.kind === "andon" && task.gate.question === question) return;
    yield* client.gate(b.factory_task_id, {
      expected_revision: task.revision,
      proof: proof(b),
      decision: {
        kind: "andon",
        question,
        options: [{ id: "resume", effect: "resume" }],
        recommended: "resume",
      },
    });
  });
  const decodeReceipt = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
  const complete = Effect.fn("Factory.complete")(function* (
    b: Binding,
    input: { intent_id?: string; pr_number?: number; pr_url?: string },
  ) {
    if (b.receipt_json)
      return (yield* decodeReceipt(b.receipt_json).pipe(
        Effect.mapError(() => invalid("Invalid stored Factory ship receipt.")),
      )) as API["ShipReceipt"];
    if (b.state !== "active" || uncertainLeases.has(b.lease_id) || !connected || draining)
      return yield* invalid("Factory lease is not active.");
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
    launching,
    andon,
    complete,
    uncertain: (lease: string) => uncertainLeases.has(lease),
    hasUncertain: () => uncertainLeases.size > 0,
    disconnect,
    connected: () => connected,
    draining: () => draining,
  };
});

export type Authority = Effect.Success<ReturnType<typeof make>>;
export class FactoryAuthority extends Context.Reference<Authority | undefined>(
  "t3/FactoryAuthority",
  {
    defaultValue: () => undefined,
  },
) {}

export const layer = Layer.effect(
  FactoryAuthority,
  Effect.gen(function* () {
    const env = yield* HostProcess.Environment;
    const url = env.GRAPHIDE_FACTORY_URL?.trim().replace(/\/+$/, "");
    if (!url) return undefined;
    const token = env.GRAPHIDE_FACTORY_TOKEN?.trim();
    const slots = Number(env.GRAPHIDE_FACTORY_SLOTS ?? 1);
    if (!token || !Number.isSafeInteger(slots) || slots < 1) {
      return yield* Effect.die("Factory requires a worker bearer token and a positive slot count.");
    }
    const identity = yield* ServerEnvironmentIdentity;
    const operatorToken = env.GRAPHIDE_FACTORY_OPERATOR_TOKEN?.trim();
    return yield* make(
      new FactoryClient(url, token),
      yield* identity.getEnvironmentId,
      slots,
      env.GRAPHIDE_FACTORY_ACTOR?.trim() || undefined,
      operatorToken ? new FactoryClient(url, operatorToken) : undefined,
    ).pipe(Effect.orDie);
  }),
);
