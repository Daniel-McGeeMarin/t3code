import { CommandId, MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { type FactoryAgentEntry, type FactoryProviderHealth } from "@t3tools/contracts/factory";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { OrchestratorV2Shape } from "../orchestration-v2/Orchestrator.ts";
import { isContentRefusal } from "../provider/ContentRefusal.ts";
import { digest } from "./BoardProjection.ts";
import type { Authority, Binding } from "./FactoryAuthority.ts";
import type { Claim } from "./FactoryClient.ts";
import type { Run } from "./FactoryLiveness.ts";
import { encodeJson, invalid } from "./ThreadLedger.ts";

const key = (agent: FactoryAgentEntry) => agent.provider + ":" + agent.model;
export const healthyChain = (
  chain: readonly FactoryAgentEntry[],
  providers: readonly FactoryProviderHealth[],
) =>
  chain.filter(
    (agent) =>
      !providers.some(
        (p) =>
          (p.provider_id === key(agent) || p.provider_id === agent.provider) &&
          p.status !== "healthy",
      ),
  );

const tierOf = (agent: FactoryAgentEntry) => agent.options?.serviceTier;
// A bare provider:model in tried rules out every tier. With @tier, only that one.
const wasTried = (agent: FactoryAgentEntry, tried: readonly string[]) => {
  const id = key(agent);
  const tier = tierOf(agent);
  return (
    tried.includes(id) ||
    (tier === undefined
      ? tried.some((entry) => entry.startsWith(id + "@"))
      : tried.includes(id + "@" + tier))
  );
};

const decodeAgent = Schema.decodeEffect(ModelSelection);
export const selection = (agent: FactoryAgentEntry) =>
  decodeAgent(agent).pipe(Effect.mapError(() => invalid("Invalid Factory agent selection.")));

const Retry = Schema.Struct({
  source: Schema.String,
  message: Schema.String,
  attempt: Schema.Int,
  nextAt: Schema.Number,
  downgraded: Schema.Boolean,
  tried: Schema.Array(Schema.String),
  target: ModelSelection,
  reportSeq: Schema.NullOr(Schema.Int),
});
export type Retry = typeof Retry.Type;
const decodeRetry = Schema.decodeUnknownEffect(Schema.fromJsonString(Retry));
const decodeSelection = Schema.decodeUnknownOption(Schema.fromJsonString(ModelSelection));
const continuation =
  "The previous turn hit a transient provider error and is retrying automatically. Continue from where you left off.";

export const make = Effect.fn("Factory.recovery")(function* (
  factory: Authority,
  dispatch: OrchestratorV2Shape["dispatch"],
) {
  const sql = yield* SqlClient.SqlClient;
  const prepare = Effect.fn("Factory.prepareRecovery")(function* (
    b: Binding,
    claim: Claim,
    row: Run,
  ) {
    if (b.state !== "active" || !row) return;
    if (!row.run_id || row.status !== "failed") return;
    const previous = row.provider_retry_json
      ? yield* decodeRetry(row.provider_retry_json)
      : undefined;
    if (previous?.source === row.run_id) return previous;
    const parent = previous && previous.message === row.user_message_id ? previous : undefined;
    if (row.exhausted_run_id === row.run_id) return "exhausted" as const;
    const policy = claim.retry_policy;
    const failure = row.failure_class ?? row.error_code ?? "";
    const refused =
      failure === "content_refusal" || isContentRefusal(row.error_code, row.error_message);
    const speed =
      !refused &&
      /requested_speed_unavailable/i.test([row.error_code, row.error_message].join(" "));
    // Factory may still serve a policy that predates content_refusal.
    const skip =
      refused ||
      (
        policy?.skip_backoff_on ?? [
          "usage_limit",
          "permission_error",
          "validation_error",
          "content_refusal",
        ]
      ).includes(failure);
    const streamClosed = /event stream closed unexpectedly/i.test(row.error_message ?? "");
    const transport = failure === "transport_error" || streamClosed;
    if (
      !skip &&
      !speed &&
      !transport &&
      (row.retryable === 0 || !["usage_limit", "provider_error"].includes(failure))
    )
      return;
    const current = Option.getOrUndefined(decodeSelection(row.model_json));
    if (!current && (!row.provider_id || !row.model_id)) return;
    const model =
      current ?? (yield* selection({ provider: row.provider_id!, model: row.model_id! }));
    const id = model.instanceId + ":" + model.model;
    const chain = claim.provider_chain ?? [];
    const tier = model.options?.find((option) => option.id === "serviceTier")?.value;
    // Only capacity and connection faults can differ between tiers of one model.
    const tierFault =
      !refused &&
      !["usage_limit", "permission_error", "validation_error"].includes(failure) &&
      (speed || transport);
    const tried = [
      ...new Set([
        ...(parent?.tried ?? []),
        tierFault && tier !== undefined ? id + "@" + tier : id,
      ]),
    ];
    const tiers = chain.filter((agent) => key(agent) === id && tierOf(agent) !== undefined);
    const now = yield* Clock.currentTimeMillis;
    const base = {
      source: row.run_id,
      message: "factory:retry:" + digest(b.lease_id, b.fencing_token, row.run_id),
      tried,
      attempt: parent?.attempt ?? 0,
      downgraded: parent?.downgraded ?? false,
      nextAt: now,
      target: model,
      reportSeq: null,
    };
    const delay = (policy?.backoff_seconds ?? [30, 300])[base.attempt];
    let retry: Retry;
    if (
      speed &&
      !base.downgraded &&
      !tried.includes(id + "@default") &&
      policy?.downgrade_priority_on_speed_unavailable !== false
    ) {
      const listed = tiers.find((agent) => tierOf(agent) === "default");
      // Downgrading priority -> default is a fast tier step (<= 2s), never a 30s ordinary backoff.
      const downgradeDelay = delay !== undefined ? Math.min(delay, 2) : 2;
      retry = {
        ...base,
        downgraded: true,
        nextAt: now + downgradeDelay * 1000,
        target: listed
          ? yield* selection(listed)
          : {
              ...model,
              options: [
                ...(model.options ?? []).filter((o) => o.id !== "serviceTier"),
                { id: "serviceTier", value: "default" },
              ],
            },
      };
    } else if (
      !skip &&
      !(speed && tiers.length > 0) &&
      !(transport && row.retryable === 0) &&
      delay !== undefined
    ) {
      retry = { ...base, attempt: base.attempt + 1, nextAt: now + delay * 1000 };
    } else {
      const health = chain.some((agent) => !wasTried(agent, tried))
        ? yield* factory.client.getAgentConfig().pipe(
            Effect.map((s) => s.providers),
            Effect.orElseSucceed(() => []),
          )
        : [];
      const backup = healthyChain(chain, health).find((agent) => !wasTried(agent, tried));
      if (!backup) return "exhausted" as const;
      retry = {
        ...base,
        attempt: 0,
        downgraded: false,
        target: yield* selection(backup),
        // Another tier of the same model has not run yet, so the model has not failed.
        reportSeq: key(backup) === id ? null : b.seq + 1,
      };
    }
    return retry;
  });
  const plan = Effect.fn("Factory.recoveryPlan")(function* (b: Binding, claim: Claim, row: Run) {
    const decision = yield* prepare(b, claim, row);
    const retry = decision === "exhausted" ? undefined : decision;
    const continuing =
      row?.provider_retry_json &&
      row.user_message_id &&
      ["queued", "preparing", "starting", "running", "waiting"].includes(row.status ?? "") &&
      (yield* decodeRetry(row.provider_retry_json)).message === row.user_message_id;
    return {
      retry,
      retryJson: retry ? encodeJson(retry) : continuing ? row.provider_retry_json : null,
      exhaustedRunId: decision === "exhausted" ? (row?.run_id ?? null) : null,
    };
  });

  const resume = Effect.fn("Factory.resumeProvider")(function* (b: Binding, retry: Retry) {
    if (factory.draining() || !factory.connected() || factory.uncertain(b.lease_id)) return;
    yield* factory.requireOwned(b);
    const [current] = yield* sql`SELECT 1 FROM factory_leases l WHERE l.lease_id=${b.lease_id}
      AND l.state='active' AND json_extract(l.provider_retry_json,'$.source')=${retry.source}
      AND l.seq >= ${retry.reportSeq ?? 0}
      AND (SELECT run_id FROM orchestration_v2_projection_runs WHERE thread_id=l.thread_id ORDER BY ordinal DESC LIMIT 1)=${retry.source}`;
    if (!current) return;
    yield* dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(retry.message),
      messageId: MessageId.make(retry.message),
      threadId: ThreadId.make(b.thread_id),
      expectedLatestRunId: RunId.make(retry.source),
      createdBy: "agent",
      creationSource: "server",
      text: continuation,
      attachments: [],
      modelSelection: retry.target,
      dispatchMode: { type: "start_immediately" },
    });
  });
  return { plan, resume };
});
