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

/**
 * Opens the chat a task runs in, starts one for a task that can run, and otherwise shows the
 * task. Every list of Factory work opens chats the same way.
 */
export function useTaskChat(actions: GraphActions) {
  const { environmentId, readOnly } = actions;
  const projects = useProjects();
  return async (node: Task) => {
    const run = nodeRun(node);
    if (run && showTaskStatus(run)) return actions.pick(node.id);
    const active = run && currentChat(run, environmentId);
    if (active) return actions.open(active);
    const workerThreadId = node.execution?.threadId ?? node.threadId;
    if (workerThreadId) {
      const resume = readOnly || run?.state ? null : graphResumeInput(environmentId, node);
      if (resume && !(await actions.submit(resume))) return;
      actions.open({
        environmentId: node.execution?.environmentId ?? node.environmentId ?? environmentId,
        threadId: workerThreadId,
      });
      return;
    }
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
