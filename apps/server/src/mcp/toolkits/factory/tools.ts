import { FactoryRosterSettings } from "@t3tools/contracts/settings";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as Schema from "effect/Schema";
import { ThreadManagementService } from "../../../orchestration-v2/ThreadManagementService.ts";
import * as Inputs from "../../../factory/AgentTools.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [McpInvocationContext.McpInvocationContext, ThreadManagementService],
  success: Schema.Record(Schema.String, Schema.Unknown),
};

export const FactoryToolkit = Toolkit.make(
  Tool.make("t3_factory_agents", {
    ...shared,
    description:
      "Read live Factory agent chains and provider health, or resolve the available primary and fallbacks for one role or all roles.",
    parameters: Inputs.AgentsInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_turn_end", {
    ...shared,
    description:
      "End a leased turn with done, ship, wait, handoff, sleep or needs_human. Reviews use approve, repair, redesign or escalate_human. Ship with pr_url or pr_number (include repo if missing from the task). intent_id is optional. Wait resumes only when every task in wait_on_tasks is done. Set emergency_phase to contained or non_fire when appropriate. Factory supplies the lease proof.",
    parameters: Inputs.TurnEndInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_list", {
    ...shared,
    description: "Search Factory tasks by text, state, emergency or repository.",
    parameters: Inputs.TaskListInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_inspect", {
    ...shared,
    description:
      "Inspect a task, its active agent or inactivity reason, and optionally the full turn history.",
    parameters: Inputs.TaskInspectInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_update", {
    ...shared,
    description:
      "Update a Factory task by taskId. On enrollment set title, priority, repo, brief and acceptance. Omit unchanged fields. Pass depends_on in its own operator call to replace blockers atomically.",
    parameters: Inputs.TaskEditInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_edit", {
    ...shared,
    description:
      "Patch a Factory task, including release wait or emergency_phase (contained or non_fire). Omit fields to leave them unchanged. Pass depends_on in its own operator call to replace blockers atomically.",
    parameters: Inputs.TaskEditInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_reparent_dependencies", {
    ...shared,
    description:
      "Operator only. Atomically move all live task dependencies and task waits from fromTaskId onto toTaskId, rejecting cycles.",
    parameters: Inputs.ReparentDependenciesInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_merge_tasks", {
    ...shared,
    description:
      "Operator only. Atomically reparent live dependents from absorbedTaskId onto dominantTaskId, optionally inherit non-cyclic blockers, record absorbed provenance and close absorbedTaskId as duplicate_of.",
    parameters: Inputs.MergeTasksInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_wake", {
    ...shared,
    description: "Wake a sleeping Factory task with a message.",
    parameters: Inputs.TaskWakeInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_reply", {
    ...shared,
    description:
      "Operator only. Reply to a waiting_human Factory task with a message and optional selectedOption to unblock and queue its next turn.",
    parameters: Inputs.TaskReplyInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_intervene", {
    ...shared,
    description:
      "Intervene in a Factory task with a reason and optional brief. For reopen_turn, set reuse_thread to continue in the previous chat.",
    parameters: Inputs.TaskInterveneInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_create", {
    ...shared,
    description:
      "Create a Factory task with an optional starter turn, dependencies and release wait. A leased emergency turn sends its own task ID as parent_emergency_task_id by default, so the new task counts as a repair of that outage. For an unrelated follow-up, pass parent_emergency_task_id: null.",
    parameters: Inputs.TaskCreateInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_alarm", {
    ...shared,
    description: "Ring, cancel or snooze the emergency alarm. Defaults to this turn's task.",
    parameters: Inputs.AlarmInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_founder_override", {
    ...shared,
    description: "Request an override. Only a human-confirmed operator chat may use approved.",
    parameters: Inputs.FounderOverrideInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_lineup", {
    ...shared,
    description:
      "Read or edit lineup and pinned queue by taskId. Replace uses addTaskId and removeTaskId. Omit the current leased task ID to target it.",
    parameters: Inputs.LineupInput,
    success: Schema.Struct({ factoryRoster: FactoryRosterSettings, summary: Schema.String }),
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);
