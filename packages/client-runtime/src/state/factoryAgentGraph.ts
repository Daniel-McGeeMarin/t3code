// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactoryTaskSnapshot, FactoryTurn } from "@t3tools/contracts/factory";
import * as DateTime from "effect/DateTime";
import {
  activeTurn,
  activeTurnName,
  deliveryPrLink,
  isReleasePaused,
  isReviewTurn,
  latestWorkChat,
  orderedTurns,
  reviewTurns,
  starterTurnName,
  taskProgress,
  turnEndingName,
  workTurnChatInfo,
  workTurns,
  type TaskRun,
  type TurnChatInfo,
} from "./factoryBoard.ts";
import { formatModelBadge } from "./incidentCommand.ts";
import { landmark, taskBand, taskPhase, type Task } from "./taskGraph.ts";
import {
  threadRelationshipRowStatus,
  type ThreadRelationshipGraph,
} from "./threadRelationships.ts";

export type AgentNodeKind = "upstream" | "task" | "turn" | "agent" | "delivery" | "downstream";
export type AgentNodeState = "live" | "attention" | "critical" | "done" | "idle";

export interface AgentGraphNode {
  readonly id: string;
  readonly kind: AgentNodeKind;
  readonly title: string;
  /** What this node is to the task, such as `Turn 2` or `Sub-agent`. */
  readonly role: string;
  readonly state: AgentNodeState;
  /** The state in a word. Color never says it alone. */
  readonly stateLabel: string;
  /** Where a press goes: a chat, another task, or a page outside the app. */
  readonly thread: ScopedThreadRef | null;
  readonly bookmark?: string | null;
  readonly taskId?: string;
  readonly url?: string;
  readonly since?: string | null;
  readonly isReview?: boolean;
  /** Which work chat this turn ran in, including new-chat and revived-chat transitions. */
  readonly chat?: TurnChatInfo;
}

export type AgentEdgeKind = "waits_on" | "next" | "delegated" | "ships" | "unlocks";
export interface AgentGraphEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: AgentEdgeKind;
  readonly live: boolean;
}

export interface AgentGraph {
  /** Unfinished work this task waits for. */
  readonly upstream: readonly AgentGraphNode[];
  /** Turns before the current one, oldest first. */
  readonly earlier: readonly AgentGraphNode[];
  /** The turn an agent holds, or the last one that ran. The task itself before its first turn. */
  readonly current: AgentGraphNode;
  readonly queued: readonly AgentGraphNode[];
  readonly agents: readonly AgentGraphNode[];
  readonly delivery: AgentGraphNode | null;
  readonly downstream: readonly AgentGraphNode[];
  readonly edges: readonly AgentGraphEdge[];
  /** Number of review turns on this task, so the UI can show a toggle when reviews exist. */
  readonly reviewTurnCount: number;
}

export interface LinkedTask {
  readonly id: string;
  readonly title: string;
  readonly live: boolean;
}

/** The unfinished tasks on either side of one: what it waits for and what waits for it. */
export function taskNeighbors(
  node: Pick<Task, "blockedBy" | "unlocksIds">,
  find: (id: string) => Task | undefined,
  blockers: readonly string[] = node.blockedBy,
): { readonly upstream: readonly LinkedTask[]; readonly downstream: readonly LinkedTask[] } {
  const open = (ids: readonly string[]) =>
    [...new Set(ids)].flatMap((id): LinkedTask[] => {
      const task = find(id);
      if (!task || taskBand(task) === "completed") return [];
      const phase = taskPhase(task);
      return [
        {
          id,
          title: landmark(task),
          live: task.state ? task.state === "running" : phase === "working" || phase === "starting",
        },
      ];
    });
  return { upstream: open(blockers), downstream: open(node.unlocksIds) };
}

export interface TaskSubagent {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly status: string | null;
  readonly model: string | null;
}

const liveStatuses = new Set(["pending", "preparing", "starting", "running", "waiting", "queued"]);
const failedStatuses = new Set(["failed", "error"]);

/** The agents a chat delegated to, the live ones first and then the newest. */
export function taskSubagents(
  graph: ThreadRelationshipGraph,
  threadId: ThreadId,
): readonly TaskSubagent[] {
  const createdAt = (id: ThreadId) => {
    const at: unknown = graph.nodes.get(id)?.thread?.createdAt;
    return DateTime.isDateTime(at) ? DateTime.toEpochMillis(at) : 0;
  };
  const isLive = (agent: TaskSubagent) => Number(liveStatuses.has(agent.status ?? ""));
  return graph.edges
    .flatMap((edge): TaskSubagent[] => {
      const thread = graph.nodes.get(edge.targetThreadId)?.thread;
      if (edge.kind !== "subagent" || edge.sourceThreadId !== threadId || !thread) return [];
      return [
        {
          threadId: thread.id,
          title: thread.title,
          status: threadRelationshipRowStatus(graph, { threadId: thread.id, edge }),
          model: formatModelBadge({
            provider: thread.providerInstanceId,
            model: thread.modelSelection.model,
          }),
        },
      ];
    })
    .sort((a, b) => isLive(b) - isLive(a) || createdAt(b.threadId) - createdAt(a.threadId));
}

type GraphTask = TaskRun &
  Pick<FactoryTaskSnapshot, "id" | "title"> &
  Partial<Pick<FactoryTaskSnapshot, "pauseKind" | "doneOutcome">> & {
    /** The chat of a task whose server sends no turns. */
    readonly threadId?: ThreadId | null;
    readonly environmentId?: EnvironmentId | null;
  };

/** The chat a task's sub-agents hang off: its latest real work chat, or its only one. */
export const taskGraphThread = (task: GraphTask, fallback: EnvironmentId) =>
  latestWorkChat(task, fallback);

/**
 * Who works on a task and what it waits for, as nodes a person can open. It mirrors the War
 * Room's coordination graph: what came before on one side, the current turn in the middle,
 * and what it set in motion on the other.
 */
export function buildTaskAgentGraph({
  task,
  environmentId,
  upstream = [],
  downstream = [],
  subagents = [],
  includeReviews = true,
}: {
  task: GraphTask;
  /** The server the task came from, for a turn that names no machine of its own. */
  environmentId: EnvironmentId;
  upstream?: readonly LinkedTask[];
  downstream?: readonly LinkedTask[];
  subagents?: readonly TaskSubagent[];
  /** When false, hides review turns whenever real work turns exist. */
  includeReviews?: boolean;
}): AgentGraph {
  const allTurns = orderedTurns(task);
  const allReviews = reviewTurns(task);
  const allWork = workTurns(task);
  const chatInfoByTurn = workTurnChatInfo(task, environmentId);
  const reviewTurnCount =
    allReviews.length || (allTurns.length === 0 && task.activeAgent?.role === "review" ? 1 : 0);
  const hasWork =
    allWork.length > 0 ||
    (task.activeAgent !== undefined &&
      task.activeAgent !== null &&
      task.activeAgent.role !== "review");
  const filterReviews = !includeReviews && hasWork;
  const turns = filterReviews ? allWork : allTurns;
  const progress = taskProgress(task, upstream.length);
  const rawHeld = task.state === undefined || task.state === "running" ? activeTurn(task) : null;
  const held = rawHeld && (!filterReviews || !isReviewTurn(rawHeld)) ? rawHeld : null;
  const currentTurn = held ?? turns.findLast((turn) => turn.state !== "queued") ?? null;
  const refOf = (turn: Pick<FactoryTurn, "threadId" | "environmentId">) =>
    turn.threadId
      ? { environmentId: turn.environmentId ?? environmentId, threadId: turn.threadId }
      : null;

  const turnNode = (turn: FactoryTurn): AgentGraphNode => {
    const live = turn === held;
    const asked = turn === currentTurn && task.state === "waiting_human";
    const chat = chatInfoByTurn.get(turn.id);
    return {
      id: `turn:${turn.id}`,
      kind: "turn",
      title: live ? activeTurnName[turn.role] : starterTurnName[turn.role],
      role: `Turn ${turn.turnSeq}`,
      state: live
        ? "live"
        : asked
          ? progress.tone === "critical"
            ? "critical"
            : "attention"
          : turn.state === "queued"
            ? "idle"
            : "done",
      stateLabel: live
        ? "Live"
        : asked
          ? "Needs you"
          : turn.state === "queued"
            ? "Up next"
            : turn.ending
              ? turnEndingName[turn.ending]
              : "Ended",
      thread: refOf(turn),
      bookmark: turn.threadBookmarkMsgId,
      since: turn.startedAt,
      ...(isReviewTurn(turn) ? { isReview: true } : {}),
      ...(chat ? { chat } : {}),
    };
  };

  // A board that names only the agent, or nothing at all, still gets a node to open.
  const agent = filterReviews && task.activeAgent?.role === "review" ? null : task.activeAgent;
  const agentChat: TurnChatInfo | undefined =
    agent && agent.role !== "review" && agent.turnSeq === 1
      ? agent.threadId
        ? {
            chatNumber: 1,
            transition: "initial",
            startsGroup: true,
            totalWorkChats: 1,
            groupLabel: "Chat 1",
            shortLabel: "Chat 1",
          }
        : {
            chatNumber: null,
            transition: "none",
            startsGroup: true,
            totalWorkChats: 0,
            groupLabel: "No chat yet",
            shortLabel: null,
          }
      : undefined;
  const current: AgentGraphNode = currentTurn
    ? turnNode(currentTurn)
    : agent
      ? {
          id: `turn:${agent.turnId}`,
          kind: "turn",
          title: activeTurnName[agent.role],
          role: `Turn ${agent.turnSeq}`,
          state: "live",
          stateLabel: "Live",
          thread: refOf(agent),
          bookmark: agent.threadBookmarkMsgId ?? null,
          since: null,
          ...(agent.role === "review" ? { isReview: true } : {}),
          ...(agentChat ? { chat: agentChat } : {}),
        }
      : {
          id: `task:${task.id}`,
          kind: "task",
          title: task.title,
          role: "This task",
          state: progress.tone === "neutral" ? "idle" : progress.tone,
          stateLabel:
            task.state === "waiting_human"
              ? "Needs you"
              : task.threadId
                ? "Has a chat"
                : "No turns yet",
          thread: taskGraphThread(task, environmentId),
        };
  const before = currentTurn ? currentTurn.turnSeq : -1;
  const earlier = turns.filter((turn) => turn.turnSeq < before).map(turnNode);
  const queued = turns
    .filter((turn) => turn.state === "queued" && turn !== currentTurn)
    .map(turnNode);

  const linked = (kind: "upstream" | "downstream", entry: LinkedTask): AgentGraphNode => ({
    id: `${kind}:${entry.id}`,
    kind,
    title: entry.title,
    role: kind === "upstream" ? "Has to finish first" : "Starts after this",
    state: entry.live ? "live" : "idle",
    stateLabel: entry.live ? "Live" : kind === "upstream" ? "Not finished" : "Waiting",
    thread: null,
    taskId: entry.id,
  });
  const subagentThread = taskGraphThread(task, environmentId);
  const spine = [...earlier, current];
  const subagentParent =
    (subagentThread
      ? spine.findLast(
          (node) =>
            node.thread?.threadId === subagentThread.threadId &&
            node.thread?.environmentId === subagentThread.environmentId,
        )
      : undefined) ?? current;
  const subagentEnv =
    subagentThread?.environmentId ?? subagentParent.thread?.environmentId ?? environmentId;

  const agents = subagents.map(({ threadId, title, status, model }): AgentGraphNode => {
    const live = liveStatuses.has(status ?? "");
    const failed = failedStatuses.has(status ?? "");
    return {
      id: `agent:${threadId}`,
      kind: "agent",
      title,
      role: model ? `Sub-agent · ${model}` : "Sub-agent",
      state: live ? "live" : failed ? "critical" : "done",
      stateLabel: live ? "Live" : failed ? "Failed" : "Finished",
      // A sub-agent runs where the turn that started it runs, even when a review on another host is expanded.
      thread: { environmentId: subagentEnv, threadId },
    };
  });

  const pr = deliveryPrLink(task);
  const shipping = task.state === "waiting_release" && !task.waitOnTasks?.length;
  const prName = pr ? (pr.number === null ? "Pull request" : `PR #${pr.number}`) : null;
  const merged = task.doneOutcome === "merged" || task.deliveryStage === "merged";
  const delivery: AgentGraphNode | null =
    pr || shipping
      ? {
          id: "delivery",
          kind: "delivery",
          title: shipping ? progress.headline : merged ? "Merged" : "Opened for review",
          role: prName ?? "Delivery",
          state: isReleasePaused(task) ? "attention" : shipping ? "live" : merged ? "done" : "idle",
          stateLabel: isReleasePaused(task)
            ? "Paused"
            : shipping
              ? "Shipping"
              : merged
                ? "Done"
                : "Open",
          thread: null,
          ...(pr ? { url: pr.url } : {}),
          since: task.delivery?.stageEnteredAt ?? null,
        }
      : null;

  const upstreamNodes = upstream.map((entry) => linked("upstream", entry));
  const downstreamNodes = downstream.map((entry) => linked("downstream", entry));
  const edges: AgentGraphEdge[] = [
    ...upstreamNodes.map((node) => ({
      from: node.id,
      to: spine[0]!.id,
      kind: "waits_on" as const,
      live: node.state === "live",
    })),
    ...spine.slice(1).map((node, at) => ({
      from: spine[at]!.id,
      to: node.id,
      kind: "next" as const,
      live: node.state === "live",
    })),
    ...queued.map((node) => ({
      from: current.id,
      to: node.id,
      kind: "next" as const,
      live: false,
    })),
    ...agents.map((node) => ({
      from: subagentParent.id,
      to: node.id,
      kind: "delegated" as const,
      live: node.state === "live",
    })),
    ...(delivery
      ? [
          {
            from: current.id,
            to: delivery.id,
            kind: "ships" as const,
            live: delivery.state === "live",
          },
        ]
      : []),
    ...downstreamNodes.map((node) => ({
      from: current.id,
      to: node.id,
      kind: "unlocks" as const,
      live: false,
    })),
  ];
  return {
    upstream: upstreamNodes,
    earlier,
    current,
    queued,
    agents,
    delivery,
    downstream: downstreamNodes,
    edges,
    reviewTurnCount,
  };
}

export type AgentFoldGroup = "upstream" | "earlier" | "agents" | "downstream";
/** Nodes a group shows before the rest fold into one. */
const shownBeforeFold: Record<AgentFoldGroup, number> = {
  upstream: 3,
  earlier: 3,
  agents: 4,
  downstream: 2,
};
export const agentFoldName: Record<AgentFoldGroup, (count: number) => string> = {
  upstream: (count) => `${count} more to wait for`,
  earlier: (count) => `${count} earlier turns`,
  agents: (count) => `${count} more sub-agents`,
  downstream: (count) => `${count} more waiting on this`,
};

export function foldAgentNodes(
  group: AgentFoldGroup,
  nodes: readonly AgentGraphNode[],
  open: boolean,
) {
  const limit = shownBeforeFold[group];
  if (nodes.length <= limit) return { shown: nodes, hidden: [], folds: false };
  // The newest turns lead to the current one, so it is the oldest that fold away.
  const kept =
    group === "earlier" ? nodes.slice(nodes.length - limit + 1) : nodes.slice(0, limit - 1);
  const hidden = nodes.filter((node) => !kept.includes(node));
  return { shown: open ? nodes : kept, hidden, folds: true };
}
