import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { threadActions, focusTime } from "@t3tools/client-runtime/state/focus";
import { useThreadDecision } from "./useThreadDecision";
import type { FocusItem, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";
import Animated, { FadeIn } from "react-native-reanimated";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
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
  const { task, current, pages, index, incident } = threadActions(servers, thread, selected);
  if (!task && !current) return null;
  const graph = task ? (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={gt`Open in Graph`}
      className="h-9 flex-row items-center gap-1.5 px-2 active:opacity-60"
      hitSlop={4}
      onPress={() =>
        navigation.navigate("TaskGraph", {
          environmentId: thread.environmentId,
          nodeId: task.nodeId,
        })
      }
    >
      <SymbolView name="arrow.triangle.branch" size={16} tintColorClassName="accent-primary" />
      {!current ? (
        <Text className="text-xs font-t3-medium text-primary-text">{gt`Open in Graph`}</Text>
      ) : null}
    </Pressable>
  ) : null;
  return (
    <View className="rounded-2xl bg-secondary/70 px-1">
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
                className="h-9 flex-row items-center px-1 active:opacity-60"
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
  return (
    <>
      <View className="min-h-9 flex-row items-center gap-1">
        {graph}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={item.title}
          accessibilityState={{ expanded }}
          className="min-h-9 min-w-0 flex-1 flex-row items-center gap-1 px-1 active:opacity-60"
          onPress={toggle}
        >
          <Text
            numberOfLines={expanded ? 2 : 1}
            className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
          >
            {expanded ? item.title : title}
          </Text>
          <SymbolView
            name={expanded ? "chevron.down" : "chevron.up"}
            size={14}
            tintColorClassName="accent-foreground-muted"
          />
        </Pressable>
        {quickActions.map(({ option, label }) => (
          <Pressable
            key={option.id}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            disabled={disabled}
            accessibilityState={{ disabled }}
            hitSlop={4}
            className={
              option.recommended
                ? "h-7 max-w-[40%] justify-center rounded-full bg-primary px-2.5 active:opacity-60 disabled:opacity-50"
                : "h-7 max-w-[40%] justify-center rounded-full bg-card px-2.5 active:opacity-60 disabled:opacity-50"
            }
            onPress={() => void choose(option)}
          >
            <Text
              numberOfLines={1}
              className={
                option.recommended
                  ? "text-xs font-t3-medium text-primary-foreground"
                  : "text-xs font-t3-medium text-foreground"
              }
            >
              {label}
            </Text>
          </Pressable>
        ))}
        {next}
      </View>
      {expanded ? (
        <Animated.View entering={FadeIn.duration(140)}>
          <ScrollView className="max-h-56" nestedScrollEnabled keyboardShouldPersistTaps="handled">
            <View className="gap-2 px-2 pb-2">
              {incident && incident !== item ? (
                <Text className="text-xs text-foreground-muted">{incident.recommendation}</Text>
              ) : null}
              {item.deadlineAt ? (
                <Text className="text-xs text-foreground-muted">
                  {focusTime(item.deadlineAt, true)}
                </Text>
              ) : null}
              <Text className="text-xs text-foreground-muted">
                {item.kind === "review_budget"
                  ? gt`Review limit reached. Snoozing parks this chat for 24 hours. One extra review applies only here.`
                  : item.recommendation}
              </Text>
              {item.consequenceOfDelay ? (
                <View className="gap-0.5">
                  <Text className="text-xs font-t3-medium text-foreground">{gt`If this waits`}</Text>
                  <Text className="text-xs text-foreground-muted">{item.consequenceOfDelay}</Text>
                </View>
              ) : null}
              {state === "saved" ? (
                <Text className="text-xs text-foreground">{gt`Response saved`}</Text>
              ) : choice ? (
                <>
                  <AppTextInput
                    className="rounded-lg border border-border p-2 text-sm text-foreground"
                    multiline
                    placeholder={gt`Reason for choosing ${{ choice: choice.label }}`}
                    value={reason}
                    onChangeText={setReason}
                  />
                  <View className="flex-row flex-wrap gap-2">
                    <Button label={gt`Cancel`} tone="text" size="compact" onPress={cancel} />
                    <Button
                      label={gt`Confirm`}
                      tone="primary"
                      size="compact"
                      disabled={disabled || !reason.trim()}
                      onPress={() => void confirm()}
                    />
                  </View>
                </>
              ) : (
                <View className="flex-row flex-wrap gap-1">
                  {item.options.map((option) => (
                    <Button
                      key={option.id}
                      label={option.label}
                      tone={option.recommended ? "primary" : "secondary"}
                      size="compact"
                      disabled={disabled}
                      onPress={() => void choose(option)}
                    />
                  ))}
                </View>
              )}
              {error ? <Text className="text-xs text-danger-foreground">{error}</Text> : null}
            </View>
          </ScrollView>
        </Animated.View>
      ) : null}
    </>
  );
}
