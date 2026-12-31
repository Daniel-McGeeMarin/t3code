// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { Pressable, ScrollView, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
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

/** More pages than a segmented control has room for, so they sit on one line that scrolls. */
export function FactoryPageTabs({
  selected,
  onSelect,
  alert,
}: {
  selected: FactoryTab;
  onSelect: (tab: FactoryTab) => void;
  /** The worst open mess, marked on the reports. */
  alert: "mess_report" | "release_paused" | null;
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
          return (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: value === selected }}
              accessibilityLabel={marked ? `${label}, needs attention` : label}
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
