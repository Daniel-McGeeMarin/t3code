import { focusBadgeLabel, type FocusBadgeKind } from "@t3tools/client-runtime/state/focus";
import { useMessages } from "gt-react";
import { cn } from "../../lib/utils";

/** What a thread in Now asks of you. Shares the task priority pill's shape so the two sit as a pair. */
export function FocusBadgePill({
  kind,
  className,
}: {
  kind: FocusBadgeKind | undefined;
  className?: string;
}) {
  const m = useMessages();
  // A task waiting to start carries its own Start button instead of a pill.
  if (kind !== "review" && kind !== "plan") return null;
  return (
    <span
      data-focus-badge={kind}
      className={cn(
        "inline-flex shrink-0 items-center rounded-sm px-1 text-2xs/4 font-medium whitespace-nowrap",
        kind === "review"
          ? "bg-success/12 text-success-foreground"
          : "bg-info/12 text-info-foreground",
        className,
      )}
    >
      {focusBadgeLabel(kind, m)}
    </span>
  );
}
