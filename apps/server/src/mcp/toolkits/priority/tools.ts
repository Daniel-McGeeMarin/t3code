import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ThreadId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadPriorityTool = Tool.make("t3_thread_priority", {
  description:
    "Manage a thread's T3 priority and Background Agents tab membership. Omit `threadId` for this thread. Prefer `t3_thread_alert` to raise or clear ephemeral Critical Priority alerts. High Priority on non-background threads is human-owned: passing `priority: 'normal'` on a non-background thread only clears Critical Priority and preserves High Priority (on background-agent threads, `'normal'` clears both). `'clear_critical'` always clears Critical Priority while preserving High Priority. `background`: true adds to Background Agents tab, false removes it.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    priority: Schema.optional(Schema.Literals(["critical", "high", "normal", "clear_critical"])),
    reason: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
    background: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    priority: Schema.Literals(["critical", "high", "normal"]),
    triggeredAt: Schema.optionalKey(Schema.String),
    preservedHighPriority: Schema.optionalKey(Schema.Boolean),
    background: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerSettings.ServerSettingsService,
  ],
})
  .annotate(Tool.Title, "Set thread priority")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

const ThreadAlertTool = Tool.make("t3_thread_alert", {
  description:
    "Raise or clear an ephemeral T3 Critical Priority alert on a thread without touching durable High Priority. Omit `threadId` for this thread. `state: 'needs_human'` places the thread above Pinned, flashes red, and plays T3's alert sound (does not ring founder-alarm). `state: 'clear'` clears only the alert and can never demote High Priority.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    state: Schema.Literals(["needs_human", "clear"]),
    reason: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    alert: Schema.Literals(["needs_human", "clear"]),
    triggeredAt: Schema.optionalKey(Schema.String),
    priority: Schema.Literals(["critical", "high", "normal"]),
    background: Schema.Boolean,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerSettings.ServerSettingsService,
  ],
})
  .annotate(Tool.Title, "Update thread alert")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

export const PriorityToolkit = Toolkit.make(ThreadPriorityTool, ThreadAlertTool);
