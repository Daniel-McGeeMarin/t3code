import * as Effect from "effect/Effect";
import type { components } from "./generated/factory-types.ts";
import { FactoryError } from "./ThreadLedger.ts";

export type API = components["schemas"];
const id = encodeURIComponent;

export class FactoryClient {
  readonly url: string;
  readonly #token: string;
  constructor(url: string, token: string) {
    this.url = url;
    this.#token = token;
  }

  private request<T>(path: string, body?: object) {
    return Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(this.url + "/v1/" + path, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
          method: body ? "POST" : "GET",
          redirect: "error",
          headers: { Authorization: "Bearer " + this.#token, "Content-Type": "application/json" },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (response.status === 204 && path === "leases/claim") return null as T;
        if (response.status !== 200) {
          const problem = (await response.json().catch(() => null)) as API["Problem"] | null;
          throw new FactoryError({
            status: response.status,
            message: problem?.message ?? "Factory request failed",
            ...(problem?.code ? { code: problem.code } : {}),
          });
        }
        const value: unknown = await response.json();
        if (!value || typeof value !== "object") throw new Error("Invalid Factory response");
        return value as T;
      },
      catch: (cause) =>
        cause instanceof FactoryError
          ? cause
          : new FactoryError({ status: 503, message: "Factory unavailable", cause }),
    });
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
  gate(task: string, body: API["RaiseGate"]) {
    return this.request<API["Task"]>(`tasks/${id(task)}/gate`, body);
  }
  resolveGate(task: string, body: API["ResolveGate"]) {
    return this.request<API["Task"]>(`tasks/${id(task)}/gate/resolve`, body);
  }
  ship(task: string, body: API["Ship"]) {
    return this.request<API["ShipReceipt"]>(`tasks/${id(task)}/ship`, body);
  }
  subtask(task: string, body: API["NewTask"] & { proof: API["Proof"] }) {
    return this.request<API["Task"]>(`tasks/${id(task)}/subtasks`, body);
  }
  board() {
    return this.request<API["Board"]>("board");
  }
  graph() {
    return this.request<API["Graph"]>("graph");
  }
  health() {
    return this.request<API["Health"]>("health/factory");
  }
}
