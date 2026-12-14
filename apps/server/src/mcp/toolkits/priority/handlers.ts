import * as Effect from "effect/Effect";

import * as ThreadAlerts from "../../../factory/ThreadAlerts.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThreadShell, unavailable } from "../../threadAccess.ts";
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
          shell: { id: threadId },
          context: { caller },
        } = yield* readThreadShell(input.threadId);
        const alert = yield* ThreadAlerts.update(threadId, input.state, input.reason).pipe(
          Effect.mapError(unavailable),
        );
        yield* Effect.logInfo("thread.alert.mcp", {
          threadId,
          callerThreadId: caller?.id,
          state: input.state,
        });
        return { threadId, alert: input.state, ...alert };
      }),
  ),
});
