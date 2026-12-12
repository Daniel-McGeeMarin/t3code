import { expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  type ServerSettings as ServerSettingsModel,
  type ServerSettingsPatch,
  ThreadId,
} from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as PriorityHandlers from "./handlers.ts";
import { PriorityToolkit } from "./tools.ts";

type PriorityToolCallArgs = {
  readonly threadId?: ThreadId;
  readonly priority?: "critical" | "high" | "normal" | "clear_critical";
  readonly reason?: string;
  readonly background?: boolean;
};

type AlertToolCallArgs = {
  readonly threadId?: ThreadId;
  readonly state: "needs_human" | "clear";
  readonly reason?: string;
};

const makeHarness = (initialSettings?: Partial<ServerSettingsModel>) => {
  const threadId = ThreadId.make("priority-thread");
  const shell = liveThreadShell(threadId);
  const projection = idleThreadProjection(shell);
  let settings: ServerSettingsModel = {
    ...DEFAULT_SERVER_SETTINGS,
    ...initialSettings,
  };
  let updateCount = 0;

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
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) => Effect.succeed(id === threadId ? shell : null),
      getProjectThreadRecords: () => Effect.succeed(projection),
    }),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.sync(() => settings),
      updateSettings: (patch: ServerSettingsPatch) =>
        Effect.sync(() => {
          updateCount += 1;
          settings = applyServerSettingsPatch(settings, patch);
          return settings;
        }),
    }),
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
    getSettings: () => settings,
    getUpdateCount: () => updateCount,
  };
};

it.effect("clear_critical restores high priority when thread was high before critical", () =>
  Effect.gen(function* () {
    const h = makeHarness();

    const high = yield* h.call({ priority: "high", background: true });
    expect(high).toMatchObject({ threadId: h.threadId, priority: "high", background: true });
    expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);
    const bgOrder = h.getSettings().backgroundAgentThreads[h.threadId];
    expect(typeof bgOrder).toBe("number");

    const critical = yield* h.call({ priority: "critical", reason: "Blocked on Dan" });
    expect(critical).toMatchObject({
      threadId: h.threadId,
      priority: "critical",
      background: true,
    });
    expect(h.getSettings().criticalPriorityThreads[h.threadId]?.reason).toBe("Blocked on Dan");
    expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);

    const restored = yield* h.call({ priority: "clear_critical" });
    expect(restored).toEqual({
      threadId: h.threadId,
      priority: "high",
      background: true,
    });
    expect(h.getSettings().criticalPriorityThreads[h.threadId]).toBeUndefined();
    expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);
    expect(h.getSettings().backgroundAgentThreads[h.threadId]).toBe(bgOrder);
  }),
);

it.effect("clear_critical restores normal when thread was not high before critical", () =>
  Effect.gen(function* () {
    const h = makeHarness();

    yield* h.call({ priority: "critical", reason: "Alert" });
    const restored = yield* h.call({ priority: "clear_critical" });
    expect(restored).toEqual({
      threadId: h.threadId,
      priority: "normal",
      background: false,
    });
    expect(h.getSettings().criticalPriorityThreads[h.threadId]).toBeUndefined();
    expect(h.getSettings().highPriorityThreads[h.threadId]).toBeUndefined();
  }),
);

it.effect(
  "priority normal on a non-background high-priority thread clears critical but preserves high",
  () =>
    Effect.gen(function* () {
      const h = makeHarness();

      yield* h.call({ priority: "high" });
      yield* h.call({ priority: "critical", reason: "Need Tailscale OAuth" });
      expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);
      expect(h.getSettings().criticalPriorityThreads[h.threadId]?.reason).toBe(
        "Need Tailscale OAuth",
      );

      const cleared = yield* h.call({ priority: "normal" });
      expect(cleared).toEqual({
        threadId: h.threadId,
        priority: "high",
        preservedHighPriority: true,
        background: false,
      });
      expect(h.getSettings().criticalPriorityThreads[h.threadId]).toBeUndefined();
      expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);
    }),
);

it.effect(
  "t3_thread_alert raises and clears critical alert without ever modifying highPriorityThreads",
  () =>
    Effect.gen(function* () {
      const h = makeHarness();

      yield* h.call({ priority: "high" });
      const raised = yield* h.callAlert({ state: "needs_human", reason: "Ready for cutover" });
      expect(raised).toMatchObject({
        threadId: h.threadId,
        alert: "needs_human",
        priority: "critical",
        background: false,
      });
      expect(h.getSettings().criticalPriorityThreads[h.threadId]?.reason).toBe("Ready for cutover");
      expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);

      const cleared = yield* h.callAlert({ state: "clear" });
      expect(cleared).toEqual({
        threadId: h.threadId,
        alert: "clear",
        priority: "high",
        background: false,
      });
      expect(h.getSettings().criticalPriorityThreads[h.threadId]).toBeUndefined();
      expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);
    }),
);

it.effect(
  "toggling background without priority preserves existing high/critical priority, and background normal clears both",
  () =>
    Effect.gen(function* () {
      const h = makeHarness();

      yield* h.call({ priority: "high" });
      const bgOn = yield* h.call({ background: true });
      expect(bgOn).toEqual({ threadId: h.threadId, priority: "high", background: true });
      expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);
      const firstOrder = h.getSettings().backgroundAgentThreads[h.threadId];

      // Calling background:true again is a no-op and preserves ordering timestamp.
      const updatesBefore = h.getUpdateCount();
      const bgAgain = yield* h.call({ background: true });
      expect(bgAgain).toEqual({ threadId: h.threadId, priority: "high", background: true });
      expect(h.getSettings().backgroundAgentThreads[h.threadId]).toBe(firstOrder);
      expect(h.getUpdateCount()).toBe(updatesBefore);

      // Raising critical and clearing with normal on a background agent clears both critical and high.
      yield* h.call({ priority: "critical", reason: "Urgent" });
      const bgNormal = yield* h.call({ priority: "normal", background: true });
      expect(bgNormal).toEqual({ threadId: h.threadId, priority: "normal", background: true });
      expect(h.getSettings().criticalPriorityThreads[h.threadId]).toBeUndefined();
      expect(h.getSettings().highPriorityThreads[h.threadId]).toBeUndefined();

      // Removing background preserves high/critical when priority is omitted.
      yield* h.call({ priority: "high" });
      yield* h.call({ priority: "critical", reason: "Still urgent" });
      const bgOff = yield* h.call({ background: false });
      expect(bgOff).toMatchObject({
        threadId: h.threadId,
        priority: "critical",
        background: false,
      });
      expect(h.getSettings().criticalPriorityThreads[h.threadId]?.reason).toBe("Still urgent");
      expect(h.getSettings().highPriorityThreads[h.threadId]).toBe(true);
    }),
);
