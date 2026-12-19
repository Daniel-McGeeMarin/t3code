import { focusBadgeLabel, type FocusBadgeKind } from "@t3tools/client-runtime/state/focus";
import { useMessages } from "gt-react";
import { cn } from "../../lib/utils";

export function FocusBadgePill({
  kind,
  inLineup,
  className,
}: {
  kind: FocusBadgeKind | undefined;
  inLineup: boolean;
  className?: string;
}) {
  const m = useMessages();
  // A task waiting to start carries its own Start button instead of a pill.
  if (!kind || kind === "start") return null;
  return (
    <span
      data-focus-badge={kind}
      className={cn(
        "inline-flex shrink-0 items-center rounded-sm px-1 text-2xs/4 font-medium whitespace-nowrap",
        kind === "needs_you" || kind === "approval"
          ? "bg-status-critical/15 text-status-critical"
          : // Factory starts a queued task by itself, so the pill stays quiet and is no button.
            kind === "queued"
            ? "bg-sidebar-foreground/8 text-sidebar-muted-foreground"
            : inLineup || kind === "review"
              ? "bg-success/15 text-success-foreground"
              : "bg-info/12 text-info-foreground",
        className,
      )}
    >
      {focusBadgeLabel(kind, m)}
    </span>
  );
}
