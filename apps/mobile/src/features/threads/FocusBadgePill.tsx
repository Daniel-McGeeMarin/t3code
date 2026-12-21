import { focusBadgeLabel, type FocusBadgeKind } from "@t3tools/client-runtime/state/focus";
import { useMessages } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

export function FocusBadgePill({
  kind,
  inLineup,
}: {
  kind: FocusBadgeKind | undefined;
  inLineup: boolean;
}) {
  const m = useMessages();
  // A task waiting to start carries its own Start button instead of a pill.
  if (!kind || kind === "start") return null;
  return (
    <Text
      numberOfLines={1}
      className={cn(
        "shrink-0 overflow-hidden rounded px-1.5 py-px text-[11px] leading-[15px] font-t3-medium",
        kind === "needs_you" || kind === "approval"
          ? "bg-danger-foreground/15 text-danger-foreground"
          : // Factory starts a queued task by itself, so the pill stays quiet and is no button.
            kind === "queued"
            ? "bg-subtle-strong text-foreground-muted"
            : inLineup || kind === "review"
              ? "bg-adaptive-emerald-700-300/15 text-adaptive-emerald-700-300"
              : "bg-adaptive-blue-600-400/15 text-adaptive-blue-600-400",
      )}
    >
      {focusBadgeLabel(kind, m)}
    </Text>
  );
}
