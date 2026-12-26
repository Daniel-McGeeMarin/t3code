// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { matchTaskProject } from "@t3tools/client-runtime/state/task-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { AtomRegistry } from "effect/reactivity";
import { getMessages } from "gt-react";

import { toastManager } from "../components/ui/toast";
import {
  composerDraftHasUserContent,
  findFactoryTaskDraftId,
  useComposerDraftStore,
  type DraftId,
} from "../composerDraftStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readProjects } from "../state/entities";
import { focusEnvironment } from "../state/focus";
import { getClientSettings } from "./useSettings";
import { useScratchProject } from "./useScratchProject";

/** What a sidebar row knows about an unstarted Factory task. */
export interface FactoryTaskDraftTarget {
  readonly environmentId: EnvironmentId;
  readonly nodeId: string;
  readonly title: string;
  readonly project?: string | null | undefined;
  /** Absent or blank reads the task's brief from the server once. */
  readonly starterPrompt?: string | null | undefined;
  readonly revision?: number | string | null | undefined;
}

type ScratchActions = Pick<
  ReturnType<typeof useScratchProject>,
  "scratchWorkspaceRootFor" | "openScratchProject"
>;

const readTaskPrompt = ({ environmentId, nodeId }: FactoryTaskDraftTarget) =>
  Effect.runPromise(
    AtomRegistry.getResult(
      appAtomRegistry,
      focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId } }),
      { suspendOnWaiting: true },
    ).pipe(
      Effect.map(({ node }) => node.starterPrompt?.trim() || node.description.trim()),
      Effect.timeout("8 seconds"),
      Effect.orElseSucceed(() => ""),
    ),
  );

/** The task's repository, or the machine's no-project home for a task that names none. */
async function resolveTaskProject(
  task: FactoryTaskDraftTarget,
  scratch: ScratchActions,
): Promise<EnvironmentProject | null> {
  const projects = readProjects().filter(
    (project) => project.environmentId === task.environmentId && !project.archivedAt,
  );
  if (!task.project?.trim() && scratch.scratchWorkspaceRootFor(task.environmentId) !== null) {
    const home = await scratch.openScratchProject(task.environmentId, "Could not open the task");
    if (home) return home;
  }
  const projectId = matchTaskProject(task.project ?? null, projects);
  return projects.find((project) => project.id === projectId) ?? null;
}

const opening = new Map<string, Promise<DraftId | null>>();

/**
 * Opens the chat draft that approves and starts an unstarted Factory task, with its prompt in the
 * composer. One draft per task: a second click returns the same draft and the text typed in it.
 */
export async function openFactoryTaskDraft(
  task: FactoryTaskDraftTarget,
  scratch: ScratchActions,
): Promise<DraftId | null> {
  const key = `${task.environmentId}:${task.nodeId}`;
  const pending = opening.get(key);
  if (pending) return pending;
  const run = (async () => {
    const store = useComposerDraftStore.getState();
    const openDraftId = findFactoryTaskDraftId(store, task);
    const hasText =
      openDraftId !== null && composerDraftHasUserContent(store.getComposerDraft(openDraftId));
    const [project, prompt] = await Promise.all([
      resolveTaskProject(task, scratch),
      // A draft the user already edited keeps its text, so the brief is not read again.
      hasText ? "" : task.starterPrompt?.trim() || readTaskPrompt(task),
    ]);
    if (!project) {
      toastManager.add({
        type: "error",
        title: "Could not open the task",
        description: "Add a project on this machine, then open the task again.",
      });
      return null;
    }
    return useComposerDraftStore.getState().openFactoryTaskDraft({
      environmentId: task.environmentId,
      projectId: project.id,
      logicalProjectKey: deriveLogicalProjectKeyFromSettings(
        project,
        selectProjectGroupingSettings(getClientSettings()),
      ),
      nodeId: task.nodeId,
      title: task.title,
      prompt,
      ...(typeof task.revision === "number" ? { revision: task.revision } : {}),
    });
  })()
    .catch(async (error: unknown) => {
      const m = await getMessages();
      toastManager.add({
        type: "error",
        title: "Could not open the task",
        description: thrownErrorMessage(error, m) ?? "Try again.",
      });
      return null;
    })
    .finally(() => opening.delete(key));
  opening.set(key, run);
  return run;
}

/** Opens a Factory task's draft and hands its id to `onOpened`, which navigates to it. */
export function useOpenFactoryTaskDraft(onOpened: (draftId: DraftId) => void) {
  const scratch = useScratchProject();
  return (task: FactoryTaskDraftTarget) =>
    void openFactoryTaskDraft(task, scratch).then((draftId) => {
      if (draftId) onOpened(draftId);
    });
}
