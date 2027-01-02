// oxlint-disable t3code/no-untranslated-copy -- Factory card uses shared English fork copy.
import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { taskNeighbors } from "@t3tools/client-runtime/state/factory-agent-graph";
import {
  findIncidentForTaskOrThread,
  incidentChatForThread,
  incidentContextChatLinks,
  incidentLivePhase,
  taskEmergencyLivePhase,
} from "@t3tools/client-runtime/state/factory-board";
import {
  findTaskLink,
  focusPriority,
  isFactoryThread,
  rosterHasOpenSlot,
  taskPriorityTag,
  taskRosterKey,
  threadRosterKey,
} from "@t3tools/client-runtime/state/focus";
import {
  mergeTaskDetail,
  needsTaskDetail,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactoryGraphResponse } from "@t3tools/contracts/factory";
import { CheckIcon, MessageSquareIcon, PlusIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";

import {
  factoryRosterLabels,
  factoryTasksAtom,
  useFactoryLineup,
} from "../../hooks/useFactoryRoster";
import { cn } from "../../lib/utils";
import { useQuietThreadShell } from "../../state/entities";
import { emergencyThreadDisplaysAtom, focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { autonomyOf, ownership } from "../graph/astra/factory";
import { NewTurnButton } from "../graph/astra/FactoryControls";
import { useGraphCommands } from "../graph/useGraphCommands";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AffectedCustomers, emergencySurface, LivePhasePill } from "../watch/IncidentParts";
import { openIncidentCommand } from "../watch/navigation";
import { factoryTaskSearch } from "../watch/TurnPillBar";

interface GraphLookup {
  readonly tasks: ReadonlyMap<string, Task>;
  readonly childrenByParent: ReadonlyMap<string, readonly Task[]>;
}
const graphLookups = new WeakMap<FactoryGraphResponse, GraphLookup>();
const NO_TASKS: readonly Task[] = [];

/** The graph by task and by parent, built once for each answer however many chats read it. */
function graphLookup(graph: FactoryGraphResponse): GraphLookup {
  const cached = graphLookups.get(graph);
  if (cached) return cached;
  const tasks = new Map<string, Task>();
  const childrenByParent = new Map<string, Task[]>();
  for (const list of [graph.nodes, graph.completedNodes])
    for (const task of list) {
      if (tasks.has(task.id)) continue;
      tasks.set(task.id, task);
      if (!task.parentId) continue;
      const siblings = childrenByParent.get(task.parentId);
      if (siblings) siblings.push(task);
      else childrenByParent.set(task.parentId, [task]);
    }
  const built = { tasks, childrenByParent };
  graphLookups.set(graph, built);
  return built;
}

/** The Factory task behind a chat, from the board when it lists it and from the task itself when it does not. */
export function useThreadFactoryTask(threadRef: ScopedThreadRef) {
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
  const lookup = graph ? graphLookup(graph) : null;
  const summary = nodeId ? lookup?.tasks.get(nodeId) : undefined;
  const detail = useEnvironmentQuery(
    nodeId && (summary ? needsTaskDetail(summary) : !entry)
      ? focusEnvironment.getTask({
          environmentId: graphEnvId,
          input: { environmentId: graphEnvId, nodeId },
        })
      : null,
  );
  const full = detail.data?.node;
  const node = full && summary ? mergeTaskDetail(summary, full) : (full ?? summary);
  const latest = entry?.task ?? node?.factoryTask ?? node;
  // The board's copy is the newest, but a long history leaves its earlier turns out.
  const turns = node?.turns;
  const task =
    latest && turns && turns.length > (latest.turns?.length ?? 0) ? { ...latest, turns } : latest;
  const connected = !!nodeId || !!(thread && isFactoryThread(thread, servers));
  return {
    servers,
    thread,
    link,
    nodeId,
    graphEnvId,
    lookup,
    primaryOwner: graph?.primaryOwner,
    node,
    task,
    connected,
  };
}

/** Everything the task card draws, and every press on it. Null for a chat outside the Factory. */
export function useFactoryCard(threadRef: ScopedThreadRef) {
  const navigate = useNavigate();
  const router = useRouter();
  const connection = useThreadFactoryTask(threadRef);
  const { servers, thread, link, lookup, primaryOwner, node, task, connected } = connection;
  const incident = findIncidentForTaskOrThread(servers, connection.nodeId, threadRef);
  // The incident feed can name a chat, such as an audit, before any board or task link does.
  const feedOnly = connection.nodeId ? undefined : incident;
  const feedChat = feedOnly ? incidentChatForThread(feedOnly, threadRef) : null;
  const nodeId = connection.nodeId ?? feedChat?.taskId ?? feedOnly?.incident.id;
  const graphEnvId = feedOnly?.environmentId ?? connection.graphEnvId;
  const emergencyDisplay = useAtomValue(emergencyThreadDisplaysAtom).get(threadKey(threadRef));
  const lineup = useFactoryLineup();
  const commands = useGraphCommands(
    graphEnvId,
    !useEnvironmentScope(graphEnvId, AuthOrchestrationOperateScope),
  );
  const settle = useAtomCommand(threadEnvironment.settle);
  const graphAction = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  if (!connected && !incident) return null;

  const rosterKey = nodeId
    ? taskRosterKey(nodeId)
    : threadRosterKey({ environmentId: threadRef.environmentId, id: threadRef.threadId }, servers);
  const inLineup = lineup.settings.locked.includes(rosterKey);
  const canAdd = !inLineup && rosterHasOpenSlot(lineup.roster);
  const children = (nodeId && lookup?.childrenByParent.get(nodeId)) || NO_TASKS;
  const openChildren = children.filter((entry) => entry.status !== "done").length;
  const doneChildren = children.length - openChildren;
  const completed = nodeId
    ? ((task ?? feedChat)?.state === "done" || link?.phase === "completed") && openChildren === 0
    : thread?.settledOverride === "settled" || !!thread?.settledAt;
  const title =
    emergencyDisplay?.title ||
    task?.title ||
    node?.landmark?.trim() ||
    link?.settlement?.landmark ||
    feedChat?.title ||
    thread?.title ||
    incident?.incident.title ||
    nodeId;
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
    ? taskNeighbors(node, (id) => (id === node.id ? node : lookup?.tasks.get(id)))
    : { upstream: [], downstream: [] };
  const phase = incident
    ? incidentLivePhase(incident.incident)
    : factoryTask?.isEmergency
      ? taskEmergencyLivePhase(factoryTask)
      : null;
  const incidentId = incident?.incident.id ?? (factoryTask?.isEmergency ? nodeId : undefined);
  const hasAgents =
    !!factoryTask?.turns?.length ||
    !!factoryTask?.activeAgent ||
    links.upstream.length > 0 ||
    links.downstream.length > 0;

  const personal = link?.domain === "personal";
  // A teammate holds it, so nothing here is this person's to press.
  const locked = !!node?.owner && primaryOwner !== node.owner;
  const openTask = (id: string | undefined) =>
    void navigate({
      to: "/graph",
      search: id ? factoryTaskSearch(graphEnvId, id) : {},
      state: { graphReturnOnEscape: true },
    });
  const openInFactory = () => openTask(nodeId);
  const openWarRoom = incidentId ? () => void openIncidentCommand(router, incidentId) : undefined;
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

  return {
    threadRef,
    commands,
    lineup,
    nodeId,
    graphEnvId,
    node,
    task,
    factoryTask,
    owned,
    owner,
    personal,
    locked,
    links,
    servers,
    incident,
    emergencyDisplay,
    phase,
    openWarRoom,
    hasAgents,
    children: { total: children.length, open: openChildren, done: doneChildren },
    completed,
    title,
    priorityTag,
    rosterKey,
    inLineup,
    canAdd,
    openTask,
    openInFactory,
    openChat,
    handleDone,
  };
}
export type FactoryCard = NonNullable<ReturnType<typeof useFactoryCard>>;
/** What the card takes: the task, and the Regenerate button the chat offers when it can. */
export interface FactoryCardProps {
  readonly card: FactoryCard;
  readonly regenerateButton?: ReactNode;
}

/** What is burning and who it hits, over the card of any chat working an emergency. */
export function IncidentContextBanner({ card }: { card: FactoryCard }) {
  const { emergencyDisplay, incident, phase, openWarRoom } = card;
  if (!openWarRoom || !phase) return null;
  const chats = incident ? incidentContextChatLinks(incident, card.threadRef, card.servers) : [];
  return (
    <section
      aria-label="Emergency"
      data-incident-context={incident?.incident.id ?? card.nodeId}
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-md border p-2",
        emergencySurface[phase.tone],
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <LivePhasePill badge={phase} />
        {incident ? <AffectedCustomers incident={incident.incident} /> : null}
      </div>
      {emergencyDisplay ? (
        <p data-emergency-role={emergencyDisplay.role} className="text-xs text-muted-foreground">
          Talking to:{" "}
          <span className="font-semibold text-foreground">{emergencyDisplay.roleLabel}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        <SharedTooltipTrigger
          side="bottom"
          label="Open War Room & agent graph"
          render={
            <Button type="button" size="xs" variant="outline" onClick={openWarRoom}>
              <ShieldAlertIcon />
              <span>War Room</span>
            </Button>
          }
        />
        {chats.map(({ kind, label, ref }) => (
          <Button
            key={kind}
            type="button"
            size="xs"
            variant="outline"
            onClick={() => card.openChat(ref)}
          >
            <MessageSquareIcon />
            <span>{label}</span>
          </Button>
        ))}
      </div>
    </section>
  );
}

export function SubtaskCount({ card }: { card: FactoryCard }) {
  const { total, open, done } = card.children;
  return total > 0 ? (
    <div className="text-2xs tabular-nums text-muted-foreground">
      {open > 0 ? `${open} open · ${done} done subtasks` : `${done}/${total} subtasks done`}
    </div>
  ) : null;
}

/** The lineup seat and Done, then whatever else the card puts in the row. */
export function FactoryCardActions({
  card,
  disabled = false,
  children,
}: {
  card: FactoryCard;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const { commands, nodeId, task, personal, inLineup, canAdd, lineup, rosterKey, completed } = card;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {nodeId && !personal && !disabled && task?.state === "done" ? (
        <NewTurnButton taskId={nodeId} commands={commands} onOpen={card.openInFactory} />
      ) : !personal ? (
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
            disabled={!canAdd || disabled}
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
            completed ? factoryRosterLabels.unlockDoneTooltip : factoryRosterLabels.markDoneTooltip
          }
          render={
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={card.handleDone}
            >
              <CheckIcon className="size-3" />
              <span>{completed ? "Unlock" : factoryRosterLabels.markDone}</span>
            </Button>
          }
        />
      ) : null}
      {children}
    </div>
  );
}
