// oxlint-disable t3code/no-untranslated-copy -- Shared Factory stage names stay in English.
import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  activeTurn,
  orderedTurns,
  taskStateName,
  turnEndingName,
  waitLabel,
} from "@t3tools/client-runtime/state/factory-board";
import { astraTurnActivity } from "@t3tools/client-runtime/state/factory-ui-variant";
import { landmark, type GraphIndex } from "@t3tools/client-runtime/state/task-graph";
import {
  deriveThreadSubagentsOverview,
  subagentThreadTarget,
} from "@t3tools/client-runtime/state/thread-subagents";
import { threadFamilyRead } from "@t3tools/client-runtime/state/threads";
import { requestThreadMessageJump } from "@t3tools/client-runtime/thread-message-jump";
import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import { cn } from "../../../lib/cn";
import { useLinkedThreadReach } from "../../../state/linkedThread";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadFamilies,
} from "../../../state/threads";
import { type LocatedRun, turnDestination } from "../factoryRun";
import { TopologyNode } from "../TopologyNode";
import { useOpenLinkedThreadRead } from "../useOpenLinkedThread";

interface GraphProps extends LocatedRun {
  index?: GraphIndex | undefined;
  onOpen: (ref: ScopedThreadRef) => void;
  onPick?: ((id: string) => void) | undefined;
  onClose?: (() => void) | undefined;
  preview?: boolean;
}
interface Stop {
  key: string;
  label: string;
  title: string;
  status: string;
  live?: boolean;
  detail?: string | null | undefined;
  open: (() => void) | null;
}

function Branches({ stops, preview }: { stops: Stop[]; preview: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const limit = preview ? 3 : 6;
  const shown = expanded ? stops : stops.slice(0, limit);
  if (!shown.length) return null;
  return (
    <View accessibilityLabel="Agent coordination">
      {shown.map((stop, i) => (
        <TopologyNode
          key={stop.key}
          first={i === 0}
          active={!!stop.live}
          last={i === shown.length - 1}
        >
          <Pressable
            accessibilityRole={stop.open ? "button" : "text"}
            accessibilityLabel={`${stop.label}, ${stop.title}, ${stop.status}`}
            disabled={!stop.open}
            onPress={stop.open ?? undefined}
            className="min-h-[56px] flex-row items-center gap-2 px-3 py-2 active:bg-secondary"
          >
            <View className="min-w-0 flex-1 gap-0.5">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="font-mono text-xs tabular-nums text-foreground-muted">
                  {stop.label}
                </Text>
                <Text
                  numberOfLines={1}
                  className={cn(
                    "shrink text-xs font-t3-medium",
                    stop.live
                      ? "text-adaptive-emerald-700-300"
                      : stop.status === "Failed"
                        ? "text-danger-foreground"
                        : stop.status === "Needs you"
                          ? "text-adaptive-amber-700-300"
                          : "text-foreground-muted",
                  )}
                >
                  {stop.status}
                </Text>
              </View>
              <Text numberOfLines={2} className="text-sm font-t3-medium text-foreground">
                {stop.title}
              </Text>
              {!preview && stop.detail ? (
                <Text
                  numberOfLines={stop.open ? 2 : undefined}
                  className="text-xs text-foreground-muted"
                >
                  {stop.detail}
                </Text>
              ) : null}
            </View>
            {stop.open ? (
              <SymbolView
                name="arrow.up.right"
                size={13}
                tintColorClassName="accent-foreground-muted"
              />
            ) : null}
          </Pressable>
        </TopologyNode>
      ))}
      {stops.length > limit ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-[44px] justify-center ps-5 active:opacity-60"
          onPress={() => setExpanded(!expanded)}
        >
          <Text className="text-sm font-t3-medium text-primary-text">
            {expanded ? "Show fewer" : `Show ${stops.length - limit} more connections`}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function Family({
  root,
  lead,
  rest,
  onOpen,
  onClose,
  preview,
}: GraphProps & { root: ScopedThreadRef; lead: Stop; rest: Stop[] }) {
  useAtomMount(threadFamilies.mountAtom(root.environmentId, root.threadId, "sheet"));
  const family = useAtomValue(threadFamilies.familyAtom(root.environmentId, root.threadId));
  const projection = useAtomValue(environmentThreadDetails.subagentsSourceAtom(root));
  const shells = useAtomValue(environmentThreadShells.descendantSubagentsAtom(root));
  const overview = deriveThreadSubagentsOverview({
    currentThreadId: root.threadId,
    projection,
    shells,
    childShellsComplete: threadFamilyRead(family) === "settled",
  });
  const reach = useLinkedThreadReach(
    root.environmentId,
    overview.rows.flatMap((row) => (row.subagent ? [row.subagent] : [])),
  );
  const read = useOpenLinkedThreadRead();
  const agents: Stop[] = [];
  for (const row of overview.rows) {
    const target = row.subagent
      ? subagentThreadTarget(row.subagent, root.environmentId, reach.ownConnection, reach.isLinked)
      : row.childThreadId
        ? { environmentId: root.environmentId, threadId: row.childThreadId }
        : null;
    if (!target) continue;
    const title =
      row.childShell?.title ||
      row.subagent?.title ||
      row.subagent?.remoteChild?.title ||
      "Agent chat";
    agents.push({
      key: row.key,
      label: row.depth > 0 ? "Child agent" : "Subagent",
      title,
      status:
        row.status === "failed"
          ? "Failed"
          : row.status === "waiting"
            ? "Waiting"
            : row.active
              ? "Live"
              : row.status === "completed"
                ? "Done"
                : "Idle",
      live: row.active,
      open: () => {
        if (target.linked) {
          onClose?.();
          read(target, target.linked, title, { source: root });
        } else onOpen(target);
      },
    });
  }
  return <Branches stops={[lead, ...agents, ...rest]} preview={!!preview} />;
}

/** The Astra design's graph: one line of cards from the current turn through its agents to what it depends on. */
export function AstraMobileAgentGraph(props: GraphProps) {
  const { task, environmentId, index, onOpen, onPick } = props;
  const turns = [...orderedTurns(task)].reverse();
  const active = task.activeAgent ?? activeTurn(task);
  const current = active ?? turns.find((turn) => turn.state !== "queued");
  const waiting = task.state === "waiting_release" && !!task.waitOnTasks?.length;
  const node = index?.tasks.get(task.id);
  const threadId = node?.execution?.threadId ?? node?.threadId;
  const root = current?.threadId
    ? { environmentId: current.environmentId ?? environmentId, threadId: current.threadId }
    : threadId && (!current || task.state === "running" || task.state === "waiting_human")
      ? {
          environmentId: node?.execution?.environmentId ?? node?.environmentId ?? environmentId,
          threadId,
        }
      : null;
  const jump = (ref: ScopedThreadRef, bookmark?: string | null) => {
    if (bookmark) requestThreadMessageJump(scopedThreadKey(ref), MessageId.make(bookmark));
    onOpen(ref);
  };
  const lead: Stop = {
    key: "current",
    label: current ? `Turn ${current.turnSeq}` : "Task",
    title:
      task.state === "waiting_release"
        ? waitLabel(task)
        : current
          ? astraTurnActivity[current.role]
          : task.title,
    status: waiting
      ? "Waiting"
      : task.state === "running"
        ? "Live"
        : task.state
          ? taskStateName[task.state]
          : "Open",
    live: task.state === "running",
    open: root
      ? () => jump(root, current?.threadBookmarkMsgId)
      : onPick
        ? () => onPick(task.id)
        : null,
  };
  const rest: Stop[] = [];
  const deps = new Set([...(task.waitOnTasks ?? []), ...(node?.blockedBy ?? [])]);
  const children = new Set<string>();
  for (const edge of index?.incoming.get(task.id) ?? []) {
    if (edge.kind === "blocks") deps.add(edge.from);
    if (edge.kind === "parent") children.add(edge.from);
  }
  for (const sibling of index?.tasks.values() ?? [])
    if (sibling.parentId === task.id) children.add(sibling.id);
  for (const id of new Set([...deps, ...children])) {
    const other = index?.tasks.get(id);
    rest.push({
      key: "task-" + id,
      label: deps.has(id) ? "Dependency" : "Subtask",
      title: other ? landmark(other) : "Open related task",
      status: other?.state ? taskStateName[other.state] : "Open",
      live: other?.state === "running",
      open: onPick ? () => onPick(id) : null,
    });
  }
  for (const turn of turns) {
    if (turn.turnSeq === current?.turnSeq) continue;
    const target = turnDestination(turn, environmentId);
    rest.push({
      key: turn.id,
      label: `Turn ${turn.turnSeq}`,
      title: astraTurnActivity[turn.role],
      detail: turn.brief,
      status: turn.ending
        ? turnEndingName[turn.ending]
        : turn.state === "queued"
          ? "Queued"
          : "Ended",
      open: target ? () => jump(target.ref, target.bookmark) : null,
    });
  }
  if (root) return <Family {...props} root={root} lead={lead} rest={rest} />;
  if (!current && !rest.length && task.state !== "running") return null;
  return <Branches stops={[lead, ...rest]} preview={!!props.preview} />;
}
