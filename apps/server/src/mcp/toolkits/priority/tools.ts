import {
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";
import { Tool, Toolkit } from "effect/ai";
import * as SqlClient from "effect/sql/SqlClient";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadPriorityTool = Tool.make("t3_thread_priority", {
  description:
    "Promote a thread to High Priority. Only the human can demote it. Omit threadId for this thread. Use t3_thread_alert to request human input.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    priority: Schema.Literal("high"),
    reason: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    priority: Schema.Literal("high"),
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
    "Use ring to flash the thread red and play a short in-app chime in T3 to grab the user's attention immediately (works on any thread, including Factory turns; purely in-app, does not ring phones). Use needs_human when blocked on human input. Use clear to clear active alerts/rings. Omit threadId for this thread.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    state: Schema.Literals(["needs_human", "ring", "clear"]),
    reason: Schema.optional(Schema.String.check(Schema.isMaxLength(240))),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    alert: Schema.Literals(["needs_human", "ring", "clear"]),
    triggeredAt: Schema.optionalKey(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SqlClient.SqlClient,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Update thread alert")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false);

export const PriorityToolkit = Toolkit.make(ThreadPriorityTool, ThreadAlertTool);
