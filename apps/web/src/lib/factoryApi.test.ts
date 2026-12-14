import type {
  FactoryCapsule,
  FactoryLineage,
  FactoryOpsAction,
  FactoryOpsStrip,
  FactoryRecall,
} from "@t3tools/contracts";
import { describe, expect, expectTypeOf, it } from "vite-plus/test";

import {
  createFactoryApi,
  type LineageTree,
  type OpsAction,
  type OpsStripSnapshot,
  readLineageTree,
  readOpsStripSnapshot,
  readRecallResult,
  type RecallResult,
  type ThreadCapsule,
} from "./factoryApi";

function serverAnswering(body: unknown, init: { status?: number; contentType?: string } = {}) {
  const requests: Array<{ readonly url: string; readonly init: RequestInit }> = [];
  const api = createFactoryApi({
    resolveUrl: (path, search) =>
      `http://localhost${path}${search ? `?${new URLSearchParams(search).toString()}` : ""}`,
    readBearerToken: async () => "token",
    origin: () => "http://localhost",
    fetch: async (url, requestInit) => {
      requests.push({ url, init: requestInit });
      return new Response(typeof body === "string" ? body : JSON.stringify(body), {
        status: init.status ?? 200,
        headers: { "content-type": init.contentType ?? "application/json" },
      });
    },
  });
  return { api, requests };
}

describe("factoryApi", () => {
  it("treats a server without the factory backend as unavailable, not as an error", async () => {
    const spaShell = serverAnswering("<!doctype html>", { contentType: "text/html" });
    expect(await spaShell.api.opsStrip()).toEqual({ status: "unavailable" });
    const notFound = serverAnswering({ error: "not found" }, { status: 404 });
    expect(await notFound.api.lineage()).toEqual({ status: "unavailable" });
  });

  it("reports a failing backend with the reason it gave", async () => {
    const { api } = serverAnswering({ error: "ledger locked" }, { status: 500 });
    expect(await api.opsAction({ action: "ledger_revert", payload: { ledgerId: "l" } })).toEqual({
      status: "failed",
      message: "ledger locked",
    });
  });

  it("posts an ops action as the contract's action and payload", async () => {
    const { api, requests } = serverAnswering({ threadId: "thread-neon" });
    const result = await api.opsAction({
      action: "open_wave2_neon_thread",
      payload: { incidentId: "inc-1", ledgerId: "led-1" },
    });
    expect(result).toEqual({ status: "ok", data: { threadId: "thread-neon" } });
    expect(requests[0]!.url).toBe("http://localhost/api/factory/ops-action");
    expect(requests[0]!.init.method).toBe("POST");
    expect(new Headers(requests[0]!.init.headers).get("authorization")).toBe("Bearer token");
    expect(JSON.parse(String(requests[0]!.init.body))).toEqual({
      action: "open_wave2_neon_thread",
      payload: { incidentId: "inc-1", ledgerId: "led-1" },
    });
  });

  it("sends the recall query and the thread id as the routes expect", async () => {
    const { api, requests } = serverAnswering({ groups: [], elapsedMs: 3 });
    await api.recall("dep disk");
    await api.capsule("thread/1");
    expect(requests.map((request) => request.url)).toEqual([
      "http://localhost/api/factory/recall?q=dep+disk",
      "http://localhost/api/factory/thread/thread%2F1/capsule",
    ]);
  });
});

describe("factory response readers", () => {
  it("stays assignable from the server's wire contract", () => {
    expectTypeOf<FactoryOpsStrip>().toExtend<OpsStripSnapshot>();
    expectTypeOf<FactoryLineage>().toExtend<LineageTree>();
    expectTypeOf<FactoryRecall>().toExtend<RecallResult>();
    expectTypeOf<FactoryCapsule>().toExtend<ThreadCapsule>();
    expectTypeOf<OpsAction>().toExtend<FactoryOpsAction>();
  });

  it("fills a partial ops snapshot with empty sections instead of throwing", () => {
    const snapshot = readOpsStripSnapshot({
      incidents: [{ id: "inc-1", title: "Pool drained", status: "contained" }, { title: "no id" }],
      degradedSources: ["customer-health", 7],
    });
    expect(snapshot.incidents).toHaveLength(1);
    expect(snapshot.incidents[0]).toMatchObject({ status: "contained", wave2ThreadId: null });
    expect(snapshot.activeSlots).toEqual({
      used: 0,
      cap: 0,
      incidentUsed: 0,
      incidentCap: 0,
      incidentBorrowed: 0,
      incidentOverflow: 0,
      items: [],
    });
    expect(snapshot.customerHealth.alerts).toEqual([]);
    expect(snapshot.degradedSources).toEqual(["customer-health"]);
  });

  it("reads nested lineage and drops recall groups that name no decision", () => {
    const tree = readLineageTree({
      roots: [
        {
          threadId: "root",
          relationship: "root",
          children: [{ threadId: "child", relationship: "detour", settled: true }],
        },
      ],
    });
    expect(tree.totalThreads).toBe(1);
    expect(tree.roots[0]!.children[0]).toMatchObject({
      relationship: "detour",
      depth: 1,
      settled: true,
    });
    expect(
      readRecallResult({
        groups: [{ rootThreadId: "root" }, { rootThreadId: "ok", topHit: { threadId: "t" } }],
      }).groups.map((group) => group.rootThreadId),
    ).toEqual(["ok"]);
  });
});
