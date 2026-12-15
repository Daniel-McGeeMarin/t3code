import type { TaskPriorityTag } from "@t3tools/client-runtime/state/focus";
import { useGT } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

export function TaskPriorityPill({ tag }: { tag: TaskPriorityTag | undefined }) {
  const gt = useGT();
  if (!tag) return null;
  return (
    <Text
      numberOfLines={1}
      className={cn(
        "shrink-0 overflow-hidden rounded px-1.5 py-px text-[11px] leading-[15px] font-t3-medium",
        tag === "p0"
          ? "bg-adaptive-rose-600-400/15 text-adaptive-rose-600-400"
          : tag === "p1"
            ? "bg-adaptive-amber-700-300/15 text-adaptive-amber-700-300"
            : "bg-subtle-strong text-foreground-muted",
      )}
    >
      {tag === "errand" ? gt`Errand` : tag.toUpperCase()}
    </Text>
  );
}
