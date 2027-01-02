import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  FactoryGraphAction,
  FactoryGraphActionResult,
  TaskDomain,
} from "@t3tools/contracts/factory";
import {
  graphResumeInput,
  graphSubject,
  matchTaskProject,
  taskBand,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";

import { useProjects } from "../../state/entities";
import {
  cancelThreadIntentPrefetch,
  scheduleThreadIntentPrefetch,
  warmFactoryTask,
} from "../../state/threadPrefetch";
import { currentChat, nodeRun, showTaskStatus } from "./factoryRun";
import type { FactoryLineupControls } from "./useFactoryRoster";

export type Creation =
  | { kind: "create"; domain: TaskDomain }
  | { kind: "attach_child" | "add_followup"; parent: Task; domain: TaskDomain };

export interface GraphActions {
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly readOnly: boolean;
  readonly submit: (input: FactoryGraphAction) => Promise<FactoryGraphActionResult | null>;
  readonly pick: (id: string | null) => void;
  readonly create: (intent: Creation) => void;
  readonly open: (ref: ScopedThreadRef, draft?: string) => void;
  /** The Factory lineup across every chat and task, with its controls. */
  readonly lineup: FactoryLineupControls;
}

/** Touch handlers for a way into a task: they load its details, and its chat once the touch rests. */
export function warmTaskPress(
  environmentId: EnvironmentId,
  nodeId: string,
  chat?: ScopedThreadRef | null,
) {
  return {
    onPressIn: () => {
      warmFactoryTask(environmentId, nodeId);
      if (chat) scheduleThreadIntentPrefetch(chat);
    },
    onPressOut: () => {
      if (chat) cancelThreadIntentPrefetch(chat);
    },
  };
}

/**
 * The resume a task's chat needs before it opens. Only the chat that holds the task takes one, and
 * the Factory resumes its own tasks, so opening those never does.
 */
export function chatResumeInput(
  node: Task,
  chat: ScopedThreadRef,
  { environmentId, readOnly }: Pick<GraphActions, "environmentId" | "readOnly">,
) {
  const worker = node.execution?.threadId ?? node.threadId;
  return readOnly || nodeRun(node)?.state || chat.threadId !== worker
    ? null
    : graphResumeInput(environmentId, node);
}

/** Opens a task's latest chat. Resuming can move the work to another chat, and then that one opens. */
export async function openWorkChat(
  node: Task,
  chat: ScopedThreadRef,
  actions: Pick<GraphActions, "environmentId" | "readOnly" | "submit" | "open">,
) {
  const resume = chatResumeInput(node, chat, actions);
  if (resume) {
    const result = await actions.submit(resume);
    if (!result) return;
    if (result.threadId)
      return actions.open(
        { environmentId: result.environmentId, threadId: result.threadId },
        result.draft,
      );
  }
  actions.open(chat);
}

/**
 * Opens the latest chat that worked on a task, starts one for a task that can run, and otherwise
 * shows the task. Every list of Factory work opens chats the same way.
 */
export function useTaskChat(actions: GraphActions) {
  const { environmentId, readOnly } = actions;
  const projects = useProjects();
  return async (node: Task) => {
    const run = nodeRun(node);
    const chat = currentChat(run ?? node, environmentId);
    if (chat) return openWorkChat(node, chat, actions);
    if (run && showTaskStatus(run, environmentId)) return actions.pick(node.id);
    if (readOnly || taskBand(node) !== "frontier") return;
    const projectId = matchTaskProject(
      node.project,
      projects.filter((p) => p.environmentId === environmentId && !p.archivedAt),
    );
    const result = await actions.submit({
      ...graphSubject(environmentId, node),
      action: "start",
      ...(node.detailLoaded === false ? {} : { starterPrompt: node.starterPrompt?.trim() || null }),
      ...(projectId ? { projectId } : {}),
    });
    if (result?.threadId)
      actions.open(
        { environmentId: result.environmentId, threadId: result.threadId },
        result.draft,
      );
  };
}
