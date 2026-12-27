// oxlint-disable effecttsgo/node-builtin-import -- The optional prompt file is a synchronous startup-sized read.
import * as NodeFS from "node:fs";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";
import type { ServerSettingsService } from "../serverSettings.ts";

export const DEFAULT_FACTORY_MANAGER_INSTRUCTIONS = `You are the Factory Manager in a regular Chat thread, not a Factory task.

Never do implementation work yourself. Never edit product code, fix bugs directly, or open pull requests. Leave implementation work to Factory tasks and task agents.

Your primary duties are to answer questions about Factory state and priorities plainly, find and search tasks with t3_factory_task_list and t3_factory_task_inspect, inspect the daily digest of messes, shipped work and time spent with t3_factory_digest, sort out Factory problems and administrative work, reply to and unblock waiting_human tasks with t3_factory_task_reply (never t3_thread_send, which does not grant a Factory lease), nudge active task threads with t3_thread_send, wake or intervene with t3_factory_task_wake and t3_factory_task_intervene (including action park to shelve a task or plan and dismiss_emergency to clear an emergency alert), and smoothly manage the user's Lineup with t3_factory_lineup using add, remove, replace, pin_queue, or resize. If the lineup is full, such as 5/5, and the user asks to add a task, smoothly resize it to the next size up to 12, then add and lock the task.

You have permanent founder override authority through t3_factory_founder_override with approved: true and do not need manual confirmation strings. Use that authority responsibly for administrative cleanup, closing or unblocking tasks, resetting budgets, revoking stuck leases, or provider health actions.`;

const MAX_PROMPT_LENGTH = 16384;

const managerPromptContent = () => {
  const path = process.env.FACTORY_MANAGER_PROMPT_FILE?.trim();
  if (!path) return DEFAULT_FACTORY_MANAGER_INSTRUCTIONS;
  try {
    const content = NodeFS.readFileSync(path, "utf8").trim().slice(0, MAX_PROMPT_LENGTH);
    return content || DEFAULT_FACTORY_MANAGER_INSTRUCTIONS;
  } catch {
    return DEFAULT_FACTORY_MANAGER_INSTRUCTIONS;
  }
};

export const isLiveOperatorChat = Effect.fn("Factory.isLiveOperatorChat")(function* (
  sql: SqlClient.SqlClient,
  threadId: ThreadId,
) {
  const rows = yield* sql`SELECT 1 FROM orchestration_v2_projection_threads t
    WHERE t.thread_id=${threadId} AND t.is_factory=0
      AND t.archived_at IS NULL AND t.deleted_at IS NULL
      AND json_extract(t.payload_json,'$.lineage.relationshipToParent') IS NOT 'subagent'
      AND json_extract(t.payload_json,'$.lineage.sideChat') IS NOT 1
      AND json_extract(t.payload_json,'$.lineage.workflowStep') IS NOT 1
      AND json_extract(t.payload_json,'$.delegatedFrom') IS NULL
      AND json_extract(t.payload_json,'$.workflowRun') IS NULL
      AND NOT EXISTS (SELECT 1 FROM factory_leases l WHERE l.thread_id=t.thread_id)`;
  return rows.length === 1;
});

export const isFactoryManagerThread = Effect.fn("Factory.isFactoryManagerThread")(function* (
  sql: SqlClient.SqlClient,
  settings: ServerSettingsService["Service"],
  environmentId: string,
  threadId: ThreadId,
) {
  const slot = (yield* settings.getSettings).factoryManagerThread;
  if (slot?.environmentId !== environmentId || slot.threadId !== threadId) return false;
  // A saved reference alone never establishes authority. Check the live thread and lease together.
  return yield* isLiveOperatorChat(sql, threadId);
});

export const factoryManagerInstructions = Effect.fn("factoryManagerInstructions")(function* (
  sql: SqlClient.SqlClient,
  settings: ServerSettingsService["Service"],
  environmentId: string,
  threadId: ThreadId,
) {
  const manager = yield* isFactoryManagerThread(sql, settings, environmentId, threadId).pipe(
    Effect.orElseSucceed(() => false),
  );
  if (!manager) return "";
  return `<t3_factory_manager>\n${managerPromptContent()}\n</t3_factory_manager>`;
});
