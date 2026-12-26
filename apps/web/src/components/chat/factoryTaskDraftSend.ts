// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";

import {
  readComposerDraftPrompt,
  useComposerDraftStore,
  type DraftFactoryTask,
  type DraftId,
} from "../../composerDraftStore";
import { factoryRosterLabels } from "../../hooks/useFactoryRoster";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { stackedThreadToast, toastManager } from "../ui/toast";

/**
 * The task's revision as the board last reported it. A draft can wait for hours while the task is
 * reprioritized, and the revision it opened with would then be refused as stale.
 */
export function latestFactoryTaskRevision(
  servers: readonly FocusServer[],
  task: Pick<DraftFactoryTask, "environmentId" | "nodeId" | "revision">,
): number | null {
  const board = servers.find((server) => server.environmentId === task.environmentId)?.board;
  const row = [
    ...(board?.readyTasks ?? []),
    ...(board?.gatedTasks ?? []),
    ...(board?.lineupHistory ?? []),
  ].find((candidate) => candidate.nodeId === task.nodeId);
  const revision = row ? row.revision : task.revision;
  return typeof revision === "number" ? revision : null;
}

export type FactoryTaskDraftSendOutcome = "started" | "queued" | "failed";

/** A task's brief is text, so a send that carries anything else is refused with this notice. */
export const factoryTaskTextOnlyNotice = {
  title: "Factory tasks start from text",
  description: "Remove the attachments and extra models, then send again.",
} as const;

/**
 * Sends a Factory task draft: approves the task with the edited prompt and starts its worker.
 * The draft becomes the task's chat when one opens, and is dropped once the task is queued.
 * A failure leaves the draft, and the text in it, exactly as it was.
 */
export function useFactoryTaskDraftSend() {
  const start = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const navigate = useNavigate();
  return async (input: {
    readonly draftId: DraftId;
    readonly factoryTask: DraftFactoryTask;
    readonly prompt: string;
    readonly projectId: ProjectId | null;
    /** False once the user left the draft: the result then arrives as a toast, not a jump. */
    readonly isCurrentRoute: () => boolean;
  }): Promise<FactoryTaskDraftSendOutcome> => {
    const { draftId, factoryTask } = input;
    const { environmentId, nodeId } = factoryTask;
    const revision = latestFactoryTaskRevision(
      appAtomRegistry.get(focusEnvironment.servers),
      factoryTask,
    );
    const result = await start({
      environmentId,
      input: {
        environmentId,
        action: "start",
        nodeId,
        ...(revision === null ? {} : { expectedRevision: revision }),
        starterPrompt: input.prompt,
        ...(input.projectId ? { projectId: input.projectId } : {}),
      },
    });
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Task not started",
            description: isFocusRequestError(failure)
              ? `${failure.message} Your prompt is still in the composer.`
              : "Your prompt is still in the composer. Check the Graph, then send it again.",
          }),
        );
      }
      return "failed";
    }
    const store = useComposerDraftStore.getState();
    const openGraph = () =>
      void navigate({ to: "/graph", search: { env: environmentId, node: nodeId } });
    if (!result.value.threadId) {
      store.clearDraftThread(draftId);
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: factoryRosterLabels.queuedTitle,
          description: factoryRosterLabels.queuedDescription,
          ...(input.isCurrentRoute()
            ? {}
            : { actionProps: { children: "Open in Graph", onClick: openGraph } }),
        }),
      );
      if (input.isCurrentRoute()) openGraph();
      return "queued";
    }
    const threadRef = scopeThreadRef(environmentId, result.value.threadId);
    const openChat = () =>
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(threadRef),
      });
    const onDraft = input.isCurrentRoute();
    // The prompt is the task's brief now. Nothing of the spent draft (text, or a model pick the
    // Factory never used) moves into the chat's composer; only the way back to it does.
    useComposerDraftStore.setState((state) => {
      if (!(draftId in state.draftsByThreadKey)) return state;
      const draftsByThreadKey = { ...state.draftsByThreadKey };
      delete draftsByThreadKey[draftId];
      return { draftsByThreadKey };
    });
    store.markDraftThreadPromoting(draftId, threadRef);
    store.finalizePromotedDraftThread(draftId);
    if (result.value.draft && !readComposerDraftPrompt(threadRef))
      store.setPrompt(threadRef, result.value.draft);
    if (onDraft) openChat();
    else
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: "Factory task started",
          description: factoryTask.title,
          actionProps: { children: "Open chat", onClick: openChat },
        }),
      );
    return "started";
  };
}
