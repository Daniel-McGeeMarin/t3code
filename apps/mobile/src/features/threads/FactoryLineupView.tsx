// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { focusRowKey, rosterHasOpenSlot } from "@t3tools/client-runtime/state/focus";
import { landmark, type GraphIndex } from "@t3tools/client-runtime/state/task-graph";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { LineupHistoryList } from "./FactoryHistoryShelves";
import { factoryPanel } from "./factoryLook";
import { tapChat } from "./factoryRun";
import { ReopenLineupTurn } from "./FactoryTurns";
import { LineupStrip } from "./TaskGraphTimeline";
import { useTaskChat, type GraphActions } from "./taskGraphActions";

function Heading({ title, count }: { title: string; count: number }) {
  return (
    <View className="min-h-[44px] flex-row items-center gap-2">
      <Text accessibilityRole="header" className="shrink text-lg font-t3-bold">
        {title}
      </Text>
      <Text className="font-mono text-xs tabular-nums text-foreground-muted">{count}</Text>
    </View>
  );
}
function Link({ label, onPress }: { label: string; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1 active:opacity-60"
    >
      <Text className="text-[13px] font-t3-medium text-foreground-muted">{label}</Text>
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}
function NextInLineup({ actions, index }: { actions: GraphActions; index: GraphIndex }) {
  const { lineup, environmentId } = actions;
  const [more, setMore] = useState(false);
  const queue = lineup.queue.filter(
    (item) => item.kind === "thread" || item.environmentId === environmentId,
  );
  if (!queue.length) return null;
  const openTask = (id: string) => {
    const node = index.tasks.get(id);
    const chat = node && tapChat(node, index, environmentId);
    if (chat) actions.open(chat);
    else actions.pick(id);
  };
  return (
    <View>
      <Heading title="Next in lineup" count={queue.length} />
      <Text className="pb-2 text-xs text-foreground-muted">
        Pinned first, then ranked automatically. Adding a task keeps its owner.
      </Text>
      <View className={factoryPanel}>
        {(more ? queue : queue.slice(0, 4)).map((item, at) => {
          const title = item.kind === "thread" ? item.thread.title : landmark(item);
          return (
            <View
              key={focusRowKey(item)}
              className={cn(
                "flex-row items-center gap-2 py-1 pr-2 pl-3.5",
                at > 0 && "border-t border-border",
              )}
            >
              <Pressable
                accessibilityRole="button"
                className="min-h-[44px] min-w-0 flex-1 justify-center active:opacity-60"
                onPress={() =>
                  item.kind === "task"
                    ? openTask(item.nodeId)
                    : actions.open({
                        environmentId: item.thread.environmentId,
                        threadId: item.thread.id,
                      })
                }
              >
                <Text numberOfLines={2} className="text-sm font-t3-medium">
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
        })}
      </View>
      {queue.length > 4 ? (
        <Link
          label={more ? "Show fewer" : `Show ${queue.length - 4} more`}
          onPress={() => setMore(!more)}
        />
      ) : null}
    </View>
  );
}

/** The lineup, what would take its next slot, and everything that has left it, with the way back in. */
export function FactoryLineupView({
  index,
  actions,
}: {
  index: GraphIndex;
  actions: GraphActions;
}) {
  const { lineup, environmentId } = actions;
  const rows = lineup.history.filter((item) => item.factoryEnvironmentId === environmentId);
  const chat = useTaskChat(actions);
  const nowMs = useNowMinuteMs();
  return (
    <View className="gap-3 px-3">
      <LineupStrip
        startsOpen
        actions={actions}
        index={index}
        nowMs={nowMs}
        onChat={(task) => void chat(task)}
      />
      <NextInLineup actions={actions} index={index} />
      <View>
        <Heading title="Lineup history" count={rows.length} />
        <View className={cn(factoryPanel, "py-1")}>
          <LineupHistoryList
            spelledOut
            pane="sidebar"
            rows={rows}
            fallbackEnvironmentId={environmentId}
            onOpenThread={(ref) =>
              actions.open({
                environmentId: EnvironmentId.make(ref.environmentId),
                threadId: ThreadId.make(ref.threadId),
              })
            }
            onOpenTask={actions.pick}
            canOperate={() => !actions.readOnly}
            onReadd={(item) =>
              lineup.readd(item.nodeId, {
                revision: item.revision,
                state: item.state,
                environmentId: item.factoryEnvironmentId,
              })
            }
            renderReopen={(item) =>
              actions.readOnly ? null : (
                <ReopenLineupTurn
                  compact
                  task={{ id: item.nodeId, title: item.title }}
                  environmentId={environmentId}
                  busy={actions.disabled}
                  submit={async (input) => {
                    if (!(await actions.submit(input))) return false;
                    actions.pick(item.nodeId);
                    return true;
                  }}
                />
              )
            }
          />
        </View>
      </View>
    </View>
  );
}
