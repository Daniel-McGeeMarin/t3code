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
import {
  FactoryThreadStatus,
  NeedsYouCard,
  NewTurnButton,
  OwnerPanel,
  ProgressLine,
  ReopenTurn,
  WakeButton,
} from "../graph/astra/FactoryControls";
import { autonomyOf, ownership } from "../graph/astra/factory";
import { DeliveryRail } from "../graph/astra/TurnStatusView";
import { TaskAgentGraph } from "../graph/AgentGraph";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { incidentTheme } from "../watch/incidentLook";
import { cn } from "../../lib/utils";
import { taskNeighbors } from "@t3tools/client-runtime/state/factory-agent-graph";
import { deliveryPrLink } from "@t3tools/client-runtime/state/factory-board";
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
import { CheckIcon, PlusIcon, RefreshCwIcon, WorkflowIcon, XIcon } from "lucide-react";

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
import { TurnsBadge } from "../graph/astra/TaskRun";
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

const actionLink =
  "inline-flex h-6 items-center gap-1.5 rounded-(--control-radius) border border-input bg-popover px-1.75 text-xs font-medium tabular-nums outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset dark:bg-input/32";

/**
 * The task behind this chat, at the top of the thread details card: who has it, what is
 * happening, the answer it waits for, and every agent on it one press away.
 */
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
  const factoryTask = task && link?.domain !== "personal" ? task : null;
  const owned = node ?? (factoryTask && "autoStart" in factoryTask ? factoryTask : null);
  const owner = node
    ? ownership(node)
    : factoryTask?.state === "waiting_human"
      ? "escalated"
      : owned && autonomyOf(owned) === "auto"
        ? "auto"
        : "human";
  const links = node
    ? taskNeighbors(node, (id) => allNodes.find((entry) => entry.id === id))
    : { upstream: [], downstream: [] };
  const pr = factoryTask ? deliveryPrLink(factoryTask) : null;
  const hasAgents =
    !!factoryTask?.turns?.length ||
    !!factoryTask?.activeAgent ||
    links.upstream.length > 0 ||
    links.downstream.length > 0;

  const openTask = (id: string | undefined) =>
    void navigate({
      to: "/graph",
      search: id ? factoryTaskSearch(graphEnvId, id) : {},
      state: { graphReturnOnEscape: true },
    });
  const openInFactory = () => openTask(nodeId);
  const openChat = (ref: ScopedThreadRef) =>
    void navigate({ to: "/$environmentId/$threadId", params: ref });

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
      className={cn(incidentTheme, "flex flex-col gap-2.5 border-b border-border/60 px-2.5 py-2.5")}
    >
      <div className="flex min-w-0 items-start gap-1.5">
        {nodeId ? (
          <span className="mt-0.5 flex shrink-0">
            <TaskPriorityPill tag={priorityTag} />
          </span>
        ) : null}
        <h3
          dir="auto"
          className="line-clamp-2 min-w-0 flex-1 text-sm/5 font-semibold wrap-anywhere text-foreground"
        >
          {title}
        </h3>
      </div>
      {factoryTask && owned ? (
        <OwnerPanel
          dense
          node={owned}
          owner={owner}
          commands={commands}
          editable={!completed && node?.kind !== "incident"}
        />
      ) : null}
      {factoryTask?.state ? (
        <ProgressLine task={factoryTask} blockers={links.upstream.length} />
      ) : null}
      {factoryTask ? <TurnsBadge task={factoryTask} className="self-start" /> : null}
      {factoryTask?.state === "waiting_human" ? (
        <NeedsYouCard node={factoryTask} commands={commands} collapsible />
      ) : null}
      {factoryTask?.state === "waiting_release" && !factoryTask.waitOnTasks?.length ? (
        <DeliveryRail task={factoryTask} detail={false} className="py-0.5" />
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
        {factoryTask?.state === "sleeping" ? (
          <WakeButton node={{ ...factoryTask, state: "sleeping" }} commands={commands} size="xs" />
        ) : null}
        {factoryTask?.state === "parked" ? (
          <ReopenTurn node={{ id: factoryTask.id, state: "parked" }} commands={commands} />
        ) : null}
        {pr ? (
          <a href={pr.url} target="_blank" rel="noopener noreferrer" className={actionLink}>
            <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />
            {pr.number === null ? "Pull request" : `PR #${pr.number}`}
          </a>
        ) : null}
        <Button type="button" size="xs" variant="ghost-muted" onClick={openInFactory}>
          <WorkflowIcon />
          <span>{factoryRosterLabels.openInFactory}</span>
        </Button>
        {regenerateButton}
      </div>
      {factoryTask && hasAgents ? (
        <TaskAgentGraph
          dense
          task={factoryTask}
          environmentId={graphEnvId}
          upstream={links.upstream}
          downstream={links.downstream}
          chat={threadRef}
          onOpenChat={openChat}
          onPickTask={openTask}
        />
      ) : null}
    </div>
  );
}
