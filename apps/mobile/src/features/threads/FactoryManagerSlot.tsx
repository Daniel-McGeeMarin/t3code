import { resolveThreadWorkingStartedAt } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Pressable, Text, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { cn } from "../../lib/cn";
import { scopedThreadKey } from "../../lib/scopedEntities";
import type { OpenThread } from "../home/HostPressurePill";
import { ThreadRowStatus, threadRowStatusLabel } from "./thread-list-v2-items";
import { selectedThreadRowColors } from "./thread-list-v2-row-appearance";
import { resolveThreadListV2RowStatus, threadHasUnseenCompletion } from "./threadListV2";
import { useFactoryManager } from "./useFactoryManager";

/**
 * The Factory Manager slot above the lineup: one normal chat, or a card that starts one. Removing
 * the chat empties the slot and returns the chat to Chats; it is never deleted from here.
 */
export function FactoryManagerSlot(props: {
  /** The server the list is filtered to, used until the Factory's own server is known. */
  readonly environmentId: EnvironmentId | null;
  readonly selectedThreadKey: string | null;
  readonly pane: "screen" | "sidebar";
  readonly onOpen: OpenThread;
  readonly canOperate: (id: EnvironmentId) => boolean;
}) {
  const gt = useGT();
  const manager = useFactoryManager(props.environmentId);
  const sidebar = props.pane === "sidebar";
  const muted = sidebar ? "text-drawer-foreground-muted" : "text-foreground-muted";
  const mutedTint = sidebar ? "accent-drawer-foreground-muted" : "accent-foreground-muted";
  const label = gt`Factory Manager`;
  const canWrite = manager.environmentId !== null && props.canOperate(manager.environmentId);
  const remove = (hint: string) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Remove from Factory Manager`}
      accessibilityHint={hint}
      accessibilityState={{ disabled: !canWrite }}
      disabled={!canWrite}
      className={cn(
        "min-h-[44px] w-9 items-center justify-center active:opacity-60",
        !canWrite && "opacity-35",
      )}
      onPress={manager.clearFactoryManager}
    >
      <SymbolView name="xmark" size={13} tintColorClassName={mutedTint} />
    </Pressable>
  );

  if (manager.slot.state === "empty") {
    const disabled = !canWrite || manager.busy;
    return (
      <View className={sidebar ? "px-3" : "px-5"}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`New Factory Manager chat`}
          accessibilityState={{ disabled, busy: manager.busy }}
          disabled={disabled}
          className={cn(
            "my-1 min-h-[44px] flex-row items-center gap-2 rounded-xl border border-dashed border-border px-3 active:opacity-60",
            disabled && "opacity-60",
          )}
          onPress={() => void manager.createAndSlotFactoryManager(props.onOpen)}
        >
          <SymbolView name="plus" size={14} tintColorClassName={mutedTint} />
          <Text numberOfLines={1} className={cn("min-w-0 flex-1 text-sm", muted)}>
            {label}
          </Text>
          <Text numberOfLines={1} className={cn("shrink-0 text-xs", muted)}>
            {manager.busy ? gt`Starting chat` : gt`New chat`}
          </Text>
        </Pressable>
      </View>
    );
  }

  if (manager.slot.state === "loading") {
    return (
      <View className={cn("flex-row items-center", sidebar ? "ps-3 pe-1.5" : "ps-5 pe-3.5")}>
        <View
          accessibilityLabel={gt`Loading the Factory Manager chat`}
          className="min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 px-3"
        >
          <SymbolView name="person.crop.circle" size={16} tintColorClassName={mutedTint} />
          <Text numberOfLines={1} className={cn("min-w-0 flex-1 text-sm", muted)}>
            {label}
          </Text>
        </View>
        {remove(label)}
      </View>
    );
  }

  const { thread } = manager.slot;
  const target = { environmentId: thread.environmentId, threadId: thread.id };
  const selected = scopedThreadKey(thread.environmentId, thread.id) === props.selectedThreadKey;
  const status = resolveThreadListV2RowStatus(thread);
  const statusLabel = threadRowStatusLabel(status, {
    goalActive: thread.goal?.status === "active",
    unread: status === "ready" && threadHasUnseenCompletion(thread),
  });
  // A chat still named after the slot would only repeat the caption under it.
  const captioned = thread.title.trim() !== label;
  return (
    <View className={cn("flex-row items-center", sidebar ? "ps-3 pe-1.5" : "ps-5 pe-3.5")}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={captioned ? gt`Factory Manager, ${{ title: thread.title }}` : label}
        accessibilityHint={gt`Opens the Factory Manager chat`}
        accessibilityState={{ selected }}
        className={cn(
          "my-1 min-h-[44px] min-w-0 flex-1 flex-row items-center gap-2 rounded-xl px-3 py-1.5 active:opacity-60",
          selected && "bg-thread-selected",
        )}
        onPress={() => props.onOpen(target)}
      >
        <SymbolView
          name="person.crop.circle"
          size={16}
          tintColorClassName={selected ? selectedThreadRowColors.iconTintClassName : mutedTint}
        />
        <View className="min-w-0 flex-1">
          <Text
            numberOfLines={1}
            className={cn(
              "text-sm font-t3-medium",
              selected
                ? selectedThreadRowColors.foregroundClassName
                : sidebar
                  ? "text-drawer-foreground"
                  : "text-foreground",
            )}
          >
            {thread.title}
          </Text>
          {captioned ? (
            <Text
              numberOfLines={1}
              className={cn(
                "text-xs",
                selected ? selectedThreadRowColors.mutedForegroundClassName : muted,
              )}
            >
              {label}
            </Text>
          ) : null}
        </View>
        {statusLabel ? (
          <ThreadRowStatus
            environmentId={thread.environmentId}
            selected={selected}
            value={{
              kind: "run",
              label: statusLabel,
              timerStartedAt:
                status === "preparing" || status === "working"
                  ? resolveThreadWorkingStartedAt(thread)
                  : status === "waiting"
                    ? (thread.latestRun?.completedAt ?? null)
                    : null,
            }}
          />
        ) : null}
      </Pressable>
      {remove(thread.title)}
    </View>
  );
}
