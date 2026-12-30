import type { ReactNode } from "react";
import { View } from "react-native";
import { cn } from "../../lib/cn";

export const liveDot = (active: boolean) =>
  active ? "bg-adaptive-emerald-700-300" : "bg-foreground-muted/40";

/** One stop on the coordination line: its dot, the line on to the next stop, and its card. */
export function TopologyNode({
  active,
  first = false,
  last,
  children,
}: {
  active: boolean;
  first?: boolean;
  last: boolean;
  children: ReactNode;
}) {
  return (
    <View className="flex-row gap-2.5">
      <View className="w-2.5 items-center">
        <View className={cn("h-4 w-px", !first && "bg-border")} />
        <View className={cn("size-2.5 rounded-full", liveDot(active))} />
        {last ? null : <View className="w-px flex-1 bg-border" />}
      </View>
      <View className={cn("min-w-0 flex-1", !last && "pb-2.5")}>
        <View className="overflow-hidden rounded-2xl border border-border bg-card">{children}</View>
      </View>
    </View>
  );
}
