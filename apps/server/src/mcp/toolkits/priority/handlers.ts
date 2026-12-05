import type { ServerSettingsPatch } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../../../serverSettings.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread, unavailable } from "../../threadAccess.ts";
import { PriorityToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(PriorityToolkit, {
  t3_thread_priority: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection } = yield* readThread(input.threadId);
      const threadId = projection.thread.id;
      const settingsService = yield* ServerSettings.ServerSettingsService;
      const current = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));
      const trimmedReason = input.reason?.trim();
      const now = yield* DateTime.now;
      const nowMs = yield* Clock.currentTimeMillis;
      const triggeredAt = input.priority === "critical" ? DateTime.formatIso(now) : undefined;

      const patch: ServerSettingsPatch = {
        ...(triggeredAt !== undefined
          ? {
              criticalPriorityThreads: {
                [threadId]:
                  trimmedReason && trimmedReason.length > 0
                    ? { triggeredAt, reason: trimmedReason }
                    : { triggeredAt },
              },
            }
          : input.priority === "high"
            ? {
                criticalPriorityThreads: { [threadId]: null },
                highPriorityThreads: { [threadId]: true },
              }
            : {
                criticalPriorityThreads: { [threadId]: null },
                highPriorityThreads: { [threadId]: null },
              }),
        ...(input.background === true && current.backgroundAgentThreads[threadId] === undefined
          ? { backgroundAgentThreads: { [threadId]: nowMs } }
          : input.background === false
            ? { backgroundAgentThreads: { [threadId]: null } }
            : {}),
      };

      const updated = yield* settingsService
        .updateSettings(patch)
        .pipe(Effect.mapError(unavailable));

      return {
        threadId,
        priority: input.priority,
        ...(triggeredAt !== undefined ? { triggeredAt } : {}),
        background: updated.backgroundAgentThreads[threadId] !== undefined,
      };
    }),
  ),
});
