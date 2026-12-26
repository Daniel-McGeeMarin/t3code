import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";

import * as ThreadAlerts from "../../../factory/ThreadAlerts.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { newCommandId, readThreadShell, unavailable } from "../../threadAccess.ts";
import { PriorityToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(PriorityToolkit, {
  t3_thread_priority: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const {
          shell: { id: threadId },
          context: { caller },
        } = yield* readThreadShell(input.threadId);
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings
          .updateSettings({ highPriorityThreads: { [threadId]: true } })
          .pipe(Effect.mapError(unavailable));
        yield* Effect.logInfo("thread.priority.mcp", {
          threadId,
          callerThreadId: caller?.id,
          priority: input.priority,
        });
        return { threadId, priority: input.priority };
      }),
  ),
  t3_thread_alert: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const {
          shell: { id: threadId, ring },
          context: { caller, threads },
        } = yield* readThreadShell(input.threadId);
        const alert = yield* ThreadAlerts.update(
          threadId,
          input.state,
          input.reason,
          ring?.triggeredAt,
        ).pipe(
          Effect.mapError((error) =>
            error._tag === "FactoryError" && error.status === 409
              ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
              : unavailable(),
          ),
        );
        let triggeredAt = alert.triggeredAt;
        if (alert.ring) {
          yield* threads
            .dispatch({
              type: "thread.metadata.update",
              threadId,
              commandId: yield* newCommandId(),
              ring: alert.ring,
            })
            .pipe(Effect.mapError(unavailable));
          if (input.state === "ring")
            triggeredAt = (yield* threads
              .getThreadShell(threadId)
              .pipe(Effect.mapError(unavailable)))?.ring?.triggeredAt;
        }
        yield* Effect.logInfo("thread.alert.mcp", {
          threadId,
          callerThreadId: caller?.id,
          state: input.state,
        });
        return { threadId, alert: input.state, ...(triggeredAt ? { triggeredAt } : {}) };
      }),
  ),
});
