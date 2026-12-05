import { Pressable, Text, View } from "react-native";
import { useGT } from "gt-react-native";
import { cn } from "../../lib/cn";
import { SymbolView } from "../../components/ui/AppSymbol";
import type { MobileThreadListView } from "./backgroundAgentsViewStore";

export function BackgroundAgentsSegmentBar(props: {
  readonly view: MobileThreadListView;
  readonly onChangeView: (next: MobileThreadListView) => void;
  readonly backgroundCount: number;
  readonly hasCriticalBackground: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const isBg = props.view === "background-agents";

  return (
    <View
      className={cn(
        "flex-row items-center gap-1.5",
        props.compact ? "px-2.5 pb-1.5 pt-1" : "px-4 pb-2 pt-1.5",
      )}
    >
      <View className="flex-1 flex-row rounded-lg bg-secondary p-0.5">
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: !isBg }}
          onPress={() => props.onChangeView("threads")}
          className={cn(
            "flex-1 flex-row items-center justify-center gap-1.5 rounded-md px-3 py-1.5",
            !isBg && "bg-card",
          )}
        >
          <Text
            className={cn(
              "text-xs font-t3-medium",
              !isBg ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {gt("Threads")}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="tab"
          accessibilityState={{ selected: isBg }}
          onPress={() => props.onChangeView("background-agents")}
          className={cn(
            "flex-1 flex-row items-center justify-center gap-1.5 rounded-md px-3 py-1.5",
            isBg && "bg-card",
          )}
        >
          <SymbolView
            name="robot"
            size={12}
            tintColorClassName={
              props.hasCriticalBackground
                ? "accent-danger-foreground"
                : isBg
                  ? "accent-foreground"
                  : "accent-icon-muted"
            }
            type="monochrome"
          />
          <Text
            className={cn(
              "text-xs font-t3-medium",
              props.hasCriticalBackground
                ? "text-danger-foreground"
                : isBg
                  ? "text-foreground"
                  : "text-muted-foreground",
            )}
          >
            {props.backgroundCount > 0
              ? gt("Background ({count})", { count: props.backgroundCount })
              : gt("Background")}
          </Text>
          {props.hasCriticalBackground ? (
            <View className="size-2 rounded-full bg-danger-foreground" />
          ) : null}
        </Pressable>
      </View>
    </View>
  );
}
