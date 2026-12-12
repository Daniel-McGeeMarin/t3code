import type {
  ServerSettings as ServerSettingsModel,
  ServerSettingsPatch,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../../../serverSettings.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readThread, unavailable } from "../../threadAccess.ts";
import { PriorityToolkit } from "./tools.ts";

function resolveEffectivePriority(
  settings: ServerSettingsModel,
  threadId: string,
): "critical" | "high" | "normal" {
  if (settings.criticalPriorityThreads[threadId] !== undefined) return "critical";
  if (settings.highPriorityThreads[threadId] === true) return "high";
  return "normal";
}

export const layer = McpToolAccess.toLayer(PriorityToolkit, {
  t3_thread_priority: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection, caller } = yield* readThread(input.threadId);
      const threadId = projection.thread.id;
      const settingsService = yield* ServerSettings.ServerSettingsService;
      const current = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));
      const trimmedReason = input.reason?.trim();
      const now = yield* DateTime.now;
      const nowMs = yield* Clock.currentTimeMillis;
      const triggeredAt = input.priority === "critical" ? DateTime.formatIso(now) : undefined;
      const isBackgroundThread =
        input.background === true ||
        (input.background !== false && current.backgroundAgentThreads[threadId] !== undefined);
      const wasHighPriority = current.highPriorityThreads[threadId] === true;
      const preservedHighPriority =
        input.priority === "normal" && !isBackgroundThread && wasHighPriority;

      const priorityPatch: ServerSettingsPatch =
        input.priority === "critical" && triggeredAt !== undefined
          ? {
              criticalPriorityThreads: {
                [threadId]:
                  trimmedReason && trimmedReason.length > 0
                    ? { triggeredAt, reason: trimmedReason }
                    : { triggeredAt },
              },
            }
          : input.priority === "clear_critical"
            ? {
                criticalPriorityThreads: { [threadId]: null },
              }
            : input.priority === "high"
              ? {
                  criticalPriorityThreads: { [threadId]: null },
                  highPriorityThreads: { [threadId]: true },
                }
              : input.priority === "normal"
                ? isBackgroundThread
                  ? {
                      criticalPriorityThreads: { [threadId]: null },
                      highPriorityThreads: { [threadId]: null },
                    }
                  : {
                      // High Priority on non-background threads is human-owned; clearing via MCP
                      // can only clear the ephemeral Critical Priority alert.
                      criticalPriorityThreads: { [threadId]: null },
                    }
                : {};

      const nextBackgroundOrder = Object.values(current.backgroundAgentThreads).reduce(
        (max, order) => (order >= max ? order + 1 : max),
        nowMs,
      );
      const backgroundPatch: ServerSettingsPatch =
        input.background === true && current.backgroundAgentThreads[threadId] === undefined
          ? { backgroundAgentThreads: { [threadId]: nextBackgroundOrder } }
          : input.background === false
            ? { backgroundAgentThreads: { [threadId]: null } }
            : {};

      const patch: ServerSettingsPatch = {
        ...priorityPatch,
        ...backgroundPatch,
      };

      const updated =
        Object.keys(patch).length > 0
          ? yield* settingsService.updateSettings(patch).pipe(Effect.mapError(unavailable))
          : current;

      const activeCritical = updated.criticalPriorityThreads[threadId];
      const fromPriority = resolveEffectivePriority(current, threadId);
      const effectivePriority = resolveEffectivePriority(updated, threadId);
      const isBackgroundAfter = updated.backgroundAgentThreads[threadId] !== undefined;

      yield* Effect.logInfo("thread.priority.mcp", {
        tool: "t3_thread_priority",
        threadId,
        callerThreadId: caller?.id ?? null,
        requestedPriority: input.priority ?? null,
        requestedBackground: input.background ?? null,
        fromPriority,
        toPriority: effectivePriority,
        preservedHighPriority,
        background: isBackgroundAfter,
        reason: trimmedReason || null,
      });

      return {
        threadId,
        priority: effectivePriority,
        ...(activeCritical !== undefined ? { triggeredAt: activeCritical.triggeredAt } : {}),
        ...(preservedHighPriority ? { preservedHighPriority: true } : {}),
        background: isBackgroundAfter,
      };
    }),
  ),
  t3_thread_alert: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { projection, caller } = yield* readThread(input.threadId);
      const threadId = projection.thread.id;
      const settingsService = yield* ServerSettings.ServerSettingsService;
      const current = yield* settingsService.getSettings.pipe(Effect.mapError(unavailable));
      const trimmedReason = input.reason?.trim();
      const now = yield* DateTime.now;
      const triggeredAt = input.state === "needs_human" ? DateTime.formatIso(now) : undefined;

      // Structurally orthogonal to highPriorityThreads: only criticalPriorityThreads is ever written.
      const patch: ServerSettingsPatch =
        input.state === "needs_human" && triggeredAt !== undefined
          ? {
              criticalPriorityThreads: {
                [threadId]:
                  trimmedReason && trimmedReason.length > 0
                    ? { triggeredAt, reason: trimmedReason }
                    : { triggeredAt },
              },
            }
          : {
              criticalPriorityThreads: { [threadId]: null },
            };

      const updated = yield* settingsService
        .updateSettings(patch)
        .pipe(Effect.mapError(unavailable));
      const activeCritical = updated.criticalPriorityThreads[threadId];
      const fromPriority = resolveEffectivePriority(current, threadId);
      const effectivePriority = resolveEffectivePriority(updated, threadId);
      const isBackgroundAfter = updated.backgroundAgentThreads[threadId] !== undefined;

      yield* Effect.logInfo("thread.priority.mcp", {
        tool: "t3_thread_alert",
        threadId,
        callerThreadId: caller?.id ?? null,
        alertState: input.state,
        fromPriority,
        toPriority: effectivePriority,
        background: isBackgroundAfter,
        reason: trimmedReason || null,
      });

      return {
        threadId,
        alert: input.state,
        ...(activeCritical !== undefined ? { triggeredAt: activeCritical.triggeredAt } : {}),
        priority: effectivePriority,
        background: isBackgroundAfter,
      };
    }),
  ),
});
