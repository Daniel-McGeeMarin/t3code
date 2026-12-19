import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpBody, HttpClient, HttpClientRequest } from "effect/http";
import * as Schema from "effect/Schema";
import type { components, operations } from "./generated/factory-types.ts";
import { FactoryError } from "./ThreadLedger.ts";

export type API = components["schemas"];
type Wire = API;
type JsonObject = Record<string, Schema.Json>;

// OpenAPI still describes some free-form objects as empty records and omits
// fields returned by task detail. Keep those refinements at the HTTP boundary.
export type WaitFor = {
  target: "merged" | "dev_live" | "prod_live";
  deadline_hours?: number;
  after_wait_items?: readonly string[];
  after_wait_role?: API["TurnRole"];
};
export type Turn = Omit<API["Turn"], "ending"> & {
  ending?: API["TurnEnding"] | null;
  thread_bookmark_msg_id?: string | null;
  triggered_by?: string | null;
  started_at?: string | null;
  ended_at?: string | null;
};
type TaskFields = Omit<API["V3Task"], "wait_for"> & {
  wait_for?: WaitFor | null;
  sleep_until?: string | null;
  sleep_reason?: string | null;
  human_options?: string[];
  human_recommended?: string | null;
  turns_warning?: boolean;
  emergency_dismissed_at?: string | null;
  alarm_fire_at?: string | null;
  turns?: Turn[];
  active_agent?: API["ActiveAgent"] | null;
  inactive_reason?: string;
};
type TaskMetadata = Pick<
  API["Task"],
  | "revision"
  | "updated_at"
  | "blocked_by"
  | "autonomy"
  | "lane"
  | "landmark"
  | "project"
  | "source_kind"
  | "source_key"
  | "done"
> & {
  done_at?: string | null;
  delivery_intent_id?: string;
};
export type Task = TaskFields & Partial<TaskMetadata>;
export type TaskDetail = Task &
  Omit<API["TaskDetail"], "turns" | "wait_for"> & {
    turns: Turn[];
    revision: number;
    updated_at: string;
    blocked_by: string[];
  };
export type Claim = Omit<API["ClaimResponse"], "task" | "turn" | "prior_turns" | "wait_for"> & {
  task: Task;
  turn: Turn;
  prior_turns: Turn[];
  wait_for?: WaitFor | null;
  previous_attempt?: API["Checkpoint"] | null;
};
export type Heartbeat = API["HeartbeatV3"] &
  API["ValidateLease"] & {
    seq: number;
    acknowledged_commands: string[];
    thread_bookmark_msg_id?: string;
    checkpoint?: API["Checkpoint"];
  };
export type Command = Omit<API["Command"], "kind"> & { kind: API["Command"]["kind"] | "wake" };
type HeartbeatResult = Omit<API["HeartbeatResult"], "commands"> & { commands: Command[] };
type TaskConfig = {
  wait_for?: WaitFor | null;
  starter_turn?: API["V3Task"]["starter_turn"];
  auto_start?: boolean;
};
export type NewTask = API["NewTask"] &
  TaskConfig & { depends_on?: readonly string[]; provenance?: JsonObject };
type Override = Omit<API["FounderOverride"], "actions"> & {
  actions: readonly JsonObject[];
  requested_by_thread_id?: string;
  requested_by_task_id?: string;
};
type OverrideResult = Omit<API["FounderOverrideResponse"], "actions"> & { actions?: JsonObject[] };
type Buckets =
  | "emergencies"
  | "needsYou"
  | "running"
  | "sleeping"
  | "waitingRelease"
  | "ready"
  | "turnsWarnings";
export type Board = Omit<API["Board"], Buckets> &
  Record<Buckets, Task[]> & {
    founderOverrides?: OverrideResult[];
  };
export type GraphNode = Omit<API["GraphNode"], "task"> & { task: Task };
export type Graph = Omit<API["Graph"], "nodes" | "completedNodes"> & {
  nodes: GraphNode[];
  completedNodes: GraphNode[];
};

const id = encodeURIComponent;
const isFactoryError = Schema.is(FactoryError);

export class FactoryClient {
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
      if (response.status !== 200) {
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
    return this.request<HeartbeatResult>(`leases/${id(lease)}/heartbeat`, body);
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

  listTasks(
    params: NonNullable<operations["listTasks"]["parameters"]["query"]> & {
      emergency?: boolean;
      repo?: string;
    } = {},
  ) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params))
      if (value !== undefined) query.set(key, String(value));
    const suffix = query.toString();
    return this.request<Wire["TaskPage"]>(`tasks${suffix ? "?" + suffix : ""}`);
  }
  inspectTask(task: string, detail: "summary" | "full" = "full") {
    return this.request<TaskDetail>(`tasks/${id(task)}?detail=${detail}`);
  }
  editTask(task: string, body: Wire["TaskEdit"] & TaskConfig) {
    return this.request<Task>(`tasks/${id(task)}`, body, "PATCH");
  }
  wakeTask(task: string, body: Wire["WakeTask"] = {}) {
    return this.request<Wire["WakeResponse"]>(`tasks/${id(task)}/wake`, body);
  }
  interveneTask(task: string, body: Wire["Intervene"]) {
    return this.request<Wire["InterveneResponse"]>(`tasks/${id(task)}/intervene`, body);
  }
  createTask(body: NewTask) {
    return this.request<Wire["Task"]>("tasks", body);
  }
  endTurn(turnId: string, body: Wire["TurnEndRequest"]) {
    return this.request<Wire["TurnResult"]>(`turns/${id(turnId)}/end`, body);
  }
  replyTask(task: string, body: Wire["TaskReply"]) {
    return this.request<Wire["ReplyResponse"]>(`tasks/${id(task)}/reply`, body);
  }
  alarmAction(task: string, body: Wire["AlarmAction"]) {
    return this.request<Wire["AlarmResponse"]>(`tasks/${id(task)}/alarm`, body);
  }
  dismissEmergency(task: string) {
    return this.request<Wire["DismissResponse"]>(`tasks/${id(task)}/emergency/dismiss`, {});
  }
  createFounderOverride(body: Override) {
    return this.request<OverrideResult>("founder-overrides", body);
  }
  resolveFounderOverride(idValue: string, body: Wire["OverrideResolution"]) {
    return this.request<OverrideResult>(`founder-overrides/${id(idValue)}/resolve`, body);
  }
  listProviders() {
    return this.request<Wire["ProvidersResponse"]>("providers");
  }
  providerAction(provider: string, body: Wire["ProviderAction"]) {
    return this.request<Wire["Provider"]>(`providers/${id(provider)}`, body);
  }
  board() {
    return this.request<Board>("board");
  }
  graph(
    cursor?: string,
    includeTrashed = false,
    params: { state?: Wire["V3State"]; lane?: Wire["Lane"] } = {},
  ) {
    const query = new URLSearchParams();
    if (cursor) {
      query.set("cursor", cursor);
      query.set("limit", "500");
    }
    if (includeTrashed) query.set("include_trashed", "true");
    if (params.state) query.set("state", params.state);
    if (params.lane) query.set("lane", params.lane);
    const suffix = query.toString();
    return this.request<Graph>(`graph${suffix ? "?" + suffix : ""}`);
  }
  health() {
    return this.request<Wire["Health"]>("health/factory");
  }
  setLineup(task_ids: string[]) {
    return this.request<Wire["Lineup"]>("lineup", { task_ids }, "PUT");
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
  note(task: string, body: Wire["NoteInput"]) {
    return this.request<Wire["Note"]>(`tasks/${id(task)}/notes`, body);
  }
}
