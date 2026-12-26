// oxlint-disable t3code/no-untranslated-copy -- Factory card uses shared English fork copy.
import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  factoryRegeneration,
  findTaskLink,
  focusPriority,
  isFactoryThread,
  rosterHasOpenSlot,
  taskPriorityTag,
  threadRosterKey,
  taskRosterKey,
} from "@t3tools/client-runtime/state/focus";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { useGraphCommands } from "../graph/useGraphCommands";
import { FactoryThreadStatus, NewTurnButton } from "../graph/astra/FactoryControls";
import { useEnvironmentScope } from "../../state/session";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useState, type ReactNode } from "react";
import { CheckIcon, GitForkIcon, PlusIcon, RefreshCwIcon, XIcon } from "lucide-react";

import {
  factoryRosterLabels,
  factoryTasksAtom,
  useFactoryLineup,
} from "../../hooks/useFactoryRoster";
import { focusEnvironment } from "../../state/focus";
import { useQuietThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { RunStateBadge, TurnsBadge, TurnTimeline } from "../graph/astra/TaskRun";
import { TurnPillBar, factoryTaskSearch } from "../watch/TurnPillBar";
import { TaskPriorityPill } from "../graph/TaskPriorityPill";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** The footer and details card share a single pending action. */
export function useFactoryRegenerateButton(thread: EnvironmentThreadShell | null) {
  const navigate = useNavigate();
  const command = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const request = useAtomValue(focusEnvironment.servers, (servers) =>
    factoryRegeneration(servers, thread),
  );
  const [busy, setBusy] = useState(false);
  if (!request) return null;
  const regenerate = async () => {
    if (busy) return;
    setBusy(true);
    const run = async () => {
      const result = await command(request);
      if (result._tag === "Success" && result.value.threadId) {
        await navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: result.value.environmentId, threadId: result.value.threadId },
        });
        return;
      }
      if (result._tag === "Failure" && isAtomCommandInterrupted(result)) return;
      const failure = result._tag === "Failure" ? squashAtomCommandFailure(result) : null;
      toastManager.add({
        type: "error",
        title: "Couldn’t regenerate the task chat",
        description: isFocusRequestError(failure)
          ? failure.message
          : "Refresh Factory and try again.",
      });
    };
    await run().finally(() => setBusy(false));
  };
  return (
    <Button type="button" size="xs" variant="outline" disabled={busy} onClick={regenerate}>
      <RefreshCwIcon className={busy ? "size-3 animate-spin" : "size-3"} />
      <span>Regenerate</span>
    </Button>
  );
}

function useThreadFactoryTask(threadRef: ScopedThreadRef) {
  const servers = useAtomValue(focusEnvironment.servers);
  const tasks = useAtomValue(factoryTasksAtom);
  const thread = useQuietThreadShell(threadRef);
  const match = findTaskLink(servers, threadRef);
  const link = match?.link;
  const entry = link ? tasks.byId.get(link.nodeId) : tasks.byThread.get(scopedThreadKey(threadRef));
  const nodeId = link?.nodeId ?? entry?.task.id;
  const graphEnvId = match?.server.environmentId ?? entry?.environmentId ?? threadRef.environmentId;
  const graph = useEnvironmentQuery(
    nodeId ? focusEnvironment.graph({ environmentId: graphEnvId }) : null,
  ).data;
  const summary =
    graph?.nodes.find((node) => node.id === nodeId) ??
    graph?.completedNodes.find((node) => node.id === nodeId);
  const detail = useEnvironmentQuery(
    nodeId && !summary && !entry
      ? focusEnvironment.getTask({
          environmentId: graphEnvId,
          input: { environmentId: graphEnvId, nodeId },
        })
      : null,
  );
  const node = summary ?? detail.data?.node;
  const task = entry?.task ?? node?.factoryTask ?? node;
  const connected = !!nodeId || !!(thread && isFactoryThread(thread, servers));
  return { servers, thread, link, nodeId, graphEnvId, graph, node, task, connected };
}

export function FactoryComposerStatus({
  threadRef,
  focusComposer,
}: {
  threadRef: ScopedThreadRef;
  focusComposer: () => void;
}) {
  const { task, graphEnvId, link } = useThreadFactoryTask(threadRef);
  const commands = useGraphCommands(
    graphEnvId,
    !useEnvironmentScope(graphEnvId, AuthOrchestrationOperateScope),
  );
  return (
    <FactoryThreadStatus
      scopeKey={scopedThreadKey(threadRef)}
      task={link?.domain === "personal" ? null : (task ?? null)}
      commands={commands}
      focusComposer={focusComposer}
    />
  );
}

export function FactoryChatTurns({ threadRef }: { threadRef: ScopedThreadRef }) {
  const navigate = useNavigate();
  const { task, graphEnvId, connected, link } = useThreadFactoryTask(threadRef);
  if (!connected || link?.domain === "personal") return null;
  return (
    <div className="me-2 flex min-w-0 max-w-[42%] items-center [-webkit-app-region:no-drag]">
      <TurnPillBar
        task={task ?? {}}
        environmentId={graphEnvId}
        current={threadRef}
        onOpen={(ref) => void navigate({ to: "/$environmentId/$threadId", params: ref })}
      />
    </div>
  );
}

/** Compact Factory task controls placed at the top of the right-hand thread details card. */
export function ThreadDetailsFactoryCard({
  threadRef,
  regenerateButton,
}: {
  threadRef: ScopedThreadRef;
  regenerateButton?: ReactNode;
}) {
  const navigate = useNavigate();
  const { servers, thread, link, nodeId, graphEnvId, graph, node, task, connected } =
    useThreadFactoryTask(threadRef);
  const lineup = useFactoryLineup();
  const commands = useGraphCommands(
    graphEnvId,
    !useEnvironmentScope(graphEnvId, AuthOrchestrationOperateScope),
  );
  const settle = useAtomCommand(threadEnvironment.settle);
  const graphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  if (!connected) return null;

  const rosterKey = nodeId
    ? taskRosterKey(nodeId)
    : threadRosterKey({ environmentId: threadRef.environmentId, id: threadRef.threadId }, servers);
  const inLineup = lineup.settings.locked.includes(rosterKey);
  const canAdd = !inLineup && rosterHasOpenSlot(lineup.roster);
  const allNodes = graph ? [...graph.nodes, ...graph.completedNodes] : [];
  const children = graph && nodeId ? allNodes.filter((entry) => entry.parentId === nodeId) : [];
  const openChildren = children.filter((entry) => entry.status !== "done").length;
  const doneChildren = children.length - openChildren;
  const completed = nodeId
    ? (task?.state === "done" || link?.phase === "completed") && openChildren === 0
    : thread?.settledOverride === "settled" || !!thread?.settledAt;
  const title =
    task?.title || node?.landmark?.trim() || link?.settlement?.landmark || thread?.title || nodeId;
  const priorityTag = taskPriorityTag(
    focusPriority(node?.effectivePriority ?? link?.priority),
    link?.errand,
  );

  const openInFactory = () => {
    void navigate({
      to: "/graph",
      search: nodeId ? factoryTaskSearch(graphEnvId, nodeId) : {},
      state: { graphReturnOnEscape: true },
    });
  };

  const handleDone = async () => {
    if (completed) {
      lineup.remove(rosterKey);
      return;
    }
    const result = nodeId
      ? await graphAction({
          environmentId: graphEnvId,
          input: { environmentId: graphEnvId, nodeId, action: "done" },
        })
      : await settle({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId },
        });
    if (result._tag === "Success" && inLineup) lineup.remove(rosterKey);
  };

  return (
    <div
      data-thread-details-block="factory"
      className="flex flex-col gap-2 border-b border-border/60 px-2.5 py-2.5"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {nodeId ? <TaskPriorityPill tag={priorityTag} /> : null}
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{title}</span>
        <Button type="button" size="xs" variant="ghost-muted" onClick={openInFactory}>
          <GitForkIcon />
          <span>Factory</span>
        </Button>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <TurnPillBar task={task ?? {}} environmentId={graphEnvId} current={threadRef} />
        {task?.state &&
        !["running", "waiting_human", "waiting_release", "done", "parked"].includes(task.state) ? (
          <RunStateBadge task={task} />
        ) : null}
        {task ? <TurnsBadge task={task} /> : null}
      </div>
      {task && link?.domain !== "personal" ? (
        <FactoryThreadStatus
          scopeKey={scopedThreadKey(threadRef)}
          task={task}
          commands={commands}
        />
      ) : null}
      {task?.turns?.length ? (
        // Each turn can run in a chat of its own. This is the way between them.
        <TurnTimeline
          task={task}
          environmentId={graphEnvId}
          current={threadRef}
          className="-mx-1.5 max-h-60 overflow-y-auto"
          onOpen={(ref) => void navigate({ to: "/$environmentId/$threadId", params: ref })}
        />
      ) : null}
      {children.length > 0 ? (
        <div className="text-2xs tabular-nums text-muted-foreground">
          {openChildren > 0
            ? `${openChildren} open · ${doneChildren} done subtasks`
            : `${doneChildren}/${children.length} subtasks done`}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {nodeId && link?.domain !== "personal" && task?.state === "done" ? (
          <NewTurnButton taskId={nodeId} commands={commands} onOpen={openInFactory} />
        ) : link?.domain !== "personal" ? (
          inLineup ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => lineup.remove(rosterKey)}
            >
              <span>In lineup</span>
              <XIcon className="size-3 opacity-70" />
            </Button>
          ) : (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canAdd}
              onClick={() => lineup.add(rosterKey)}
            >
              <PlusIcon className="size-3" />
              <span>Lineup</span>
            </Button>
          )
        ) : null}
        {!completed || inLineup ? (
          <SharedTooltipTrigger
            side="bottom"
            label={
              completed
                ? factoryRosterLabels.unlockDoneTooltip
                : factoryRosterLabels.markDoneTooltip
            }
            render={
              <Button type="button" size="xs" variant="outline" onClick={handleDone}>
                <CheckIcon className="size-3" />
                <span>{completed ? "Unlock" : factoryRosterLabels.markDone}</span>
              </Button>
            }
          />
        ) : null}
        {regenerateButton}
      </div>
    </div>
  );
}
