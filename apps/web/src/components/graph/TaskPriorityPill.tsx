import type { TaskPriorityTag } from "@t3tools/client-runtime/state/focus";
import { useGT } from "gt-react";
import { cn } from "../../lib/utils";

export function TaskPriorityPill({
  tag,
  className,
}: {
  tag: TaskPriorityTag | undefined;
  className?: string;
}) {
  const gt = useGT();
  if (!tag) return null;
  return (
    <span
      data-task-priority={tag}
      className={cn(
        "inline-flex shrink-0 items-center rounded-sm px-1 text-2xs/4 font-medium whitespace-nowrap",
        tag === "p0"
          ? "bg-destructive/10 text-destructive"
          : tag === "p1"
            ? "bg-warning/12 text-warning-foreground"
            : "bg-foreground/6 text-muted-foreground",
        className,
      )}
    >
      {tag === "errand" ? gt`Errand` : tag.toUpperCase()}
    </span>
  );
}
