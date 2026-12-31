// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  deliveryStageElapsed,
  type TurnChatInfo,
} from "@t3tools/client-runtime/state/factory-board";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useVisibleSecondClock } from "./use-visible-second-clock";

/** The War Room's four tones. Color never says a state alone: a word always sits beside it. */
export type FactoryTone = "live" | "attention" | "critical" | "neutral";

export const toneText: Record<FactoryTone, string> = {
  live: "text-adaptive-emerald-700-300",
  attention: "text-adaptive-amber-700-300",
  critical: "text-danger-foreground",
  neutral: "text-foreground-muted",
};
export const toneFill: Record<FactoryTone, string> = {
  live: "bg-adaptive-emerald-700-300",
  attention: "bg-adaptive-amber-700-300",
  critical: "bg-danger-foreground",
  neutral: "bg-foreground-muted/50",
};
export const toneBorder: Record<FactoryTone, string> = {
  live: "border-adaptive-emerald-700-300/45",
  attention: "border-adaptive-amber-700-300/45",
  critical: "border-danger-foreground/55",
  neutral: "border-border",
};
export const toneTint: Record<FactoryTone, string> = {
  live: "accent-adaptive-emerald-700-300",
  attention: "accent-adaptive-amber-700-300",
  critical: "accent-danger-foreground",
  neutral: "accent-foreground-muted",
};

/** One surface for every list and card on a Factory screen. */
export const factoryPanel = "overflow-hidden rounded-2xl border border-border bg-card";

export function ToneDot({ tone, className }: { tone: FactoryTone; className?: string }) {
  return <View className={cn("size-2 shrink-0 rounded-full", toneFill[tone], className)} />;
}

export function SectionHead({
  title,
  count,
  action,
}: {
  title: string;
  count?: number | undefined;
  action?: { readonly label: string; readonly onPress: () => void } | undefined;
}) {
  return (
    <View className="min-h-[44px] flex-row items-center gap-1.5 px-1">
      <Text accessibilityRole="header" className="text-[15px] font-t3-bold text-foreground">
        {title}
      </Text>
      {count === undefined ? null : (
        <Text className="text-[13px] tabular-nums text-foreground-muted">{count}</Text>
      )}
      {action ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${action.label}: ${title}`}
          className="ml-auto min-h-[44px] flex-row items-center gap-1 pl-4 active:opacity-60"
          onPress={action.onPress}
        >
          <Text className="text-[13px] font-t3-medium text-primary-text">{action.label}</Text>
          <SymbolView name="chevron.right" size={11} tintColorClassName="accent-primary-text" />
        </Pressable>
      ) : null}
    </View>
  );
}

/** The last row of a panel, which leads out of it. */
export function PanelLink({
  label,
  detail,
  icon,
  onPress,
}: {
  label: string;
  detail?: string | undefined;
  icon?: AppSymbolName;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={detail ? `${label}, ${detail}` : label}
      className="min-h-[44px] flex-row items-center gap-2 border-t border-border px-3.5 py-2 active:bg-secondary"
      onPress={onPress}
    >
      {icon ? <SymbolView name={icon} size={14} tintColorClassName="accent-primary-text" /> : null}
      <Text className="shrink-0 text-[13px] font-t3-medium text-primary-text">{label}</Text>
      <Text
        numberOfLines={1}
        className="min-w-0 flex-1 text-right text-xs tabular-nums text-foreground-muted"
      >
        {detail}
      </Text>
      <SymbolView name="chevron.right" size={11} tintColorClassName="accent-foreground-muted" />
    </Pressable>
  );
}

export function PanelNote({ children }: { children: ReactNode }) {
  return <Text className="px-3.5 py-3.5 text-[13px] text-foreground-muted">{children}</Text>;
}

/** Marks a review among the turns that did the work. */
export function ReviewBadge() {
  return (
    <Text className="shrink-0 overflow-hidden rounded-full bg-secondary px-2 py-0.5 text-[11px] font-t3-medium text-foreground-muted">
      Review
    </Text>
  );
}

/** Which work chat a turn ran in. Going back to an older chat stands out from opening a new one. */
export function ChatTag({ chat }: { chat: TurnChatInfo }) {
  const revived = chat.transition === "revived";
  return (
    <View className="shrink-0 flex-row items-center gap-1.5">
      <Text className="text-xs font-t3-medium tabular-nums text-foreground-muted">
        {chat.chatNumber === null ? chat.groupLabel : `Chat ${chat.chatNumber}`}
      </Text>
      {revived || chat.transition === "new" ? (
        <Text
          className={cn(
            "overflow-hidden rounded-full px-2 py-0.5 text-[11px] font-t3-medium",
            revived
              ? "bg-adaptive-indigo-600-300/15 text-adaptive-indigo-600-300"
              : "bg-secondary text-foreground",
          )}
        >
          {revived ? "Revived" : "New chat"}
        </Text>
      ) : null}
    </View>
  );
}

/** Reviews stay folded behind the work they checked until a person asks for them. */
export function ReviewsToggle({
  count,
  shown,
  onToggle,
  className,
}: {
  count: number;
  shown: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: shown }}
      className={cn("min-h-[44px] flex-row items-center gap-1.5 active:opacity-60", className)}
      onPress={onToggle}
    >
      <Text className="text-[13px] font-t3-medium tabular-nums text-foreground-muted">
        {shown ? "Hide reviews" : `Show reviews (${count})`}
      </Text>
      <SymbolView
        name={shown ? "chevron.up" : "chevron.down"}
        size={11}
        tintColorClassName="accent-foreground-muted"
      />
    </Pressable>
  );
}

/** How long ago something began. It redraws alone, once each whole minute. */
export function Elapsed({ at, className }: { at: string; className?: string }) {
  const began = Date.parse(at);
  const now = useVisibleSecondClock(true, (ms) => ms - ((ms - began) % 60_000));
  const elapsed = deliveryStageElapsed(at, now);
  return elapsed ? (
    <Text className={cn("shrink-0 text-xs tabular-nums text-foreground-muted", className)}>
      {elapsed}
    </Text>
  ) : null;
}

/** A 32pt pill inside a 44pt target. */
export function PillButton({
  label,
  accessibilityLabel,
  icon,
  tone = "neutral",
  disabled = false,
  selected,
  onPress,
}: {
  label: string;
  accessibilityLabel?: string;
  icon?: AppSymbolName;
  tone?: "neutral" | "member";
  disabled?: boolean;
  selected?: boolean;
  onPress: () => void;
}) {
  const member = tone === "member";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled, ...(selected === undefined ? {} : { selected }) }}
      disabled={disabled}
      className="min-h-[44px] justify-center active:opacity-60"
      onPress={onPress}
    >
      <View
        className={cn(
          "h-9 flex-row items-center gap-1.5 rounded-full px-3.5",
          member ? "bg-adaptive-emerald-700-300/15" : "bg-secondary",
          disabled && "opacity-45",
        )}
      >
        {icon ? (
          <SymbolView
            name={icon}
            size={13}
            tintColorClassName={member ? "accent-adaptive-emerald-700-300" : "accent-foreground"}
          />
        ) : null}
        <Text
          numberOfLines={1}
          className={cn(
            "text-[13px] font-t3-medium",
            member ? "text-adaptive-emerald-700-300" : "text-foreground",
          )}
        >
          {label}
        </Text>
      </View>
    </Pressable>
  );
}
