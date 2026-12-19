import * as Effect from "effect/Effect";
import { FetchHttpClient, HttpBody, HttpClient, HttpClientRequest } from "effect/http";
import * as Schema from "effect/Schema";
import type { components } from "./generated/factory-types.ts";
import { FactoryError } from "./ThreadLedger.ts";

export type API = components["schemas"];
const id = encodeURIComponent;
const isFactoryError = Schema.is(FactoryError);

export class FactoryClient {
  readonly url: string;
  readonly #token: string;
  constructor(url: string, token: string) {
    this.url = url;
    this.#token = token;
  }

  private request<T>(
    path: string,
    body?: object,
    method: "POST" | "GET" | "PUT" | "PATCH" = body ? "POST" : "GET",
  ) {
    const url = this.url + "/v1/" + path;
    const headers = { Authorization: "Bearer " + this.#token, "Content-Type": "application/json" };
    return Effect.gen(function* () {
      const client = HttpClient.withScope(yield* HttpClient.HttpClient);
      const response = yield* client.execute(
        HttpClientRequest.make(method)(url, {
          headers,
          ...(body ? { body: yield* HttpBody.json(body) } : {}),
        }),
      );
      if (response.status === 204 && path === "leases/claim") return null as T;
      if (response.status !== 200) {
        const problem = (yield* response.json.pipe(Effect.orElseSucceed(() => null))) as
          | API["Problem"]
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

  claim(body: API["Claim"]) {
    return this.request<API["Lease"] | null>("leases/claim", body);
  }
  heartbeat(lease: string, body: API["Heartbeat"]) {
    return this.request<API["HeartbeatResult"]>(`leases/${id(lease)}/heartbeat`, body);
  }
  validate(lease: string, body: API["ValidateLease"]) {
    return this.request<API["Ownership"]>(`leases/${id(lease)}/validate`, body);
  }
  revoke(lease: string, body: API["RevokeLease"]) {
    return this.request<API["Revocation"]>(`leases/${id(lease)}/revoke`, body);
  }
  reconcile(environment: string, body: API["Inventory"]) {
    return this.request<API["Reconciliation"]>(`environments/${id(environment)}/reconcile`, body);
  }
  task(task: string) {
    return this.request<API["Task"]>(`tasks/${id(task)}`);
  }
  tasksBatch(ids: readonly string[]) {
    const query = new URLSearchParams({ ids: ids.join(",") });
    return this.request<API["Batch"]>(`tasks/batch?${query.toString()}`);
  }
  edit(task: string, body: API["TaskEdit"]) {
    return this.request<API["Task"]>(`tasks/${id(task)}`, body, "PATCH");
  }
  setOrigin(task: string, body: API["OriginEdit"]) {
    return this.request<API["Task"]>(`tasks/${id(task)}/origin`, body, "PUT");
  }
  gate(
    task: string,
    body: Omit<API["RaiseGate"], "decision"> & {
      decision: API["Decision"] | (Omit<API["Decision"], "recommended"> & { kind: "andon" });
    },
  ) {
    return this.request<API["Task"]>(`tasks/${id(task)}/gate`, body);
  }
  resolveGate(task: string, body: API["ResolveGate"]) {
    return this.request<API["Task"]>(`tasks/${id(task)}/gate/resolve`, body);
  }
  ship(task: string, body: API["Ship"]) {
    return this.request<API["ShipReceipt"]>(`tasks/${id(task)}/ship`, body);
  }
  closeNoChange(task: string, body: API["CloseNoChange"]) {
    return this.request<API["CloseNoChangeReceipt"]>(`tasks/${id(task)}/close-no-change`, body);
  }
  alreadyFixed(task: string, body: { proof: API["Proof"]; pr_number: number; summary: string }) {
    return this.request<{
      task: API["Task"];
      pr_number: number;
      pr_url: string;
      merged_sha: string;
    }>(`tasks/${id(task)}/already-fixed`, body);
  }
  create(body: API["NewTaskInput"]) {
    return this.request<API["Task"]>("tasks", body);
  }
  transition(task: string, body: API["Transition"]) {
    return this.request<API["Task"]>(`tasks/${id(task)}/transition`, body);
  }
  dependencies(task: string, body: API["Dependencies"]) {
    return this.request<API["Task"]>(`tasks/${id(task)}/dependencies`, body, "PUT");
  }
  note(task: string, body: API["NoteInput"]) {
    return this.request<API["Note"]>(`tasks/${id(task)}/notes`, body);
  }
  setLineup(task_ids: string[]) {
    return this.request<API["Lineup"]>("lineup", { task_ids }, "PUT");
  }
  subtask(task: string, body: API["NewTaskInput"] & { proof?: API["Proof"] }) {
    return this.request<API["Task"]>(`tasks/${id(task)}/subtasks`, body);
  }
  board() {
    return this.request<API["Board"]>("board");
  }
  lineupHistory(params?: {
    q?: string;
    limit?: number;
    cursor?: string;
    include_active?: boolean;
  }) {
    const query = new URLSearchParams();
    if (params?.q !== undefined) query.set("q", params.q);
    if (params?.limit !== undefined) query.set("limit", String(params.limit));
    if (params?.cursor !== undefined) query.set("cursor", params.cursor);
    if (params?.include_active !== undefined)
      query.set("include_active", String(params.include_active));
    const suffix = query.toString();
    return this.request<API["LineupHistoryPage"]>(`lineup/history${suffix ? "?" + suffix : ""}`);
  }
  graph(cursor?: string, includeTrashed = false) {
    const params = new URLSearchParams();
    if (cursor) {
      params.set("cursor", cursor);
      params.set("limit", "500");
    }
    if (includeTrashed) params.set("include_trashed", "true");
    const query = params.toString();
    return this.request<API["Graph"]>(`graph${query ? "?" + query : ""}`);
  }
  health() {
    return this.request<API["Health"]>("health/factory");
  }
}
