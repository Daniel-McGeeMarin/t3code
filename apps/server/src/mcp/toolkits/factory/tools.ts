import {
  EnvironmentId,
  FactoryRosterSettings,
  OrchestratorMcpFailure,
  TaskDomain,
  ThreadId,
} from "@t3tools/contracts";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import * as Schema from "effect/Schema";
import { LineupInput, TaskInput } from "../../../factory/AgentTools.ts";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, ThreadManagementService],
};

const lineup = Tool.make("t3_factory_lineup", {
  ...shared,
  description:
    "Read or edit the Factory lineup roster and pinned queue by taskId, threadId or key. Remove defaults to this thread. Replace defaults to swapping this thread for addTaskId or addThreadId in place. Resize with size 1–12.",
  parameters: LineupInput,
  success: Schema.Struct({ factoryRoster: FactoryRosterSettings, summary: Schema.String }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const nullable = Schema.NullOr(Schema.String);
const task = Tool.make("t3_factory_task", {
  ...shared,
  description:
    "List by q (task/chat name), domain, status or parentTaskId. Create/adopt subtasks with parentTaskId + title/childTaskIds. Complete posts reportBody, closes this chat’s primary task, unlocks by default and settles. For a leased task already fixed on the default branch, use already_fixed with the merged prNumber and summary. For leased hardening investigations or false positives from post_merge_review, post_merge_structural_smell or flake_ledger, use close_no_change with a summary of the evidence that no code change or PR is needed (at least 12 characters).",
  parameters: TaskInput,
  success: Schema.Struct({
    ok: Schema.optionalKey(Schema.Boolean),
    outcome: Schema.optionalKey(Schema.Literal("closed")),
    prNumber: Schema.optionalKey(Schema.Int),
    prUrl: Schema.optionalKey(Schema.String),
    mergedSha: Schema.optionalKey(Schema.String),
    nextCursor: Schema.optionalKey(nullable),
    tasks: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({
          taskId: Schema.String,
          title: Schema.String,
          threadTitle: nullable,
          domain: Schema.optional(TaskDomain),
          status: Schema.String,
          triageState: Schema.String,
          priority: Schema.String,
          mode: Schema.String,
          project: nullable,
          parentTaskId: nullable,
          threadId: nullable,
          environmentId: nullable,
        }),
      ),
    ),
    taskId: Schema.optionalKey(Schema.String),
    parentTaskId: Schema.optionalKey(Schema.String),
    childTaskIds: Schema.optionalKey(Schema.Array(Schema.String)),
    status: Schema.optionalKey(Schema.String),
    triageState: Schema.optionalKey(Schema.String),
    threadId: Schema.optionalKey(ThreadId),
    environmentId: Schema.optionalKey(EnvironmentId),
    factoryRoster: Schema.optionalKey(FactoryRosterSettings),
    summary: Schema.optionalKey(Schema.String),
  }),
}).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const FactoryToolkit = Toolkit.make(lineup, task);
