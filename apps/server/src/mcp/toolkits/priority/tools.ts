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
    "Set a thread's T3 priority: 'critical' raises the T3 Critical Priority alert (above Pinned, flashing red, plays T3 sound; does not ring founder-alarm), 'high' promotes it, 'normal' clears critical/high once resolved. Omit `threadId` for this thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    priority: Schema.Literals(["critical", "high", "normal"]),
    reason: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
    background: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    priority: Schema.Literals(["critical", "high", "normal"]),
    triggeredAt: Schema.optionalKey(Schema.String),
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

export const PriorityToolkit = Toolkit.make(ThreadPriorityTool);
