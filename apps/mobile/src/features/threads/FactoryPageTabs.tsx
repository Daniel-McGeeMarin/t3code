// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { createContext, use, useState, type ReactNode } from "react";
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { useNowMinuteMs } from "../../lib/clock";
import { cn } from "../../lib/cn";

/** Every page of the Factory screen. */
export type FactoryPage = "overview" | "live" | "lineup" | "tasks" | "reports";
export type FactoryTab = FactoryPage | "personal";

const tabs = [
  { value: "overview", label: "Overview" },
  { value: "live", label: "Live agents" },
  { value: "lineup", label: "Lineup" },
  { value: "tasks", label: "Tasks" },
  { value: "reports", label: "Reports" },
  { value: "personal", label: "Personal" },
] as const satisfies readonly { readonly value: FactoryTab; readonly label: string }[];

/** False while a page is mounted but out of sight, so nothing on it follows the clock. */
const PageVisibleContext = createContext(true);
export const usePageVisible = () => use(PageVisibleContext);

/** The minute clock for a page's own countdowns. It stops while the page is out of sight. */
export const usePageMinuteMs = () => useNowMinuteMs(usePageVisible());

/**
 * A page that keeps its size, scroll position and open rows while another covers it. Out of sight
 * it takes no touches, is skipped by screen readers, and keeps the content it last showed.
 */
export function FactoryLayer({
  visible,
  overlay = false,
  children,
}: {
  visible: boolean;
  /** Stacks on its siblings instead of taking a place beside them. */
  overlay?: boolean;
  children: ReactNode;
}) {
  const [held, setHeld] = useState(children);
  if (visible && held !== children) setHeld(children);
  const onScreen = use(PageVisibleContext) && visible;
  return (
    <View
      pointerEvents={visible ? "auto" : "none"}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      className={cn(overlay ? "absolute inset-0" : "flex-1", overlay && !visible && "opacity-0")}
    >
      <PageVisibleContext value={onScreen}>{visible ? children : held}</PageVisibleContext>
    </View>
  );
}

/** One row of a bordered panel, for a panel whose rows are list items of their own. */
export function panelRow(at: number, count: number) {
  return cn(
    "overflow-hidden border-x border-t border-border bg-card",
    at === 0 && "rounded-t-2xl",
    at === count - 1 && "rounded-b-2xl border-b",
  );
}

/** More pages than a segmented control has room for, so they sit on one line that scrolls. */
export function FactoryPageTabs({
  selected,
  onSelect,
  alert,
  counts = {},
}: {
  selected: FactoryTab;
  onSelect: (tab: FactoryTab) => void;
  /** The worst open mess, marked on the reports. */
  alert: "mess_report" | "release_paused" | null;
  /** How much each page lists right now. A page without a count, or with none, shows its name. */
  counts?: Partial<Readonly<Record<FactoryTab, number>>>;
}) {
  return (
    <View className="border-b border-border">
      <ScrollView
        horizontal
        className="grow-0"
        showsHorizontalScrollIndicator={false}
        contentContainerClassName="min-w-full justify-between px-2"
      >
        {tabs.map(({ value, label }) => {
          const marked = value === "reports" && alert;
          const count = counts[value];
          const name = count ? `${label}, ${count}` : label;
          return (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: value === selected }}
              accessibilityLabel={marked ? `${name}, needs attention` : name}
              className={cn(
                "min-h-[44px] min-w-[44px] flex-row items-center justify-center gap-1 border-b-2 px-2 active:opacity-60",
                value === selected ? "border-foreground" : "border-transparent",
              )}
              onPress={() => onSelect(value)}
            >
              <Text
                className={cn(
                  "text-[13px] font-t3-medium",
                  value === selected ? "text-foreground" : "text-foreground-muted",
                )}
              >
                {label}
              </Text>
              {count ? (
                <Text className="text-xs tabular-nums text-foreground-muted">{count}</Text>
              ) : null}
              {marked ? (
                <View
                  className={cn(
                    "size-2 rounded-full",
                    alert === "mess_report" ? "bg-danger-foreground" : "bg-adaptive-amber-700-300",
                  )}
                />
              ) : null}
            </Pressable>
          );
        })}
      </ScrollView>
    </View>
  );
}
