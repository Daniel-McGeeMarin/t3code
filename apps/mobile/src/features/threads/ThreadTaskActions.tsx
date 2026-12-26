import { useAtomValue } from "@effect/atom-react";
import { threadActions, focusTime } from "@t3tools/client-runtime/state/focus";
import { TaskMarkdown } from "./TaskMarkdown";
import { useThreadDecision } from "./useThreadDecision";
import type { FocusItem } from "@t3tools/contracts/factory";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
import {
  getComposerDraftSnapshot,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";

/**
 * The bar above the composer. It appears only for a decision that waits on the user or for a
 * Customer Watch brief; the task's Factory link lives in the thread header.
 */
export function ThreadTaskActions({
  thread,
  canOperate,
  draftKey,
}: {
  thread: ScopedThreadRef;
  canOperate: boolean;
  /** The composer draft a plan or review answer takes as its note; null when the composer holds something else. */
  draftKey: string | null;
}) {
  const gt = useGT();
  const servers = useAtomValue(focusEnvironment.servers);
  const [selected, setSelected] = useState<string | null>(null);
  const { current, pages, index, incident, watch } = threadActions(servers, thread, selected);
  const brief = watch?.brief;
  if (!current && !brief) return null;
  return (
    <View className="items-start rounded-3xl bg-secondary/70 px-1">
      {watch && brief ? (
        <WatchBrief
          key={watch.generation}
          brief={brief}
          // A resolved incident keeps its brief one tap away, never open over the composer.
          initiallyOpen={
            (watch.verdict !== "resolved" && watch.verdict !== "false_alarm") ||
            watch.hotpatch?.active === true
          }
        />
      ) : null}
      {current ? (
        <Decision
          key={current.item.id + ":" + current.item.revision}
          item={current.item}
          incident={incident}
          enabled={canOperate && current.fresh}
          draftKey={draftKey}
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
      ) : null}
    </View>
  );
}

function WatchBrief({ brief, initiallyOpen }: { brief: string; initiallyOpen: boolean }) {
  const gt = useGT();
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <View className="self-stretch px-2">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="min-h-[44px] flex-row items-center gap-2"
      >
        <SymbolView
          name={open ? "chevron.down" : "chevron.right"}
          size={13}
          tintColorClassName="accent-foreground-muted"
        />
        <Text className="text-sm font-t3-medium text-foreground">{gt`War Room`}</Text>
      </Pressable>
      {open ? (
        <ScrollView className="max-h-40" nestedScrollEnabled>
          <TaskMarkdown text={brief} />
        </ScrollView>
      ) : null}
    </View>
  );
}

function Decision({
  item,
  incident,
  enabled,
  draftKey,
  next,
}: {
  item: FocusItem;
  incident: FocusItem | undefined;
  enabled: boolean;
  draftKey: string | null;
  next: ReactNode;
}) {
  const gt = useGT();
  const answer = useAtomCommand(focusEnvironment.answer, { reportFailure: false });
  const draftText = useComposerDraft(draftKey).text;
  const {
    title,
    description,
    options,
    plan,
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
  } = useThreadDecision(
    item,
    enabled,
    (input) => answer({ environmentId: item.environmentId, input }),
    draftKey === null
      ? undefined
      : {
          text: draftText,
          // Only the exact text that was sent goes, so anything typed while it was sending stays.
          onSubmitted: (submitted) => {
            if (getComposerDraftSnapshot(draftKey).text === submitted) {
              setComposerDraftText(draftKey, "");
            }
          },
        },
  );
  if (state === "saved") return null;
  // Several answers share one row of their own. Each gives up width in step, and its label
  // shrinks to fit before it would clip, so a narrow phone still shows every label whole.
  const stacked = quickActions.length > 1;
  const actions = quickActions.map(({ option, label }) => {
    const primary = option.recommended || plan;
    return (
      <Pressable
        key={option.id}
        accessibilityRole="button"
        accessibilityLabel={label}
        disabled={disabled}
        accessibilityState={{ disabled }}
        className={cn(
          "min-h-[44px] min-w-[44px] justify-center rounded-full active:opacity-60 disabled:opacity-50",
          stacked ? "shrink grow px-2" : plan ? "px-3.5" : "max-w-[40%] shrink px-2.5",
          primary ? "bg-primary" : "bg-card",
        )}
        onPress={() => void choose(option)}
      >
        <Text
          {...(stacked
            ? { numberOfLines: 1, adjustsFontSizeToFit: true, minimumFontScale: 0.8 }
            : plan
              ? {}
              : { numberOfLines: 2 })}
          className={cn(
            "text-center text-[13px] font-t3-medium",
            primary ? "text-primary-foreground" : "text-foreground",
          )}
        >
          {label}
        </Text>
      </Pressable>
    );
  });
  return (
    <>
      <View className="min-h-[44px] flex-row items-center gap-1 self-stretch">
        {plan ? (
          <Text
            numberOfLines={1}
            className="min-w-0 flex-1 px-2.5 text-sm font-t3-medium text-foreground"
          >
            {title}
          </Text>
        ) : (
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
        )}
        {next}
        {stacked ? null : actions}
      </View>
      {stacked ? <View className="flex-row gap-1 self-stretch px-1 pb-1">{actions}</View> : null}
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
              {description ? (
                <Text className="text-[13px] leading-[18px] text-foreground-muted">
                  {description}
                </Text>
              ) : null}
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
          ) : plan ? null : (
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
