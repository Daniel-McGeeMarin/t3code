import { focusBadgeLabel, type FocusBadgeKind } from "@t3tools/client-runtime/state/focus";
import { useMessages } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

/** What a thread in Now asks of you. Shares the task priority pill's shape so the two sit as a pair. */
export function FocusBadgePill({ kind }: { kind: FocusBadgeKind | undefined }) {
  const m = useMessages();
  // A task waiting to start carries its own Start button instead of a pill.
  if (kind !== "review" && kind !== "plan") return null;
  return (
    <Text
      numberOfLines={1}
      className={cn(
        "shrink-0 overflow-hidden rounded px-1.5 py-px text-[11px] leading-[15px] font-t3-medium",
        kind === "review"
          ? "bg-adaptive-emerald-700-300/15 text-adaptive-emerald-700-300"
          : "bg-adaptive-blue-600-400/15 text-adaptive-blue-600-400",
      )}
    >
      {focusBadgeLabel(kind, m)}
    </Text>
  );
}
