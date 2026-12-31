import {
  FactoryAgentConfigSnapshot,
  type FactoryAgentRoutingConfig,
} from "@t3tools/contracts/factory";
import type {
  FactoryEmergencyPhase,
  FactoryTurnEnding,
  FactoryWaitFor,
} from "@t3tools/contracts/factory";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpBody from "effect/http/HttpBody";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Latch from "effect/Latch";
import * as Schema from "effect/Schema";
import type { components, operations } from "./generated/factory-types.ts";
import { FactoryError } from "./ThreadLedger.ts";

export type API = components["schemas"];
type Phase = { emergency_phase?: Extract<FactoryEmergencyPhase, "contained" | "non_fire"> };
type Wire = API;
type JsonObject = Record<string, Schema.Json>;

// Narrow free-form response fields at the HTTP boundary.
export type Turn = Omit<API["Turn"], "ending"> & {
  ending?: FactoryTurnEnding | null;
};
type LeaseProof = Pick<API["TurnEndRequest"], "lease_id" | "fencing_token">;
export type TurnEnd = Omit<
  API["TurnEndRequest"],
  | "ending"
  | "findings"
  | "emergency_phase"
  | "wait_on_tasks"
  | "reuse_thread_role"
  | keyof LeaseProof
> & {
  findings?: readonly API["ReviewFinding"][];
  reuse_thread_role?: string;
} & Phase &
  (
    | { ending: API["TurnEndRequest"]["ending"]; repo?: string }
    | { ending: "wait"; wait_on_tasks: readonly string[] }
  );
export type DeliveryPhase =
  | "review"
  | "ci_checks"
  | "queueing"
  | "merge_queue"
  | "rolling_dev"
  | "rolling_prod"
  | "release_paused";
export type FailedCheck = {
  name: string;
  conclusion: string;
  details_url?: string;
};
export type DeliveryProjection = {
  phase: DeliveryPhase;
  pr_number?: number;
  pr_url?: string;
  stage_entered_at?: string | null;
  dev_live_at?: string | null;
  release_pause_reason?: string;
  failed_checks?: FailedCheck[];
};
export type Task = Omit<API["V3Task"], "turns" | "wait_for"> & {
  pr_url?: string | null;
  pr_number?: number | null;
  merged_sha?: string | null;
  delivery?: DeliveryProjection | null;
  delivery_stage?: API["DeliveryStage"];
  first_completed_at?: string | null;
  turns?: Turn[];
  emergency_phase?: FactoryEmergencyPhase;
  wait_for?: API["WaitFor"] | { kind: "tasks"; task_ids: string[] };
  done_outcome?: API["Done"]["outcome"] | null;
};
export type TaskDetail = Omit<API["TaskDetail"], "turns" | "wait_for"> &
  Task & {
    turns: Turn[];
    events?: Array<{ kind: string; payload?: { merged_sha?: string; repo?: string } }>;
  };
export type TurnResult = Omit<API["TurnResult"], "task" | "turn" | "ending"> & {
  task: Task;
  turn: Turn;
  ending: FactoryTurnEnding;
};
export type ReviewPolicyClaimContext = API["ReviewPolicy"];
export type Claim = Omit<API["ClaimResponse"], "task" | "turn" | "prior_turns" | "wait_for"> & {
  wait_for?: Task["wait_for"];
  task: Task;
  turn: Turn;
  prior_turns: Turn[];
  boot_generation?: number;
};
export type Heartbeat = API["HeartbeatV3"] &
  API["ValidateLease"] & {
    seq: number;
    acknowledged_commands: string[];
  };
export type Command = API["Command"];
export type NewTask = API["NewTask"];
export type ReparentDependenciesRequest = {
  to_task_id: string;
};
export type ReparentDependenciesResponse = {
  from_task_id: string;
  to_task_id: string;
  updated_dependent_ids: string[];
};
export type MergeTasksRequest = {
  absorbed_task_id: string;
  reason?: string;
  inherit_blockers?: boolean;
};
export type MergeTasksResult = {
  dominant: Task;
  absorbed: Task;
  updated_dependent_ids: string[];
  inherited_blockers: string[];
};
type Override = Omit<API["FounderOverride"], "actions"> & { actions: readonly JsonObject[] };
type OverrideResult = Omit<API["FounderOverrideResponse"], "actions"> & { actions?: JsonObject[] };
type Buckets =
  | "emergencies"
  | "needsYou"
  | "running"
  | "sleeping"
  | "waitingRelease"
  | "ready"
  | "turnsWarnings";
export type Roster = {
  task_ids: string[];
  queue_pinned?: string[];
  lineup_size?: number;
};
export type RosterUpdate = {
  task_ids?: string[];
  queue_pinned?: string[];
  lineup_size?: number;
};
export type Board = Omit<
  API["Board"],
  Buckets | "messReports" | "founderOverrides" | "tasks" | "lineup"
> &
  Record<Buckets, Task[]> & {
    messReports?: Task[];
    lineup: API["Lineup"] & {
      queue_pinned?: string[];
      lineup_size?: number;
    };
    queue_pinned?: string[];
    queuePinnedTasks?: Task[];
    lineup_size?: number;
    tasks?: Task[];
    founderOverrides?: OverrideResult[];
    founder_overrides?: OverrideResult[];
  };
export type GraphNode = Omit<API["GraphNode"], "task"> & { task: Task };
export type Graph = Omit<API["Graph"], "nodes" | "completedNodes"> & {
  nodes: GraphNode[];
  completedNodes: GraphNode[];
};

export type ProductionReplicaWire = {
  name: string;
  role: string;
  version: string;
  ready?: boolean;
};

export type SlowQueryWire = {
  name: string;
  region?: string;
  duration_seconds: number;
  count?: number;
};

export type ProductionHealthWire = {
  status: string;
  observed_at: string | null;
  source?: string;
  running_vms: number | null;
  queued_jobs: number | null;
  oldest_queue_wait_seconds: number | null;
  stalled_regions?: string[];
  slow_queries?: SlowQueryWire[];
  replicas?: ProductionReplicaWire[];
  stale: boolean;
  converged: boolean | null;
};

export type IncidentDetectorWire = {
  detector: string;
  region?: string;
  status: string;
  alert_count: number;
  first_seen_at: string;
  last_seen_at: string;
};

export type AffectedCustomerWire = {
  customer: string;
  status: string;
  alert_count: number;
  first_seen_at: string;
  last_seen_at: string;
  detectors?: IncidentDetectorWire[];
};

export type IncidentModelWire = {
  provider: string;
  model: string;
  service_tier?: string;
};

export type IncidentChatWire = {
  task_id: string;
  title: string;
  state: Task["state"];
  active: boolean;
  role?: Turn["role"];
  turn_id?: string;
  thread_id?: string;
  environment_id?: string;
  thread_bookmark_msg_id?: string;
  model: IncidentModelWire | null;
  started_at: string | null;
  ended_at: string | null;
};

export type IncidentFixWire = IncidentChatWire & {
  repo?: string;
  stage: string;
  sev1_fast_path: boolean;
  review: string;
  delivery: DeliveryProjection | null;
  audit: IncidentChatWire | null;
};

export type IncidentEdgeWire = {
  from: string;
  to: string;
  kind: string;
};

export type IncidentGraphWire = {
  commander: IncidentChatWire;
  supporting?: IncidentChatWire[];
  fixes?: IncidentFixWire[];
  active_fix_task_id: string | null;
  edges?: IncidentEdgeWire[];
};

export type IncidentWire = {
  id: string;
  title: string;
  incident_key: string;
  generation: number;
  platform: boolean;
  status: string;
  stage: string;
  opened_at: string;
  started_at: string;
  contained_at: string | null;
  recovered_at: string | null;
  downtime_seconds: number;
  alarm_state: Task["alarm_state"];
  ring_at: string | null;
  emergency_dismissed_at: string | null;
  regions?: string[];
  alert_count: number;
  affected_customers?: AffectedCustomerWire[];
  coordination: IncidentGraphWire;
};

export type IncidentFeedWire = {
  server_time: string;
  production: ProductionHealthWire;
  incidents?: IncidentWire[];
};

export function taskWait(wait: FactoryWaitFor): API["WaitFor"] {
  return {
    target: wait.target,
    ...(wait.deadlineHours !== undefined ? { deadline_hours: wait.deadlineHours } : {}),
    ...(wait.afterWaitRole ? { after_wait_role: wait.afterWaitRole } : {}),
    ...(wait.afterWaitItems ? { after_wait_items: [...wait.afterWaitItems] } : {}),
  };
}

const id = encodeURIComponent;
const decodeAgentConfig = Schema.decodeUnknownEffect(FactoryAgentConfigSnapshot);
const isFactoryError = Schema.is(FactoryError);

export type Intervention = Wire["Intervene"] & { reuse_thread?: boolean };
export type TaskReply = Wire["TaskReply"] & {
  selected_option?: string;
  reply_intent?: "approve" | "ask" | "reject";
};
type DirectReply = {
  claim_immediately: true;
  worker_id: string;
  thread_id: string;
  environment_id: string;
  thread_bookmark_msg_id: string;
  reuse_thread: true;
};

export class FactoryClient {
  readonly boardChanged = Latch.makeUnsafe();
  readonly url: string;
  readonly #token: string;
  constructor(url: string, token: string) {
    this.url = url.replace(/\/+$/, "");
    this.#token = token;
  }

  private request<T>(
    path: string,
    body?: object,
    method: "POST" | "GET" | "PUT" | "PATCH" = body === undefined ? "GET" : "POST",
    expectedStatus = 200,
  ) {
    const url = this.url + "/v1/" + path;
    const headers = { Authorization: "Bearer " + this.#token, "Content-Type": "application/json" };
    return Effect.gen(function* () {
      const client = HttpClient.withScope(yield* HttpClient.HttpClient);
      const response = yield* client.execute(
        HttpClientRequest.make(method)(url, {
          headers,
          ...(body === undefined ? {} : { body: yield* HttpBody.json(body) }),
        }),
      );
      if (response.status === 204 && path === "leases/claim") return null as T;
      if (response.status !== expectedStatus) {
        const problem = (yield* response.json.pipe(Effect.orElseSucceed(() => null))) as
          | Wire["Problem"]
          | null;
        return yield* new FactoryError({
          status: response.status,
          message: problem?.message ?? "Factory request failed",
          ...(problem?.code ? { code: problem.code } : {}),
        });
      }
      const value = yield* response.json;
      if (!value || typeof value !== "object")
        return yield* new FactoryError({ status: 503, message: "Invalid Factory response" });
      return value as T;
    }).pipe(
      Effect.scoped,
      Effect.provide(FetchHttpClient.layer),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.withTracerEnabled(false),
      Effect.timeout("8 seconds"),
      Effect.mapError((cause) =>
        isFactoryError(cause)
          ? cause
          : new FactoryError({ status: 503, message: "Factory unavailable", cause }),
      ),
    );
  }

  claim(body: Wire["Claim"]) {
    return this.request<Claim | null>("leases/claim", body);
  }
  heartbeat(lease: string, body: Heartbeat) {
    return this.request<Wire["HeartbeatResult"]>(`leases/${id(lease)}/heartbeat`, body);
  }
  validate(lease: string, body: Wire["ValidateLease"]) {
    return this.request<Wire["Ownership"]>(`leases/${id(lease)}/validate`, body);
  }
  revoke(lease: string, body: Wire["RevokeLease"]) {
    return this.request<Wire["Revocation"]>(`leases/${id(lease)}/revoke`, body);
  }
  reconcile(environment: string, body: Wire["Inventory"]) {
    return this.request<Wire["Reconciliation"]>(`environments/${id(environment)}/reconcile`, body);
  }

  listTasks(params: NonNullable<operations["listTasks"]["parameters"]["query"]> = {}) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) query.set(key, String(value));
    const suffix = query.toString();
    return this.request<Wire["TaskPage"]>(`tasks${suffix ? "?" + suffix : ""}`);
  }
  inspectTask(task: string, detail: "summary" | "full" = "full") {
    return this.request<TaskDetail>(`tasks/${id(task)}?detail=${detail}`);
  }
  editTask(task: string, body: Omit<Wire["TaskEdit"], "emergency_phase"> & Phase) {
    return this.request<Task>(`tasks/${id(task)}`, body, "PATCH");
  }
  wakeTask(task: string, body: Wire["WakeTask"] = {}) {
    return this.request<Wire["WakeResponse"]>(`tasks/${id(task)}/wake`, body);
  }
  interveneTask(task: string, body: Intervention) {
    return this.request<Wire["InterveneResponse"]>(`tasks/${id(task)}/intervene`, body);
  }
  createTask(body: NewTask) {
    return this.request<Wire["Task"]>("tasks", body);
  }
  createChatTask(body: NewTask & Omit<DirectReply, "reuse_thread"> & { role: "execute" }) {
    return this.request<Task & { lease: Claim }>("tasks", body, "POST", 201);
  }
  endTurn(turnId: string, body: TurnEnd & LeaseProof) {
    return this.request<TurnResult>(`turns/${id(turnId)}/end`, body);
  }
  replyTask(task: string, body: TaskReply | (TaskReply & DirectReply)) {
    return this.request<
      | Wire["ReplyResponse"]
      | {
          task: Task;
          lease: Claim;
          prior_sleep_until?: string | null;
          prior_sleep_reason?: string | null;
        }
    >(`tasks/${id(task)}/reply`, body);
  }
  alarmAction(task: string, body: Wire["AlarmAction"] & { expected_generation?: number }) {
    return this.request<Wire["AlarmResponse"]>(`tasks/${id(task)}/alarm`, body);
  }
  dismissEmergency(task: string, body: { dismissed?: boolean; expected_generation?: number } = {}) {
    return this.request<Wire["DismissResponse"]>(`tasks/${id(task)}/dismiss-emergency`, body);
  }
  /** The v3 operator route. */
  dismissEmergencyOperator(
    task: string,
    body: { dismissed?: boolean; expected_generation?: number } = {},
  ) {
    return this.request<Wire["DismissResponse"]>(`tasks/${id(task)}/emergency/dismiss`, body);
  }
  createFounderOverride(body: Override) {
    return this.request<OverrideResult>("founder-overrides", body);
  }
  resolveFounderOverride(idValue: string, body: Wire["OverrideResolution"]) {
    return this.request<OverrideResult>(`founder-overrides/${id(idValue)}/resolve`, body);
  }
  private agentConfig(config?: FactoryAgentRoutingConfig) {
    return this.request<unknown>("agents/config", config, config ? "PUT" : "GET").pipe(
      Effect.flatMap((value) =>
        decodeAgentConfig(value).pipe(
          Effect.mapError(
            (cause) =>
              new FactoryError({
                status: 503,
                message: "Invalid Factory agent configuration.",
                cause,
              }),
          ),
        ),
      ),
    );
  }
  getAgentConfig() {
    return this.agentConfig();
  }
  updateAgentConfig(config: FactoryAgentRoutingConfig) {
    return this.agentConfig(config);
  }
  getReviewConfig() {
    return this.request<JsonObject>("reviews/config");
  }
  updateReviewConfig(config: JsonObject) {
    return this.request<JsonObject>("reviews/config", config, "PUT");
  }
  listReviewShadow() {
    return this.request<Schema.Json>("reviews/shadow");
  }
  listProviders() {
    return this.request<Wire["ProvidersResponse"]>("providers");
  }
  providerAction(provider: string, body: Wire["ProviderAction"]) {
    return this.request<Wire["ProviderHealthRow"]>(`providers/${id(provider)}`, body);
  }
  board() {
    return this.request<Board>("board");
  }
  graph(
    cursor?: string,
    includeTrashed = false,
    params: Pick<
      NonNullable<operations["getGraph"]["parameters"]["query"]>,
      "state" | "lane" | "emergency" | "repo" | "include_telemetry"
    > = {},
  ) {
    const query = new URLSearchParams();
    if (cursor) {
      query.set("cursor", cursor);
      query.set("limit", "500");
    }
    if (includeTrashed) query.set("include_trashed", "true");
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) query.set(key, String(value));
    const suffix = query.toString();
    return this.request<Graph>(`graph${suffix ? "?" + suffix : ""}`);
  }
  pipelineHealth() {
    return this.request<{ report: unknown; updated_at: string | null }>("ops/pipeline-health");
  }
  productionHealth() {
    return this.request<ProductionHealthWire>("ops/production-health");
  }
  digest(windowHours?: number) {
    return this.request<Wire["DigestResponse"]>(
      "digest" + (windowHours === undefined ? "" : `?window_hours=${windowHours}`),
    );
  }
  health() {
    return this.request<Wire["Health"]>("health/factory");
  }
  incidents(params: NonNullable<operations["listIncidents"]["parameters"]["query"]> = {}) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) query.set(key, String(value));
    const suffix = query.toString();
    return this.request<Wire["IncidentFeed"]>(`incidents${suffix ? "?" + suffix : ""}`);
  }
  /** Resolves an absorbed fire or a repair task to the outage it belongs to. */
  incident(task: string) {
    return this.request<Wire["IncidentFeed"]>(`incidents/${id(task)}`);
  }
  setLineup(task_ids: string[]) {
    return this.request<Roster>("lineup", { task_ids }, "PUT");
  }
  updateRoster(body: RosterUpdate) {
    return this.request<Roster>("roster", body, "PUT");
  }
  lineupHistory(
    params: { q?: string; limit?: number; cursor?: string; include_active?: boolean } = {},
  ) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) query.set(key, String(value));
    const suffix = query.toString();
    return this.request<Wire["LineupHistoryPage"]>(`lineup/history${suffix ? "?" + suffix : ""}`);
  }

  transition(task: string, body: Wire["Transition"]) {
    return this.request<Wire["Task"]>(`tasks/${id(task)}/transition`, body);
  }
  dependencies(task: string, body: Wire["Dependencies"]) {
    return this.request<Wire["Task"]>(`tasks/${id(task)}/dependencies`, body, "PUT");
  }
  reparentDependencies(fromTask: string, body: ReparentDependenciesRequest) {
    return this.request<ReparentDependenciesResponse>(
      `tasks/${id(fromTask)}/reparent-dependencies`,
      body,
    );
  }
  mergeTasks(dominantTask: string, body: MergeTasksRequest) {
    return this.request<MergeTasksResult>(`tasks/${id(dominantTask)}/merge`, body);
  }
  note(task: string, body: Wire["NoteInput"]) {
    return this.request<Wire["Note"]>(`tasks/${id(task)}/notes`, body);
  }
}
