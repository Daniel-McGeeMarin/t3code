// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  agentFoldName,
  buildTaskAgentGraph,
  foldAgentNodes,
  taskGraphThread,
  taskSubagents,
  type AgentEdgeKind,
  type AgentFoldGroup,
  type AgentGraph as Graph,
  type AgentGraphNode,
  type LinkedTask,
} from "@t3tools/client-runtime/state/factory-agent-graph";
import { orderedTurns, workTurns } from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import { deriveThreadRelationshipGraph } from "@t3tools/client-runtime/state/thread-relationships";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ArrowUpRightIcon, ChevronDownIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { requestThreadMessageJump } from "../../lib/threadMessageJump";
import { cn } from "../../lib/utils";
import { useThreadRelationshipShells } from "../../state/entities";
import { incidentTheme, ToneDot, toneText, type IncidentTone } from "../watch/incidentLook";
import {
  Connectors,
  useNodeBoxes,
  type DrawnEdge,
  type MeasuredEdge,
} from "../watch/measuredGraph";
import {
  ReviewBadge,
  ReviewsToggle,
  TurnChatLabel,
  useShowReviews,
  useViewedTurn,
} from "./astra/TaskRun";

const nodeTone: Record<AgentGraphNode["state"], IncidentTone> = {
  live: "live",
  attention: "attention",
  critical: "critical",
  done: "neutral",
  idle: "neutral",
};

const edgeText: Record<AgentEdgeKind, string> = {
  waits_on: "Waits for",
  next: "Hands off",
  delegated: "Delegated",
  ships: "Ships",
  unlocks: "Unlocks",
};

const focusRing =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

interface GraphEdge extends MeasuredEdge {
  readonly kind: AgentEdgeKind;
}

/** A fan of lines says what it is once. Stacked columns have no room beside the rail. */
function edgeLabels(drawn: readonly DrawnEdge<GraphEdge>[]) {
  const across = drawn.filter((edge) => edge.across);
  return [...new Set(across.map((edge) => edge.kind))].map((kind) => {
    const fan = across.filter((edge) => edge.kind === kind);
    return {
      key: kind,
      x: fan[0]!.x,
      y: fan.reduce((total, edge) => total + edge.y, 0) / fan.length,
      text: edgeText[kind],
    };
  });
}

/** Every node a closed fold stands in for, with the fold that stands in for it. */
const foldedInto = (group: AgentFoldGroup, { shown, hidden }: ReturnType<typeof foldAgentNodes>) =>
  hidden.filter((node) => !shown.includes(node)).map((node) => [node.id, `fold:${group}`] as const);

function Node({
  node,
  here,
  anchor = false,
  dense,
  onOpen,
  children,
}: {
  node: AgentGraphNode;
  /** The chat on screen, when the graph sits beside one. */
  here: boolean;
  anchor?: boolean;
  dense: boolean;
  onOpen: ((node: AgentGraphNode) => void) | null;
  children?: ReactNode;
}) {
  const tone = nodeTone[node.state];
  const loud = node.state === "live" || node.state === "attention" || node.state === "critical";
  const since = node.state === "live" && node.since ? focusTime(node.since) : "";
  // Finished turns and linked tasks are context, so a narrow graph keeps their state beside the name.
  const inline = dense && !anchor && node.kind !== "agent" && node.kind !== "delivery";
  const inlineReview = inline && node.isReview;
  const press = cn(
    inlineReview ? "me-auto shrink-0" : "min-w-0 flex-1",
    "text-start outline-none after:absolute after:inset-0 after:rounded-[inherit] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset",
    dense || !anchor ? "text-xs/4 font-medium" : "text-sm/5 font-semibold",
  );
  const name = [node.title, node.role, node.chat?.groupLabel, node.stateLabel]
    .filter(Boolean)
    .join(", ");
  const meta = inline ? (node.kind === "downstream" ? "Next" : node.stateLabel) : null;
  const heading = node.isReview ? (
    <ReviewBadge />
  ) : (
    <span dir="auto" className={cn("block wrap-anywhere", dense ? "line-clamp-1" : "line-clamp-2")}>
      {node.title}
    </span>
  );
  const title =
    node.kind === "turn" ? (
      <span className={cn("flex min-w-0 items-baseline gap-x-1", !dense && "flex-wrap")}>
        {heading}
        <span className="shrink-0 font-normal whitespace-nowrap text-secondary-label tabular-nums">
          {node.isReview ? node.role : `· ${node.role}`}
        </span>
      </span>
    ) : (
      heading
    );
  const chat = node.chat ? <TurnChatLabel chat={node.chat} /> : null;
  return (
    <article
      data-graph-node={node.id}
      data-agent-node={node.kind}
      data-node-state={node.state}
      className={cn(
        "relative min-w-0 rounded-lg border bg-(--incident-panel) transition-colors duration-150",
        dense ? "px-2.5 py-1.5" : anchor ? "px-4 py-3.5" : "px-3 py-2",
        anchor && tone === "live"
          ? "border-(--incident-live)/60"
          : anchor && tone === "critical"
            ? "border-status-critical/60"
            : anchor && tone === "attention"
              ? "border-status-attention/60"
              : "border-(--incident-line)",
        here && "bg-(--incident-well)",
        (onOpen || node.url) && "hover:border-foreground/30 hover:bg-(--incident-well)",
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <ToneDot tone={tone} className={node.state === "done" ? "border-0 bg-foreground/45" : ""} />
        {node.url ? (
          <a
            href={node.url}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${name}`}
            className={press}
          >
            {title}
          </a>
        ) : onOpen ? (
          <button
            type="button"
            aria-current={here ? "step" : undefined}
            aria-label={
              node.taskId
                ? `Open task: ${name}`
                : here
                  ? `${name}, this chat`
                  : `Open chat: ${name}`
            }
            className={cn(press, "cursor-pointer")}
            onClick={() => onOpen(node)}
          >
            {title}
          </button>
        ) : (
          <span className={cn(press, "after:hidden")}>{title}</span>
        )}
        {meta ? (
          <span
            data-node-meta=""
            className={cn(
              "truncate text-2xs/4 text-secondary-label tabular-nums",
              inlineReview ? "min-w-0 shrink" : "max-w-[60%] shrink-0",
            )}
          >
            {here ? "This chat" : meta}
          </span>
        ) : null}
        {here ? (
          meta ? null : (
            <span className="shrink-0 text-2xs/4 text-secondary-label">This chat</span>
          )
        ) : onOpen || node.url ? (
          <ArrowUpRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        ) : null}
      </div>
      {inline ? (
        chat && <p className="mt-0.5 flex ps-3.5 text-2xs/4 text-secondary-label">{chat}</p>
      ) : (
        <p className="mt-0.5 flex min-w-0 flex-wrap items-baseline gap-x-1.5 ps-3.5 text-2xs/4 text-secondary-label">
          <span className={cn("shrink-0", loud && ["font-medium", toneText[tone]])}>
            {node.stateLabel}
          </span>
          {node.kind === "turn" ? null : (
            <span className="max-w-full min-w-0 truncate tabular-nums">{node.role}</span>
          )}
          {chat}
          {since ? (
            <time dateTime={node.since!} className="ms-auto shrink-0 font-mono tabular-nums">
              {since}
            </time>
          ) : null}
        </p>
      )}
      {children}
    </article>
  );
}

/**
 * A task as the agents on it. Three columns where they fit, one railed stack where they do
 * not, so the sidebar and the Factory draw the same graph.
 */
export function AgentGraph({
  graph,
  hereId = null,
  dense = false,
  onOpen,
  children,
  className,
}: {
  graph: Graph;
  hereId?: string | null;
  dense?: boolean;
  /** Null for a node that leads nowhere yet, such as a queued turn. */
  onOpen: (node: AgentGraphNode) => (() => void) | null;
  /** More about the current turn, inside its node. */
  children?: ReactNode;
  className?: string;
}) {
  const [opened, setOpened] = useState<readonly AgentFoldGroup[]>([]);
  const fold = (group: AgentFoldGroup) =>
    foldAgentNodes(group, graph[group], opened.includes(group));
  const upstream = fold("upstream");
  const earlier = fold("earlier");
  const agents = fold("agents");
  const downstream = fold("downstream");
  const foldId = new Map([
    ...foldedInto("upstream", upstream),
    ...foldedInto("earlier", earlier),
    ...foldedInto("agents", agents),
    ...foldedInto("downstream", downstream),
  ]);

  const spine = [
    ...(earlier.folds ? ["fold:earlier"] : []),
    ...earlier.shown.map((node) => node.id),
    graph.current.id,
  ];
  const drawn = new Set<string>();
  const edges = graph.edges.flatMap((edge): GraphEdge[] => {
    const from = foldId.get(edge.from) ?? edge.from;
    const to = edge.kind === "waits_on" ? spine[0]! : (foldId.get(edge.to) ?? edge.to);
    const key = `${from}>${to}`;
    if (from === to || drawn.has(key)) return [];
    drawn.add(key);
    const folded = from !== edge.from || to !== edge.to;
    return [
      { from, to, kind: edge.kind, live: edge.live && !folded, dashed: folded, stacked: true },
    ];
  });
  // An opened fold keeps its toggle at the head of the turns, so the chain starts there.
  if (earlier.folds && opened.includes("earlier"))
    edges.push({ from: spine[0]!, to: spine[1]!, kind: "next", dashed: true, stacked: true });

  const right = [
    ...graph.queued,
    ...agents.shown,
    ...(graph.delivery ? [graph.delivery] : []),
    ...downstream.shown,
  ];
  const nodeKey = [
    ...upstream.shown.map((node) => node.id),
    ...(upstream.folds ? ["fold:upstream"] : []),
    ...spine,
    ...right.map((node) => node.id),
    ...(agents.folds ? ["fold:agents"] : []),
    ...(downstream.folds ? ["fold:downstream"] : []),
  ].join("\n");
  const { canvas, boxes } = useNodeBoxes(nodeKey);
  const hasLeft = upstream.shown.length > 0 || earlier.shown.length > 0;
  const hasRight = right.length > 0;

  const draw = (node: AgentGraphNode, anchor = false) => {
    const open = onOpen(node);
    return (
      <Node
        key={node.id}
        node={node}
        here={node.id === hereId}
        anchor={anchor}
        dense={dense}
        onOpen={open && (() => open())}
      >
        {anchor ? children : null}
      </Node>
    );
  };
  const toggle = (group: AgentFoldGroup, count: number) => {
    const open = opened.includes(group);
    return (
      <button
        key={`fold:${group}`}
        type="button"
        data-graph-node={`fold:${group}`}
        aria-expanded={open}
        className={cn(
          "flex w-full cursor-pointer items-center gap-1.5 rounded-lg border border-dashed border-muted-foreground/40 px-2.5 py-1.5 text-start text-2xs/4 text-secondary-label hover:bg-foreground/4 hover:text-foreground",
          focusRing,
        )}
        onClick={() =>
          setOpened(open ? opened.filter((entry) => entry !== group) : [...opened, group])
        }
      >
        {open ? "Show fewer" : agentFoldName[group](count)}
        <ChevronDownIcon
          aria-hidden
          className={cn("ms-auto size-3.5 shrink-0", open && "rotate-180")}
        />
      </button>
    );
  };
  const stack = dense ? "gap-3" : "gap-3.5";
  return (
    <div
      data-agent-graph=""
      role="group"
      aria-label="Agents on this task"
      className={cn(incidentTheme, "@container/agents min-w-0", className)}
    >
      <div ref={canvas} className="relative">
        <Connectors edges={edges} boxes={boxes} labels={edgeLabels} />
        <div
          className={cn(
            "grid @3xl/agents:items-center @3xl/agents:gap-x-18",
            stack,
            hasLeft && hasRight
              ? "@3xl/agents:grid-cols-[minmax(0,0.78fr)_minmax(0,1.05fr)_minmax(0,1.17fr)]"
              : hasLeft
                ? "@3xl/agents:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]"
                : hasRight
                  ? "@3xl/agents:grid-cols-[minmax(0,1.15fr)_minmax(0,0.95fr)]"
                  : "@3xl/agents:max-w-xl",
          )}
        >
          {hasLeft ? (
            <div className={cn("flex min-w-0 flex-col", stack)}>
              {upstream.shown.length ? (
                <div
                  className={cn(
                    "ms-6 flex min-w-0 flex-col",
                    stack,
                    !earlier.shown.length && "@3xl/agents:ms-0",
                  )}
                >
                  {upstream.shown.map((node) => draw(node))}
                  {upstream.folds ? toggle("upstream", upstream.hidden.length) : null}
                </div>
              ) : null}
              {earlier.folds ? toggle("earlier", earlier.hidden.length) : null}
              {earlier.shown.map((node) => draw(node))}
            </div>
          ) : null}
          {draw(graph.current, true)}
          {hasRight ? (
            <div className={cn("ms-6 flex min-w-0 flex-col @3xl/agents:ms-0", stack)}>
              {graph.queued.map((node) => draw(node))}
              {agents.shown.map((node) => draw(node))}
              {agents.folds ? toggle("agents", agents.hidden.length) : null}
              {graph.delivery ? draw(graph.delivery) : null}
              {downstream.shown.map((node) => draw(node))}
              {downstream.folds ? toggle("downstream", downstream.hidden.length) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

const noLinks: readonly LinkedTask[] = [];

/** The graph of one Factory task, wired to its chats: sub-agents come from the live thread list. */
export function TaskAgentGraph({
  task,
  environmentId,
  upstream = noLinks,
  downstream = noLinks,
  chat,
  onOpenChat,
  onPickTask,
  className,
  ...look
}: {
  task: Parameters<typeof buildTaskAgentGraph>[0]["task"];
  environmentId: EnvironmentId;
  upstream?: readonly LinkedTask[] | undefined;
  downstream?: readonly LinkedTask[] | undefined;
  chat?: ScopedThreadRef | undefined;
  onOpenChat: (ref: ScopedThreadRef) => void;
  onPickTask?: ((id: string) => void) | undefined;
} & Pick<Parameters<typeof AgentGraph>[0], "dense" | "children" | "className">) {
  const thread = taskGraphThread(task, environmentId);
  const shells = useThreadRelationshipShells(thread);
  const turns = orderedTurns(task);
  const viewed = useViewedTurn(turns, environmentId, chat);
  const reviews = useShowReviews(viewed);
  const relations = deriveThreadRelationshipGraph({ threads: shells, projection: null });
  const graph = buildTaskAgentGraph({
    task,
    environmentId,
    upstream,
    downstream,
    subagents: thread ? taskSubagents(relations, thread.threadId) : [],
    includeReviews: reviews.shown,
  });
  const agent = task.activeAgent;
  const hasWork = workTurns(task).length > 0 || (!!agent && agent.role !== "review");
  const agents = (
    <AgentGraph
      {...look}
      graph={graph}
      hereId={
        viewed
          ? `turn:${viewed.id}`
          : chat &&
              graph.agents.some(
                (node) =>
                  node.thread?.threadId === chat.threadId &&
                  node.thread?.environmentId === chat.environmentId,
              )
            ? `agent:${chat.threadId}`
            : null
      }
      onOpen={(node) => {
        const { taskId, thread: ref, bookmark } = node;
        if (taskId) return onPickTask ? () => onPickTask(taskId) : null;
        if (!ref) return null;
        return () => {
          // Turns can share a chat. The bookmark lands on the one that was pressed.
          if (bookmark)
            requestThreadMessageJump(scopedThreadKey(ref), bookmark, turns.at(-1)?.turnSeq);
          onOpenChat(ref);
        };
      }}
    />
  );
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      {graph.reviewTurnCount > 0 && hasWork ? (
        <div className="flex">
          <ReviewsToggle
            count={graph.reviewTurnCount}
            shown={reviews.shown}
            onToggle={reviews.toggle}
          />
        </div>
      ) : null}
      {agents}
    </div>
  );
}
