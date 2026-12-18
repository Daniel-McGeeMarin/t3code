import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../../../persistence/Sqlite.ts";

import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadsLayer } from "../../McpToolAccess.testkit.ts";
import * as PriorityHandlers from "./handlers.ts";
import { PriorityToolkit } from "./tools.ts";

type PriorityToolCallArgs = {
  readonly threadId?: ThreadId;
  readonly priority: "high";
  readonly reason?: string;
};

type AlertToolCallArgs = {
  readonly threadId?: ThreadId;
  readonly state: "needs_human" | "clear";
  readonly reason?: string;
};

const makeHarness = () => {
  const threadId = ThreadId.make("priority-thread");

  const scope: McpInvocationContext.McpInvocationScope = {
    environmentId: EnvironmentId.make("priority-environment"),
    requestNamespace: "priority-provider-session",
    thread: {
      threadId,
      providerSessionId: "priority-provider-session",
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  };

  const deps = Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
    liveThreadsLayer,
  );

  const call = (args: PriorityToolCallArgs) =>
    Effect.gen(function* () {
      const toolkit = yield* PriorityToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(PriorityHandlers.layer).pipe(Layer.provide(deps)),
        ),
      );
      const chunks = yield* toolkit
        .handle("t3_thread_priority", args)
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
      return chunks.at(-1)?.result;
    });

  const callAlert = (args: AlertToolCallArgs) =>
    Effect.gen(function* () {
      const toolkit = yield* PriorityToolkit.pipe(
        Effect.provide(
          McpToolAccess.HandlersLayer.layer(PriorityHandlers.layer).pipe(Layer.provide(deps)),
        ),
      );
      const chunks = yield* toolkit
        .handle("t3_thread_alert", args)
        .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
      return chunks.at(-1)?.result;
    });

  return {
    threadId,
    call,
    callAlert,
  };
};

it.effect("updates one open request without changing human priority or raising it again", () =>
  Effect.gen(function* () {
    const h = makeHarness();
    const sql = yield* SqlClient.SqlClient;
    expect(yield* h.call({ priority: "high" })).toEqual({ threadId: h.threadId, priority: "high" });
    const first = yield* h.callAlert({ state: "needs_human", reason: "Approve" });
    expect(first).toMatchObject({ threadId: h.threadId, alert: "needs_human" });
    expect(yield* h.callAlert({ state: "needs_human", reason: "Approve the release" })).toEqual(
      first,
    );
    expect(yield* sql`SELECT reason FROM thread_alerts`).toEqual([
      { reason: "Approve the release" },
    ]);
    expect(yield* h.callAlert({ state: "clear" })).toEqual({
      threadId: h.threadId,
      alert: "clear",
    });
    expect(yield* sql`SELECT * FROM thread_alerts`).toEqual([]);
    const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
    expect(settings.highPriorityThreads[h.threadId]).toBe(true);
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, ServerSettings.layerTest()))),
);

it.effect("reports an ended Factory lease to the caller even without a connector", () =>
  Effect.gen(function* () {
    const h = makeHarness();
    const sql = yield* SqlClient.SqlClient;
    yield* sql`INSERT INTO factory_leases(thread_id,environment_id,factory_task_id,lease_id,fencing_token,attempt_num,autonomy,branch_name,state,lease_json)
      VALUES (${h.threadId},'env','task','lease',1,1,'auto','branch','revoked','{}')`;
    expect(yield* h.callAlert({ state: "needs_human" })).toMatchObject({
      code: "invalid_request",
      message: "This Factory lease is no longer active.",
    });
    expect(yield* sql`SELECT * FROM thread_alerts`).toEqual([]);
  }).pipe(Effect.provide(Layer.merge(Sqlite.layerMemory, ServerSettings.layerTest()))),
);
