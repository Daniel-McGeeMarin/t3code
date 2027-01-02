// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { LegendList } from "@legendapp/list/react-native";
import { focusRowKey, rosterHasOpenSlot, type FocusRow } from "@t3tools/client-runtime/state/focus";
import { landmark, type GraphIndex, type Task } from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { useWarmLineupThreads } from "../../state/threadPrefetch";
import { cn } from "../../lib/cn";
import { factoryHistoryLabels as labels } from "./factoryHistory";
import {
  LineupHistoryEntry,
  ShelfNote,
  ShelfSearch,
  useLineupHistory,
  type LineupHistoryState,
} from "./FactoryHistoryShelves";
import { panelRow } from "./FactoryPageTabs";
import { tapChat } from "./factoryRun";
import { ReopenLineupTurn } from "./FactoryTurns";
import {
  EmptySlot,
  LineupControls,
  LineupSlot,
  useDeadlineEpoch,
  type LineupMember,
} from "./TaskGraphTimeline";
import { useTaskChat, warmTaskPress, type GraphActions } from "./taskGraphActions";

const QUEUE_ROWS = 4;

function Heading({ title, count }: { title: string; count: number }) {
  return (
    <View className="min-h-[44px] flex-row items-center gap-2 pt-3">
      <Text accessibilityRole="header" className="shrink text-lg font-t3-bold">
        {title}
      </Text>
      <Text className="font-mono text-xs tabular-nums text-foreground-muted">{count}</Text>
    </View>
  );
}

/** What would take the next free slot, and the button that gives it one now. */
function QueueRow({
  item,
  actions,
  index,
}: {
  item: FocusRow;
  actions: GraphActions;
  index: GraphIndex;
}) {
  const { environmentId, lineup } = actions;
  const title = item.kind === "thread" ? item.thread.title : landmark(item);
  const node: Task | undefined = item.kind === "task" ? index.tasks.get(item.nodeId) : undefined;
  const chat: ScopedThreadRef | null =
    item.kind === "thread"
      ? { environmentId: item.thread.environmentId, threadId: item.thread.id }
      : node
        ? tapChat(node, index, environmentId)
        : null;
  return (
    <View className="flex-row items-center gap-2 py-1 pr-2 pl-3.5">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={item.queuePinned ? `${title}, pinned next` : title}
        className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 active:opacity-60"
        {...(item.kind === "task" ? warmTaskPress(environmentId, item.nodeId, chat) : {})}
        onPress={() => {
          if (chat) actions.open(chat);
          else if (item.kind === "task") actions.pick(item.nodeId);
        }}
      >
        {item.queuePinned ? (
          <SymbolView name="pin" size={12} tintColorClassName="accent-primary" />
        ) : null}
        <Text numberOfLines={2} className="min-w-0 flex-1 text-sm font-t3-medium">
          {title}
        </Text>
      </Pressable>
      {!actions.readOnly && !(item.kind === "task" && item.parked) ? (
        <Button
          size="compact"
          label="+ Lineup"
          accessibilityLabel={`Add ${title} to lineup`}
          disabled={!rosterHasOpenSlot(lineup.roster)}
          onPress={() => lineup.add(item.rosterKey)}
        />
      ) : null}
    </View>
  );
}

type Row = { readonly key: string } & (
  | { readonly kind: "lineup" }
  | { readonly kind: "slot"; readonly member: LineupMember; readonly at: number }
  | { readonly kind: "empty"; readonly at: number }
  | { readonly kind: "queue-head"; readonly count: number }
  | {
      readonly kind: "queue";
      readonly item: FocusRow;
      readonly at: number;
      readonly count: number;
    }
  | { readonly kind: "queue-more"; readonly hidden: number }
  | { readonly kind: "history-head"; readonly count: number }
  | { readonly kind: "search" }
  | { readonly kind: "note"; readonly text: string }
  | {
      readonly kind: "history";
      readonly entry: LineupHistoryState["shown"][number];
      readonly at: number;
      readonly count: number;
    }
);

/** The lineup, what would take its next slot, and everything that has left it, in one list. */
export function FactoryLineupView({
  index,
  actions,
  refreshing,
  onRefresh,
}: {
  index: GraphIndex;
  actions: GraphActions;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { lineup, environmentId, readOnly } = actions;
  const { members, roster } = lineup;
  const insets = useSafeAreaInsets();
  const chat = useTaskChat(actions);
  const epoch = useDeadlineEpoch(index);
  const [moreQueue, setMoreQueue] = useState(false);
  const left = lineup.history.filter((item) => item.factoryEnvironmentId === environmentId);
  const history = useLineupHistory({
    rows: left,
    onReadd: (item) =>
      lineup.readd(item.nodeId, {
        revision: item.revision,
        state: item.state,
        environmentId: item.factoryEnvironmentId,
      }),
  });
  useWarmLineupThreads(
    members.flatMap(({ key, row }) => {
      if (row?.kind === "thread")
        return [{ environmentId: row.thread.environmentId, threadId: row.thread.id }];
      const task = key.startsWith("node:") ? index.tasks.get(key.slice(5)) : undefined;
      const ref = task && tapChat(task, index, environmentId);
      return ref ? [ref] : [];
    }),
  );
  const queue = lineup.queue.filter(
    (item) => item.kind === "thread" || item.environmentId === environmentId,
  );
  const queued = moreQueue ? queue : queue.slice(0, QUEUE_ROWS);
  const slots = members.length + roster.emptySlots;
  const rows: readonly Row[] = [
    { kind: "lineup", key: "lineup" },
    ...members.map((member, at): Row => ({ kind: "slot", key: `slot:${member.key}`, member, at })),
    ...Array.from({ length: roster.emptySlots }, (_, slot): Row => ({
      kind: "empty",
      key: `empty:${slot}`,
      at: members.length + slot,
    })),
    ...(queue.length
      ? [{ kind: "queue-head" as const, key: "queue-head", count: queue.length }]
      : []),
    ...queued.map((item, at): Row => ({
      kind: "queue",
      key: `queue:${focusRowKey(item)}`,
      item,
      at,
      count: queued.length,
    })),
    ...(queue.length > QUEUE_ROWS
      ? [{ kind: "queue-more" as const, key: "queue-more", hidden: queue.length - QUEUE_ROWS }]
      : []),
    { kind: "history-head", key: "history-head", count: left.length },
    ...(left.length ? [{ kind: "search" as const, key: "history-search" }] : []),
    ...(history.shown.length
      ? []
      : [
          {
            kind: "note" as const,
            key: "history-note",
            text: left.length ? labels.noTasksMatch : labels.lineupHistoryEmpty,
          },
        ]),
    ...history.shown.map((entry, at): Row => ({
      kind: "history",
      key: `${entry.row.factoryEnvironmentId}:${entry.row.nodeId}`,
      entry,
      at,
      count: history.shown.length,
    })),
  ];
  return (
    // oxlint-disable-next-line t3code/require-registered-list-scroll -- It stays mounted behind the other Factory pages, and a registered view there would hold the header from the one on screen.
    <LegendList
      data={rows}
      // Rows redraw only for their item or this: everything a row reads beyond its own task.
      extraData={{ actions, index, epoch, history, moreQueue, slots }}
      keyExtractor={(row) => row.key}
      getItemType={(row) => row.kind}
      estimatedItemSize={56}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={{
        paddingTop: 12,
        paddingHorizontal: 12,
        paddingBottom: insets.bottom + 24,
      }}
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      renderItem={({ item }) => {
        switch (item.kind) {
          case "lineup":
            return (
              <View className={cn(panelRow(0, slots + 1), "flex-row items-center pr-1 pl-3.5")}>
                <Text
                  accessibilityRole="header"
                  className="min-h-[44px] min-w-0 flex-1 py-3 text-sm font-t3-bold text-foreground"
                >
                  Lineup
                </Text>
                <LineupControls actions={actions} />
              </View>
            );
          case "slot":
            return (
              <View className={panelRow(item.at + 1, slots + 1)}>
                <LineupSlot
                  member={item.member}
                  at={item.at}
                  actions={actions}
                  index={index}
                  epoch={epoch}
                  onChat={(task) => void chat(task)}
                />
              </View>
            );
          case "empty":
            return (
              <View className={panelRow(item.at + 1, slots + 1)}>
                <EmptySlot at={item.at} readOnly={readOnly} />
              </View>
            );
          case "queue-head":
            return (
              <View>
                <Heading title="Next in lineup" count={item.count} />
                <Text className="pb-2 text-xs text-foreground-muted">
                  Pinned first, then ranked automatically. Adding a task keeps its owner.
                </Text>
              </View>
            );
          case "queue":
            return (
              <View className={panelRow(item.at, item.count)}>
                <QueueRow item={item.item} actions={actions} index={index} />
              </View>
            );
          case "queue-more":
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: moreQueue }}
                onPress={() => setMoreQueue(!moreQueue)}
                className="min-h-[44px] items-center justify-center active:opacity-60"
              >
                <Text className="text-[13px] font-t3-medium text-foreground-muted">
                  {moreQueue ? "Show fewer" : `Show ${item.hidden} more`}
                </Text>
              </Pressable>
            );
          case "history-head":
            return <Heading title="Lineup history" count={item.count} />;
          case "search":
            return (
              <View className="-mx-3 pb-2">
                <ShelfSearch
                  pane="sidebar"
                  label={labels.searchLineupHistory}
                  value={history.text}
                  onChangeText={history.setText}
                />
              </View>
            );
          case "note":
            return (
              <View className="-mx-3">
                <ShelfNote pane="sidebar">{item.text}</ShelfNote>
              </View>
            );
          case "history":
            return (
              <View className={panelRow(item.at, item.count)}>
                <LineupHistoryEntry
                  spelledOut
                  pane="sidebar"
                  entry={item.entry}
                  history={history}
                  fallbackEnvironmentId={environmentId}
                  onOpenThread={(ref) =>
                    actions.open({
                      environmentId: EnvironmentId.make(ref.environmentId),
                      threadId: ThreadId.make(ref.threadId),
                    })
                  }
                  onOpenTask={actions.pick}
                  canOperate={() => !readOnly}
                  renderReopen={(row) =>
                    readOnly ? null : (
                      <ReopenLineupTurn
                        compact
                        task={{ id: row.nodeId, title: row.title }}
                        environmentId={environmentId}
                        busy={actions.disabled}
                        submit={async (input) => {
                          if (!(await actions.submit(input))) return false;
                          actions.pick(row.nodeId);
                          return true;
                        }}
                      />
                    )
                  }
                />
              </View>
            );
        }
      }}
    />
  );
}
