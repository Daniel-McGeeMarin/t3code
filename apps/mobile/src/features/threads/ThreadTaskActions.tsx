import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { threadActions, focusTime } from "@t3tools/client-runtime/state/focus";
import { TaskMarkdown } from "./TaskMarkdown";
import { useThreadDecision } from "./useThreadDecision";
import type { FocusItem, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { focusEnvironment } from "../../state/focus";
import { useAtomCommand } from "../../state/use-atom-command";

export function ThreadTaskActions({
  thread,
  canOperate,
}: {
  thread: ScopedThreadRef;
  canOperate: boolean;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const servers = useAtomValue(focusEnvironment.servers);
  const [selected, setSelected] = useState<string | null>(null);
  const { task, current, pages, index, incident, watch } = threadActions(servers, thread, selected);
  const [showBrief, setShowBrief] = useState(true);
  if (!task && !current && !watch?.brief) return null;
  const graph = task ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Open in Graph`}
      className="min-h-[44px] min-w-[44px] max-w-full flex-row items-center justify-center gap-1.5 rounded-full px-2.5 active:bg-card"
      onPress={() =>
        navigation.navigate("TaskGraph", {
          environmentId: thread.environmentId,
          nodeId: task.nodeId,
        })
      }
    >
      <SymbolView name="arrow.triangle.branch" size={18} tintColorClassName="accent-primary" />
      {!current ? (
        <Text className="shrink text-sm font-t3-medium text-primary-text">{gt`Open in Graph`}</Text>
      ) : null}
    </Pressable>
  ) : null;
  return (
    <View className="items-start rounded-3xl bg-secondary/70 px-1">
      {watch?.brief ? (
        <View className="self-stretch px-2">
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showBrief }}
            onPress={() => setShowBrief(!showBrief)}
            className="min-h-[44px] flex-row items-center gap-2"
          >
            <SymbolView
              name={showBrief ? "chevron.down" : "chevron.right"}
              size={13}
              tintColorClassName="accent-foreground-muted"
            />
            <Text className="text-sm font-t3-medium text-foreground">{gt`Customer Watch`}</Text>
          </Pressable>
          {showBrief ? (
            <ScrollView className="max-h-40" nestedScrollEnabled>
              <TaskMarkdown text={watch.brief} />
            </ScrollView>
          ) : null}
        </View>
      ) : null}
      {current ? (
        <Decision
          key={current.item.id + ":" + current.item.revision}
          item={current.item}
          incident={incident}
          enabled={canOperate && current.fresh}
          graph={graph}
          next={
            pages.length > 1 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Next request (${{ page: index + 1 }}/${{ total: pages.length }})`}
                className="min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-0.5 px-1.5 active:opacity-60"
                onPress={() => setSelected(pages[(index + 1) % pages.length]!.item.id)}
              >
                <Text className="text-xs text-foreground-muted">
                  {index + 1}/{pages.length}
                </Text>
                <SymbolView
                  name="chevron.right"
                  size={12}
                  tintColorClassName="accent-foreground-muted"
                />
              </Pressable>
            ) : null
          }
        />
      ) : (
        graph
      )}
    </View>
  );
}

function Decision({
  item,
  incident,
  enabled,
  graph,
  next,
}: {
  item: FocusItem;
  incident: FocusItem | undefined;
  enabled: boolean;
  graph: ReactNode;
  next: ReactNode;
}) {
  const gt = useGT();
  const answer = useAtomCommand(focusEnvironment.answer, { reportFailure: false });
  const {
    title,
    description,
    options,
    expanded,
    toggle,
    quickActions,
    choice,
    reason,
    setReason,
    state,
    disabled,
    error,
    choose,
    confirm,
    cancel,
  } = useThreadDecision(item, enabled, (input) =>
    answer({ environmentId: item.environmentId, input }),
  );
  if (state === "saved") return graph;
  return (
    <>
      <View className="min-h-[44px] flex-row items-center gap-1 self-stretch">
        {graph}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={title}
          accessibilityState={{ expanded }}
          className="min-h-[44px] min-w-[44px] flex-1 flex-row items-center justify-center gap-1 active:opacity-60"
          onPress={toggle}
        >
          <Text
            numberOfLines={expanded ? 2 : 1}
            className="min-w-0 shrink text-sm font-t3-medium text-foreground"
          >
            {title}
          </Text>
          <View className="size-7 items-center justify-center rounded-full bg-card">
            <SymbolView
              name={expanded ? "chevron.down" : "chevron.up"}
              size={16}
              tintColorClassName="accent-foreground"
            />
          </View>
        </Pressable>
        {quickActions.map(({ option, label }) => (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            disabled={disabled}
            accessibilityState={{ disabled }}
            className={cn(
              "min-h-[44px] min-w-[44px] max-w-[40%] shrink justify-center rounded-full px-2.5 active:opacity-60 disabled:opacity-50",
              option.recommended ? "bg-primary" : "bg-card",
            )}
            onPress={() => void choose(option)}
          >
            <Text
              numberOfLines={2}
              className={cn(
                "text-center text-[13px] font-t3-medium",
                option.recommended ? "text-primary-foreground" : "text-foreground",
              )}
            >
              {label}
            </Text>
          </Pressable>
        ))}
        {next}
      </View>
      {expanded ? (
        <Animated.View entering={FadeIn.duration(140)} className="gap-2 self-stretch px-2 pb-2">
          {/* Only the reading scrolls, so the answers stay under the thumb. */}
          <ScrollView className="max-h-36" nestedScrollEnabled keyboardShouldPersistTaps="handled">
            <View className="gap-1.5">
              {incident && incident !== item ? (
                <Text className="text-xs text-foreground-muted">{incident.recommendation}</Text>
              ) : null}
              {item.deadlineAt ? (
                <Text className="text-xs text-foreground-muted">
                  {focusTime(item.deadlineAt, true)}
                </Text>
              ) : null}
              <Text className="text-[13px] leading-[18px] text-foreground-muted">
                {description}
              </Text>
              {item.kind !== "review_budget" && item.consequenceOfDelay ? (
                <View className="gap-0.5">
                  <Text className="text-xs font-t3-medium text-foreground">{gt`If this waits`}</Text>
                  <Text className="text-xs text-foreground-muted">{item.consequenceOfDelay}</Text>
                </View>
              ) : null}
            </View>
          </ScrollView>
          {choice ? (
            <>
              <AppTextInput
                className="min-h-[44px] max-h-24 rounded-xl border border-border px-3 py-2 text-sm text-foreground"
                multiline
                accessibilityLabel={gt`Reason for choosing ${{ choice: choice.label }}`}
                editable={!disabled}
                placeholder={gt`Reason for choosing ${{ choice: choice.label }}`}
                value={reason}
                onChangeText={setReason}
              />
              <View className="flex-row gap-2">
                <View className="min-w-0 flex-1">
                  <Button
                    label={gt`Cancel`}
                    tone="text"
                    fullWidth
                    disabled={state === "saving"}
                    onPress={cancel}
                  />
                </View>
                <View className="min-w-0 flex-1">
                  <Button
                    label={gt`Confirm`}
                    tone="primary"
                    fullWidth
                    disabled={disabled || !reason.trim()}
                    onPress={() => void confirm()}
                  />
                </View>
              </View>
            </>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {options.map((option) => (
                <View key={option.id} className="min-w-[40%] flex-1">
                  <Button
                    label={option.label}
                    tone={option.recommended ? "primary" : "secondary"}
                    fullWidth
                    disabled={disabled}
                    onPress={() => void choose(option)}
                  />
                </View>
              ))}
            </View>
          )}
          {error ? <Text className="text-xs text-danger-foreground">{error}</Text> : null}
        </Animated.View>
      ) : null}
    </>
  );
}
