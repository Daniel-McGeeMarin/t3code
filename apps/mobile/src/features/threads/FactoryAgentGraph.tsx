// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  agentFoldName,
  buildTaskAgentGraph,
  foldAgentNodes,
  taskGraphThread,
  taskSubagents,
  type AgentFoldGroup,
  type AgentGraph as Graph,
  type AgentGraphNode,
  type LinkedTask,
} from "@t3tools/client-runtime/state/factory-agent-graph";
import {
  activeTurn,
  isReviewTurn,
  orderedTurns,
  selectViewedTurn,
  type TurnChatInfo,
  type ViewedTurnBookmark,
} from "@t3tools/client-runtime/state/factory-board";
import type { FactoryTurn } from "@t3tools/contracts/factory";
import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import { deriveThreadRelationshipGraph } from "@t3tools/client-runtime/state/thread-relationships";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { Fragment, useState, useSyncExternalStore, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { environmentThreadShells } from "../../state/threads";
import {
  ChatTag,
  Elapsed,
  ReviewBadge,
  ReviewsToggle,
  toneBorder,
  toneFill,
  toneText,
  type FactoryTone,
} from "./factoryLook";
import type { FactoryRun, LocatedRun } from "./factoryRun";

const nodeTone: Record<AgentGraphNode["state"], FactoryTone> = {
  live: "live",
  attention: "attention",
  critical: "critical",
  done: "neutral",
  idle: "neutral",
};

interface TurnHistory {
  readonly all: readonly FactoryTurn[];
  readonly work: readonly FactoryTurn[];
  readonly reviews: number;
}
const noHistory: TurnHistory = { all: [], work: [], reviews: 0 };
const histories = new WeakMap<readonly FactoryTurn[], TurnHistory>();

/** A task's turns in order, sorted once for each revision of its turn list. */
export function turnHistory(task: FactoryRun): TurnHistory {
  const { turns } = task;
  if (!turns?.length) return noHistory;
  const cached = histories.get(turns);
  if (cached) return cached;
  const all = orderedTurns(task);
  const work = all.filter((turn) => !isReviewTurn(turn));
  const built = { all, work, reviews: all.length - work.length };
  histories.set(turns, built);
  return built;
}

/** The last turn a person opened by its bookmark. Later turns in the same chat supersede it. */
let viewedTurn: (ViewedTurnBookmark & { readonly threadKey: string }) | null = null;
const viewedListeners = new Set<() => void>();
const subscribeViewedTurn = (listener: () => void) => {
  viewedListeners.add(listener);
  return () => {
    viewedListeners.delete(listener);
  };
};
const readViewedTurn = () => viewedTurn;

/** Scrolls a chat to one of its turns, and keeps that turn marked as the one on screen. */
export function jumpToTurn(
  ref: ScopedThreadRef,
  bookmark: string | null | undefined,
  latestTurn: number | undefined,
) {
  if (!bookmark) return;
  const threadKey = scopedThreadKey(ref);
  requestThreadMessageJump(threadKey, MessageId.make(bookmark));
  viewedTurn = { threadKey, messageId: bookmark, latestTurn };
  for (const listener of viewedListeners) listener();
}

/** The turn on screen in `chat`: the one a person opened, else the chat's last turn. */
export function useViewedTurn(
  task: FactoryRun,
  environmentId: EnvironmentId,
  chat: ScopedThreadRef | undefined,
) {
  const viewed = useSyncExternalStore(subscribeViewedTurn, readViewedTurn, readViewedTurn);
  if (!chat) return undefined;
  const bookmark = viewed?.threadKey === scopedThreadKey(chat) ? viewed : null;
  return selectViewedTurn(turnHistory(task).all, environmentId, chat, bookmark);
}

const line = "bg-foreground-muted/30";
const liveLine = "bg-adaptive-emerald-700-300/60";

/**
 * One step on the rail. The dot sits at the middle of a 44pt row, so it lines up with the title
 * of a one-line step and of the current turn's card alike.
 */
function Step({
  first,
  last,
  branch = false,
  tone,
  hollow = false,
  live = false,
  leadsLive = false,
  children,
}: {
  first: boolean;
  last: boolean;
  /** A sub-agent hangs off the turn that started it, so it leaves the rail instead of sitting on it. */
  branch?: boolean;
  tone: FactoryTone;
  hollow?: boolean;
  /** Work is flowing into this step right now. */
  live?: boolean;
  /** The next step is live, so the rail below this one already carries its color. */
  leadsLive?: boolean;
  children: ReactNode;
}) {
  const stroke = live ? liveLine : line;
  return (
    <View className="flex-row gap-2.5">
      <View className="w-3 items-center">
        {branch ? (
          <>
            <View className={cn("absolute top-0 w-0.5", stroke, last ? "h-[22px]" : "bottom-0")} />
            <View className={cn("absolute top-[21px] left-[5px] h-0.5 w-[25px]", stroke)} />
          </>
        ) : (
          <>
            <View className={cn("h-[16px] w-0.5", first ? "bg-transparent" : stroke)} />
            <View
              className={cn(
                "my-px size-2.5 rounded-full",
                hollow ? "border-2 border-foreground-muted/50" : toneFill[tone],
              )}
            />
            {last ? null : <View className={cn("w-0.5 flex-1", leadsLive ? liveLine : line)} />}
          </>
        )}
      </View>
      <View className={cn("min-w-0 flex-1", branch && "pb-1.5 pl-4", !branch && !last && "pb-1")}>
        {children}
      </View>
    </View>
  );
}

/** Names the work chat the turns below it share. The rail runs through it without a dot. */
function ChatHeader({ chat, first, live }: { chat: TurnChatInfo; first: boolean; live: boolean }) {
  return (
    <View className="flex-row gap-2.5">
      <View className="w-3 items-center">
        <View className={cn("w-0.5 flex-1", first ? "bg-transparent" : live ? liveLine : line)} />
      </View>
      <View
        accessible
        accessibilityRole="header"
        accessibilityLabel={chat.groupLabel}
        className="min-w-0 flex-1 flex-row pt-2 pb-1"
      >
        <ChatTag chat={chat} />
      </View>
    </View>
  );
}

/** The turn and its chat, such as `Turn 3 · Chat 2`. */
const roleAndChat = (node: AgentGraphNode) =>
  node.chat?.chatNumber ? `${node.role} · Chat ${node.chat.chatNumber}` : node.role;

function openLabel(node: AgentGraphNode, here: boolean) {
  const name = [node.title, node.role, node.chat?.groupLabel, node.stateLabel]
    .filter(Boolean)
    .join(", ");
  if (here) return `${name}, this chat`;
  return node.url ? `Open ${name}` : node.taskId ? `Open task: ${name}` : `Open chat: ${name}`;
}

/** A finished turn or a linked task is context, so it takes one line. */
function LineNode({
  node,
  here,
  onOpen,
}: {
  node: AgentGraphNode;
  here: boolean;
  onOpen: (() => void) | null;
}) {
  const linked = node.kind === "upstream" || node.kind === "downstream";
  return (
    <Pressable
      accessibilityRole={onOpen ? "button" : "text"}
      accessibilityLabel={openLabel(node, here)}
      disabled={!onOpen}
      className="min-h-[44px] flex-row items-center gap-2 active:opacity-60"
      onPress={() => onOpen?.()}
    >
      <Text
        numberOfLines={1}
        className={cn(
          "text-sm text-foreground",
          // A turn's name is short, so its detail gives way first and keeps the turn number.
          linked ? "min-w-0 flex-1" : "shrink font-t3-medium",
        )}
      >
        {node.title}
      </Text>
      {node.isReview ? <ReviewBadge /> : null}
      <Text
        numberOfLines={1}
        className={cn(
          "text-xs tabular-nums text-foreground-muted",
          linked ? "shrink-0" : "min-w-0 flex-1 text-right",
          node.state === "live" && toneText.live,
        )}
      >
        {here
          ? `${node.role} · This chat`
          : node.kind === "upstream"
            ? node.state === "live"
              ? "Running first"
              : "Finishes first"
            : node.kind === "downstream"
              ? "Starts after"
              : `${roleAndChat(node)} · ${node.stateLabel}`}
      </Text>
      {onOpen ? (
        <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
      ) : null}
    </Pressable>
  );
}

/** The current turn, a sub-agent or the pull request: who it is, its state, and one press in. */
function CardNode({
  node,
  here,
  onOpen,
  children,
}: {
  node: AgentGraphNode;
  here: boolean;
  onOpen: (() => void) | null;
  children?: ReactNode;
}) {
  const tone = nodeTone[node.state];
  const agent = node.kind === "agent";
  return (
    <Pressable
      accessibilityRole={onOpen ? (node.url ? "link" : "button") : "text"}
      accessibilityLabel={openLabel(node, here)}
      disabled={!onOpen}
      className={cn(
        "border active:opacity-70",
        agent ? "gap-0.5 rounded-xl px-3 py-2" : "gap-1 rounded-2xl px-3 py-2.5",
        agent || node.kind === "delivery" ? "border-border" : toneBorder[tone],
        here ? "bg-secondary" : "bg-card",
      )}
      onPress={() => onOpen?.()}
    >
      <View className="flex-row items-center gap-2">
        <Text
          numberOfLines={agent ? 1 : 2}
          className={cn(
            "min-w-0 flex-1 text-foreground",
            agent ? "text-sm font-t3-medium" : "text-[15px] leading-5 font-t3-bold",
          )}
        >
          {node.title}
        </Text>
        {node.isReview ? <ReviewBadge /> : null}
        {here ? (
          <Text className="shrink-0 text-xs text-foreground-muted">This chat</Text>
        ) : onOpen ? (
          <SymbolView
            name={node.url ? "arrow.up.right" : "chevron.right"}
            size={12}
            tintColorClassName="accent-foreground-muted"
          />
        ) : null}
      </View>
      <View className="flex-row items-center gap-1.5">
        {agent ? <View className={cn("size-1.5 rounded-full", toneFill[tone])} /> : null}
        <Text className={cn("shrink-0 text-xs font-t3-medium", toneText[tone])}>
          {node.stateLabel}
        </Text>
        <Text
          numberOfLines={1}
          className="min-w-0 flex-1 text-xs tabular-nums text-foreground-muted"
        >
          {/* The indent already says it is a sub-agent, which leaves room for its model. */}
          {roleAndChat(node).replace(/^Sub-agent · /, "")}
        </Text>
        {node.state === "live" && node.since ? <Elapsed at={node.since} /> : null}
      </View>
      {children}
    </Pressable>
  );
}

type Item =
  | {
      readonly kind: "node";
      readonly node: AgentGraphNode;
      /** Set where the work moves to another chat than the turn drawn above it. */
      readonly chatHeader?: TurnChatInfo | undefined;
    }
  | { readonly kind: "fold"; readonly group: AgentFoldGroup; readonly count: number };

/**
 * A task as the agents on it, top to bottom: what it waits for, the turns so far, the one that
 * runs with the agents it started, then the pull request and what finishing unlocks.
 */
export function FactoryAgentGraph({
  graph,
  hereId = null,
  reviews,
  onOpen,
  children,
}: {
  graph: Graph;
  hereId?: string | null;
  /** Set when the task has reviews beside its work, which the graph can fold away. */
  reviews?: { readonly shown: boolean; readonly onToggle: () => void } | undefined;
  /** Null for a node that leads nowhere yet, such as a queued turn. */
  onOpen: (node: AgentGraphNode) => (() => void) | null;
  /** More about the current turn, inside its card. */
  children?: ReactNode;
}) {
  const [toggled, setToggled] = useState<Partial<Record<AgentFoldGroup, boolean>>>({});
  // A fold that hides the turn on screen starts open, so its mark is never out of sight.
  const isOpen = (group: AgentFoldGroup) =>
    toggled[group] ??
    (hereId !== null &&
      foldAgentNodes(group, graph[group], false).hidden.some((node) => node.id === hereId));
  const items = (group: AgentFoldGroup): readonly Item[] => {
    const { shown, hidden, folds } = foldAgentNodes(group, graph[group], isOpen(group));
    const nodes = shown.map((node): Item => ({ kind: "node", node }));
    if (!folds) return nodes;
    const fold: Item = { kind: "fold", group, count: hidden.length };
    // The oldest turns fold away, so their row leads the ones that stay.
    return group === "earlier" ? [fold, ...nodes] : [...nodes, fold];
  };
  // Reviews run in their own chats, so they do not split the work turns around them.
  let shownChat: number | null | undefined;
  const withChatHeader = (step: Item): Item => {
    const chat = step.kind === "node" ? step.node.chat : undefined;
    if (step.kind !== "node" || !chat) return step;
    const opens = chat.startsGroup || chat.chatNumber !== shownChat;
    shownChat = chat.chatNumber;
    return opens ? { ...step, chatHeader: chat } : step;
  };
  const steps: readonly Item[] = [
    ...items("upstream"),
    ...items("earlier"),
    { kind: "node" as const, node: graph.current },
    ...items("agents"),
    ...graph.queued.map((node): Item => ({ kind: "node", node })),
    ...(graph.delivery ? [{ kind: "node" as const, node: graph.delivery }] : []),
    ...items("downstream"),
  ].map(withChatHeader);
  const isLive = (step: Item | undefined) => step?.kind === "node" && step.node.state === "live";
  return (
    <View accessibilityLabel="Agents on this task">
      {steps.map((step, at) => {
        const first = at === 0;
        const last = at === steps.length - 1;
        if (step.kind === "fold") {
          const open = isOpen(step.group);
          return (
            <Step
              key={`fold:${step.group}`}
              first={first}
              last={last}
              branch={step.group === "agents"}
              tone="neutral"
              hollow
              leadsLive={isLive(steps[at + 1])}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: open }}
                className="min-h-[44px] flex-row items-center gap-1.5 active:opacity-60"
                onPress={() => setToggled({ ...toggled, [step.group]: !open })}
              >
                <Text className="text-[13px] text-foreground-muted">
                  {open ? "Show fewer" : agentFoldName[step.group](step.count)}
                </Text>
                <SymbolView
                  name={open ? "chevron.up" : "chevron.down"}
                  size={11}
                  tintColorClassName="accent-foreground-muted"
                />
              </Pressable>
            </Step>
          );
        }
        const { node } = step;
        const current = node === graph.current;
        const card = current || node.kind === "agent" || node.kind === "delivery";
        const here = node.id === hereId;
        const open = onOpen(node);
        return (
          <Fragment key={node.id}>
            {step.chatHeader ? (
              <ChatHeader chat={step.chatHeader} first={first} live={isLive(step)} />
            ) : null}
            <Step
              first={first}
              last={last}
              branch={node.kind === "agent"}
              tone={nodeTone[node.state]}
              hollow={node.state === "idle"}
              live={isLive(step)}
              leadsLive={isLive(steps[at + 1])}
            >
              {card ? (
                <CardNode node={node} here={here} onOpen={open}>
                  {current ? children : null}
                </CardNode>
              ) : (
                <LineNode node={node} here={here} onOpen={open} />
              )}
            </Step>
          </Fragment>
        );
      })}
      {reviews ? (
        // Indented past the rail, in line with the titles above it.
        <ReviewsToggle {...reviews} count={graph.reviewTurnCount} className="pl-[22px]" />
      ) : null}
    </View>
  );
}

const noThreads = Atom.make<readonly OrchestrationV2ThreadShell[]>([]);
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
}: LocatedRun & {
  readonly upstream?: readonly LinkedTask[] | undefined;
  readonly downstream?: readonly LinkedTask[] | undefined;
  /** The chat on screen, when the graph opens over one. */
  readonly chat?: ScopedThreadRef | undefined;
  readonly onOpenChat: (ref: ScopedThreadRef) => void;
  readonly onPickTask?: ((id: string) => void) | undefined;
}) {
  // Undefined until a person picks. An open review shows itself in the graph.
  const [picked, setPicked] = useState<boolean>();
  const history = turnHistory(task);
  const viewed = useViewedTurn(task, environmentId, chat);
  const showReviews = picked ?? (!!viewed && isReviewTurn(viewed));
  const thread = taskGraphThread(task, environmentId);
  const shells = useAtomValue(
    thread ? environmentThreadShells.descendantSubagentsAtom(thread) : noThreads,
  );
  const graph = buildTaskAgentGraph({
    task,
    environmentId,
    upstream,
    downstream,
    includeReviews: showReviews,
    subagents: thread
      ? taskSubagents(
          deriveThreadRelationshipGraph({ threads: shells, projection: null }),
          thread.threadId,
        )
      : [],
  });
  // A chat that is no turn's own can still be one of the sub-agents.
  const nodes = [...graph.earlier, graph.current, ...graph.agents];
  const here = chat
    ? (nodes.find((node) => node.id === `turn:${viewed?.id}`) ??
      nodes.findLast(
        (node) =>
          node.thread?.threadId === chat.threadId &&
          node.thread?.environmentId === chat.environmentId,
      ))
    : undefined;
  const hasWork =
    history.work.length > 0 || (!!task.activeAgent && task.activeAgent.role !== "review");
  const held = activeTurn(task);
  // The brief belongs to the turn an agent holds, so it hides along with a hidden review.
  const brief = graph.current.id === `turn:${held?.id}` ? held?.brief?.trim() : undefined;
  return (
    <FactoryAgentGraph
      graph={graph}
      hereId={here?.id ?? null}
      reviews={
        hasWork && graph.reviewTurnCount > 0
          ? { shown: showReviews, onToggle: () => setPicked(!showReviews) }
          : undefined
      }
      onOpen={(node) => {
        const { taskId, url, thread: ref, bookmark } = node;
        if (url) return () => void tryOpenWebLink(url, "pull-request");
        if (taskId) return onPickTask ? () => onPickTask(taskId) : null;
        if (!ref) return null;
        return () => {
          // The bookmark lands on the turn that was pressed.
          jumpToTurn(ref, bookmark, history.all.at(-1)?.turnSeq);
          onOpenChat(ref);
        };
      }}
    >
      {brief ? (
        <Text numberOfLines={3} className="pt-0.5 text-[13px] leading-[18px] text-foreground-muted">
          {brief}
        </Text>
      ) : null}
    </FactoryAgentGraph>
  );
}
