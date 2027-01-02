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
      'End a leased turn with done, ship, wait, handoff, sleep or needs_human. Reviews use approve, repair, redesign or escalate_human. Ship with pr_url or pr_number (include repo if missing from the task). intent_id is optional. For a default-OFF, feature-flagged, expand-only (Part 1/2) or unverified runtime PR, put the verification checklist in wait_for.after_wait_items with wait_for.after_wait_role set to "rollout" so Factory queues a post-release verification turn, or pass a live follow_up_task_id. Wait resumes only when every task in wait_on_tasks is done. Set emergency_phase to contained or non_fire when appropriate. needs_human requires a pause_kind: mess_report (also requires blast_radius and what_broke or mess_summary), requested_checkin, plan_approval, customer_cost, founder_gate or blocked_external. Review findings accept optional root_cause_class, versus_base (introduced, worsened, preexisting) and disposition (block_merge, block_enablement, note). At review_soft_cap (2), a repair can request an extra round with extend_review_round and review_extension_reason; past the soft cap, rounds auto-extend while blocking findings strictly drop up to review_hard_cap (6) before redesign and a constrained reduce turn. Factory supplies the lease proof.',
    parameters: Inputs.TurnEndInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_list", {
    ...shared,
    description:
      "Search Factory tasks by text, state, emergency or repository. Set include_telemetry to also list Stage-1 Glances.",
    parameters: Inputs.TaskListInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_digest", {
    ...shared,
    description:
      "Read the Factory digest: open messes and alerts, shipped work, finished operations and where the time went. Covers the last window_hours, from 1 to 168.",
    parameters: Inputs.DigestInput,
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
      "Update a Factory task by taskId. On enrollment set title, priority, repo, brief and acceptance. Omit unchanged fields. Only an operator chat may set execution_grant to autonomous_to_done. Pass depends_on in its own operator call to replace blockers atomically.",
    parameters: Inputs.TaskEditInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_edit", {
    ...shared,
    description:
      "Patch a Factory task, including release wait or emergency_phase (contained or non_fire). Omit fields to leave them unchanged. Only an operator chat may set execution_grant to autonomous_to_done. Pass depends_on in its own operator call to replace blockers atomically.",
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
      "Operator only. Reply to a waiting_human Factory task with a message and optional selectedOption to unblock and queue its next turn. Set reply_intent to approve, ask or reject so the message is not guessed at. execution_grant autonomous_to_done approves the work through to done, and none withholds that.",
    parameters: Inputs.TaskReplyInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_intervene", {
    ...shared,
    description:
      "Intervene in a Factory task. evict_mq, evict_main, reopen_turn and unpause require a reason and accept a brief. For reopen_turn, set reuse_thread to continue in the previous chat. Operator only: park shelves a task, with an optional reason and expected_revision. dismiss_emergency clears an emergency alert and records no reason. Pass dismissed: false to pin it again, and expected_generation to act only on the incident you read.",
    parameters: Inputs.TaskInterveneInput,
  }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
  Tool.make("t3_factory_task_create", {
    ...shared,
    description:
      "Create a Factory task with an optional starter turn, dependencies and release wait. Set autonomy to auto, with lane and acceptance, for work that agents carry to done. Omit execution_grant to let Factory derive it from autonomy. none withholds that approval, and only an operator chat may set autonomous_to_done. A leased emergency turn sends its own task ID as parent_emergency_task_id by default, so the new task counts as a repair of that outage. For an unrelated follow-up, pass parent_emergency_task_id: null.",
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
