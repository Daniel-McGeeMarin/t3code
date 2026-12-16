import { focusRowLabel } from "@t3tools/client-runtime/state/focus";
import { workflowOneLine } from "@t3tools/client-runtime/workflows";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { TaskMarkdown } from "./TaskMarkdown";
import type { ThreadListV2FocusFooter } from "./threadListV2";

const footerAction =
  "min-h-[44px] min-w-[44px] flex-1 items-center justify-center rounded-full px-3 py-1 active:opacity-70";

export interface ThreadFocusFooterTone {
  readonly text: string;
  readonly muted: string;
  readonly icon: string;
  /** The row is selected, so status colors give way to the selection's own. */
  readonly selected: boolean;
}

/** The one-line read of a review: whether it is safe to close, and what came of it. */
export function useFocusBriefSummary(footer: ThreadListV2FocusFooter | undefined) {
  const gt = useGT();
  if (footer?.kind !== "brief") return null;
  const { overview, thread } = footer.row;
  const safe = overview?.safeToClose ?? null;
  return {
    safe,
    status: safe === null ? null : safe ? gt`Safe to close` : gt`Check risk`,
    outcome:
      workflowOneLine(overview?.verdict || overview?.whatChanged || overview?.goal || "") ||
      thread.title,
  };
}

/**
 * The foot of a Factory card: a review's overview with its approval, or the reason a chat waits.
 * It sits inside the card's own surface, so its buttons take their presses before the card does.
 */
export function ThreadFocusFooter(props: {
  readonly footer: ThreadListV2FocusFooter;
  readonly tone: ThreadFocusFooterTone;
  readonly className?: string | undefined;
  /** A receded row, or a server this client may not operate: read the overview, change nothing. */
  readonly readOnly: boolean;
  readonly approveLabel: string;
  readonly onApprove: () => void;
  readonly onOpen: () => void;
  readonly onSnooze: (until: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const { footer, tone, readOnly } = props;
  const summary = useFocusBriefSummary(footer);
  if (!summary)
    return (
      <View
        className={cn(
          "flex-row items-start gap-1.5 border-t border-border/50 py-2",
          props.className,
        )}
      >
        <View className="h-4 justify-center">
          <SymbolView name="clock" size={11} tintColorClassName={tone.icon} type="monochrome" />
        </View>
        <Text numberOfLines={2} className={cn("min-w-0 flex-1 text-xs leading-4", tone.muted)}>
          {focusRowLabel(footer.row, m)}
        </Text>
      </View>
    );
  const { overview, thread } = footer.row;
  return (
    <View className={cn("border-t border-border/50", props.className)}>
      <View className="flex-row items-center gap-1">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Overview`}
          accessibilityHint={gt`Details`}
          accessibilityState={{ expanded }}
          className="-ml-1 min-h-[44px] min-w-0 flex-1 flex-row items-center gap-1.5 rounded-lg py-1.5 pr-1 pl-1 active:opacity-60"
          onPress={() => setExpanded(!expanded)}
        >
          <SymbolView
            name={expanded ? "chevron.up" : "chevron.down"}
            size={12}
            tintColorClassName={tone.icon}
            type="monochrome"
          />
          <Text
            numberOfLines={expanded ? 1 : 2}
            className={cn("min-w-0 flex-1 text-xs leading-4", tone.text)}
          >
            {summary.status === null ? null : (
              <Text
                className={cn(
                  "text-xs leading-4 font-t3-medium",
                  tone.selected
                    ? tone.text
                    : summary.safe
                      ? "text-adaptive-emerald-700-300"
                      : "text-warning-foreground",
                )}
              >
                {summary.status}
                {" · "}
              </Text>
            )}
            {expanded ? gt`Overview` : summary.outcome}
          </Text>
        </Pressable>
        {expanded || readOnly ? null : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={props.approveLabel}
            className="-mr-1 min-h-[44px] max-w-[50%] shrink-0 justify-center pl-1 pr-1 active:opacity-70"
            onPress={props.onApprove}
          >
            <View className="rounded-full bg-primary px-3 py-1.5">
              <Text
                numberOfLines={1}
                className="text-center text-xs font-t3-medium text-primary-foreground"
              >
                {props.approveLabel}
              </Text>
            </View>
          </Pressable>
        )}
      </View>
      {expanded ? (
        <View className="gap-2 pt-1 pb-2">
          {/* The packet reads in decision order. The goal is context, so it closes the list. */}
          {[
            ...(overview?.verdict ? [[gt`Verdict`, overview.verdict, true] as const] : []),
            [gt`What changed`, overview?.whatChanged] as const,
            [gt`Verified`, overview?.verifiedStatus] as const,
            [gt`Sharpest risk`, overview?.sharpestRisk] as const,
            ...(overview?.decisionNeeded
              ? [[gt`Decision needed`, overview.decisionNeeded, true] as const]
              : []),
            [gt`Goal`, overview?.goal ?? thread.title] as const,
          ].map(([label, body, lead]) => (
            <View key={label}>
              <Text className={cn("text-xs font-t3-medium", lead ? tone.text : tone.muted)}>
                {label}
              </Text>
              <TaskMarkdown text={body || gt`Not reported`} />
            </View>
          ))}
          <View className="flex-row items-center gap-2 pt-1">
            {readOnly ? null : (
              <Pressable
                accessibilityRole="button"
                className={cn(footerAction, "bg-primary")}
                onPress={props.onApprove}
              >
                <Text className="text-center text-sm font-t3-medium text-primary-foreground">
                  {props.approveLabel}
                </Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              className={cn(footerAction, "bg-secondary")}
              onPress={props.onOpen}
            >
              <Text className="text-center text-sm font-t3-medium text-foreground">
                {gt`Open chat`}
              </Text>
            </Pressable>
            {readOnly ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Snooze for one hour`}
                className={cn(footerAction, "bg-secondary")}
                onPress={() => props.onSnooze(new Date(Date.now() + 3600000).toISOString())}
              >
                <Text className="text-center text-sm font-t3-medium text-foreground">
                  {gt`Snooze`}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      ) : null}
    </View>
  );
}
