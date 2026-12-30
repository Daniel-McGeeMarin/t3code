// oxlint-disable t3code/no-untranslated-copy -- Factory's shared English task vocabulary.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  activeTurn,
  deliveryPipelineSteps,
  deliveryPrLink,
  orderedTurns,
  taskStateName,
  turnEndingName,
  turnThread,
  waitLabel,
} from "@t3tools/client-runtime/state/factory-board";
import { astraTurnActivity } from "@t3tools/client-runtime/state/factory-ui-variant";
import { landmark, type GraphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import {
  deriveThreadRelationshipGraph,
  immediateThreadRelationships,
} from "@t3tools/client-runtime/state/thread-relationships";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { FactoryTaskSnapshot } from "@t3tools/contracts/factory";
import { ArrowUpRightIcon, BotIcon, LayersIcon, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { requestThreadMessageJump } from "../../../../lib/threadMessageJump";
import { cn } from "../../../../lib/utils";
import {
  useHiddenThreadKeys,
  useQuietThreadProjection,
  useThreadRelationshipShells,
} from "../../../../state/entities";
import { PullRequestGlyph } from "../../../pullRequest/pullRequestIcons";
import { Button } from "../../../ui/button";
import { incidentTheme, ToneDot, type IncidentTone } from "../../../watch/incidentLook";

interface Props {
  task: Task | FactoryTaskSnapshot;
  environmentId: EnvironmentId;
  index: GraphIndex | undefined;
  hasReleasePanel?: boolean;
  onOpen: (ref: ScopedThreadRef) => void;
  onPick: (id: string) => void;
  current?: ScopedThreadRef;
}

interface Node {
  key: string;
  title: string;
  role: string;
  status: string;
  tone: IncidentTone;
  icon: LucideIcon;
  open: () => void;
}

function AgentNode({ node }: { node: Node }) {
  const Icon = node.icon;
  return (
    <button
      type="button"
      data-agent-node={node.key}
      onClick={node.open}
      className={cn(
        "group/agent flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg border bg-(--incident-panel) px-3 py-2 text-start outline-none transition-colors hover:bg-(--incident-well) focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        node.tone === "live" ? "border-(--incident-live)/40" : "border-(--incident-line)",
      )}
    >
      <Icon
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          node.tone === "live" ? "text-(--incident-live)" : "text-secondary-label",
        )}
      />
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="flex items-center gap-1.5 text-2xs text-secondary-label">
          <span className="truncate font-mono tabular-nums">{node.role}</span>
          <ToneDot tone={node.tone} className="ms-auto" />
          <span
            className={cn(
              "truncate",
              node.tone === "live" && "text-(--incident-live)",
              node.tone === "attention" && "text-status-attention",
              node.tone === "critical" && "text-status-critical",
            )}
          >
            {node.status}
          </span>
        </span>
        <bdi className="block truncate text-xs/4 font-medium text-foreground">{node.title}</bdi>
      </span>
      <ArrowUpRightIcon
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground group-hover/agent:text-foreground"
      />
    </button>
  );
}

function ThreadGraph({ root, ...props }: Props & { root: ScopedThreadRef }) {
  const threads = useThreadRelationshipShells(root);
  const projection = useQuietThreadProjection(root)?.projection ?? null;
  const hidden = useHiddenThreadKeys();
  const graph = deriveThreadRelationshipGraph({ threads, projection });
  const agents = new Map<string, Node>();
  function add(ref: ScopedThreadRef, title: string, status: string | null) {
    if (hidden.has(threadKey(ref))) return;
    const key = scopedThreadKey(ref);
    const live = status === "running";
    const failed = status === "failed" || status === "error";
    agents.set(key, {
      key,
      title,
      role: "Subagent",
      status: live
        ? "Live"
        : failed
          ? "Failed"
          : status === "waiting"
            ? "Waiting"
            : status === "pending"
              ? "Queued"
              : status === "completed"
                ? "Done"
                : "Idle",
      tone: live ? "live" : failed ? "critical" : status === "waiting" ? "attention" : "neutral",
      icon: BotIcon,
      open: () => props.onOpen(ref),
    });
  }
  for (const { threadId, edge } of immediateThreadRelationships(graph, root.threadId)) {
    if (edge.sourceThreadId !== root.threadId || edge.kind !== "subagent") continue;
    const shell = graph.nodes.get(threadId)?.thread;
    add(
      { environmentId: root.environmentId, threadId },
      shell?.title ||
        projection?.subagents.find((agent) => agent.childThreadId === threadId)?.title ||
        "Agent chat",
      edge.status,
    );
  }
  for (const agent of projection?.subagents ?? []) {
    if (agent.remoteChild)
      add(
        { environmentId: agent.remoteChild.environmentId, threadId: agent.remoteChild.threadId },
        agent.title || agent.remoteChild.title || "Agent chat",
        agent.status,
      );
  }
  return <Coordination {...props} root={root} agents={[...agents.values()]} />;
}

function Coordination({
  task,
  environmentId,
  index,
  hasReleasePanel,
  onPick,
  onOpen,
  root,
  agents,
}: Props & { root: ScopedThreadRef | null; agents: Node[] }) {
  const [all, setAll] = useState(false);
  const turns = orderedTurns(task);
  const active = task.activeAgent ?? activeTurn(task);
  const current = active ?? turns.findLast((turn) => turn.state !== "queued");
  const running = task.state === "running";
  const waiting = task.state === "waiting_human";
  const shipping = task.state === "waiting_release" && !task.waitOnTasks?.length;
  const pr = hasReleasePanel && shipping ? null : deliveryPrLink(task);
  const focus: Node = {
    key: "lead",
    title:
      task.state === "waiting_release"
        ? waitLabel(task)
        : current
          ? astraTurnActivity[current.role]
          : task.starterTurn
            ? astraTurnActivity[task.starterTurn]
            : root
              ? "Open task chat"
              : task.title,
    role: current ? `Turn ${current.turnSeq}` : "Task",
    status: running
      ? "Live"
      : waiting
        ? "Needs you"
        : task.state
          ? taskStateName[task.state]
          : "Open",
    tone: running ? "live" : waiting ? "attention" : "neutral",
    icon: BotIcon,
    open: () => {
      if (!root) return onPick(task.id);
      if (current?.threadBookmarkMsgId)
        requestThreadMessageJump(
          scopedThreadKey(root),
          current.threadBookmarkMsgId,
          turns.at(-1)?.turnSeq,
        );
      onOpen(root);
    },
  };
  const related: Node[] = [...agents];
  for (const turn of turns.toReversed()) {
    const threadId = turn.threadId;
    if (!threadId || turn.turnSeq === current?.turnSeq) continue;
    const ref = { threadId, environmentId: turn.environmentId ?? environmentId };
    related.push({
      key: turn.id,
      title: astraTurnActivity[turn.role],
      role: `Turn ${turn.turnSeq}`,
      status: turn.ending
        ? turnEndingName[turn.ending]
        : turn.state === "queued"
          ? "Queued"
          : "Idle",
      tone: "neutral",
      icon: BotIcon,
      open: () => {
        if (turn.threadBookmarkMsgId)
          requestThreadMessageJump(
            scopedThreadKey(ref),
            turn.threadBookmarkMsgId,
            turns.at(-1)?.turnSeq,
          );
        onOpen(ref);
      },
    });
  }
  const dependencies = new Set([
    ...(task.waitOnTasks ?? []),
    ...(index?.tasks.get(task.id)?.blockedBy ?? []),
    ...(index?.incoming.get(task.id) ?? [])
      .filter((edge) => edge.kind === "blocks")
      .map((edge) => edge.from),
  ]);
  for (const sibling of index?.tasks.values() ?? []) {
    const dependency = dependencies.has(sibling.id);
    if (!dependency && sibling.parentId !== task.id) continue;
    related.push({
      key: "task-" + sibling.id,
      title: landmark(sibling),
      role: dependency ? "Dependency" : "Subtask",
      status: sibling.state ? taskStateName[sibling.state] : "Open",
      tone:
        sibling.state === "running"
          ? "live"
          : sibling.state === "waiting_human"
            ? "attention"
            : "neutral",
      icon: LayersIcon,
      open: () => onPick(sibling.id),
    });
  }
  const shown = all ? related : related.slice(0, 4);
  if (!root && !related.length && !pr && !shipping && !running) return null;
  return (
    <section
      aria-label="Agent coordination"
      data-agent-graph={task.id}
      className={cn(incidentTheme, "@container/agents min-w-0 space-y-2")}
    >
      <div
        className={cn(
          "grid min-w-0 items-center",
          shown.length > 0 && "@lg/agents:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]",
        )}
      >
        <AgentNode node={focus} />
        {shown.length > 0 && (
          <ol className="relative min-w-0">
            {shown.map((node, i) => (
              <li key={node.key} className="relative ps-5 pt-1.5 @lg/agents:ps-10 @lg/agents:py-1">
                <svg
                  aria-hidden
                  className="absolute start-0 top-0 h-full w-5 text-secondary-label/50 @lg/agents:hidden"
                  viewBox="0 0 20 60"
                  preserveAspectRatio="none"
                >
                  <path
                    d={`M10 0 V27 Q10 33 16 33 H20 ${i < shown.length - 1 ? "M10 26 V60" : ""}`}
                    vectorEffect="non-scaling-stroke"
                    stroke="currentColor"
                    fill="none"
                  />
                </svg>
                <AgentNode node={node} />
              </li>
            ))}
            <svg
              aria-hidden
              className="pointer-events-none absolute start-0 top-0 hidden h-full w-10 text-secondary-label/60 @lg/agents:block"
              viewBox="0 0 40 100"
              preserveAspectRatio="none"
            >
              {shown.map((node, i) => {
                const y = (100 * (i + 0.5)) / shown.length;
                return (
                  <path
                    key={node.key}
                    d={`M0 50 C24 50 16 ${y} 40 ${y}`}
                    vectorEffect="non-scaling-stroke"
                    stroke="currentColor"
                    fill="none"
                  />
                );
              })}
            </svg>
          </ol>
        )}
      </div>
      {related.length > 4 && (
        <Button size="xs" variant="ghost-muted" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show ${related.length - 4} more connections`}
        </Button>
      )}
      {pr && (
        <a
          className="inline-flex items-center gap-1.5 text-xs font-medium text-secondary-label hover:text-foreground hover:underline"
          href={pr.url}
          target="_blank"
          rel="noopener noreferrer"
        >
          <PullRequestGlyph.pullRequest className="size-3.5" />
          {pr.number === null ? "Pull request" : `PR #${pr.number}`}
          {!shipping && task.delivery?.phase === "review" && " · In review"}
          <ArrowUpRightIcon className="size-3" />
        </a>
      )}
      {shipping && !hasReleasePanel && (
        <ol aria-label="Delivery stages" className="flex gap-1 text-2xs">
          {deliveryPipelineSteps(task).map((step) => (
            <li
              key={step.key}
              aria-current={step.status === "active" ? "step" : undefined}
              className={cn(
                "min-w-0 flex-1 truncate border-t-2 pt-1",
                step.status === "pending"
                  ? "border-border text-muted-foreground"
                  : step.status === "paused"
                    ? "border-status-attention text-status-attention"
                    : "border-(--incident-live) text-(--incident-live)",
              )}
            >
              {step.label}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** The Astra design's graph: the current stop on one side, and what it set in motion branching off it. */
export function AstraAgentGraph(props: Props) {
  const { task, environmentId, current } = props;
  const active = task.activeAgent ?? activeTurn(task);
  const worker = "execution" in task ? task.execution : undefined;
  const threadId = worker?.threadId ?? ("threadId" in task ? task.threadId : null);
  const fallback = threadId
    ? {
        threadId,
        environmentId:
          worker?.environmentId ??
          ("environmentId" in task ? task.environmentId : null) ??
          environmentId,
      }
    : current;
  const root = (active && !active.threadId ? null : turnThread(task, environmentId)) ?? fallback;
  return root ? (
    <ThreadGraph {...props} root={root} />
  ) : (
    <Coordination {...props} root={null} agents={[]} />
  );
}
