import { pointerWithin, useDraggable, useDroppable, type CollisionDetection } from "@dnd-kit/core";
import { focusRowKey, type FocusRow } from "@t3tools/client-runtime/state/focus";
import { useGT } from "gt-react";
import { PinIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../../lib/utils";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";

// Factory drops change roster settings only. Ignore the native chat sort targets underneath.
export const queueCollisions: CollisionDetection = (args) =>
  pointerWithin({
    ...args,
    droppableContainers: args.droppableContainers.filter(
      ({ data }) =>
        data.current?.queueTarget && (!data.current.pinned || args.active.data.current?.pinned),
    ),
  });

/** One row of the Astra sidebar's `Next in lineup` shelf: it drags into the lineup, and its pin holds its place. */
export function AstraQueueRow({
  row,
  enabled,
  onTogglePin,
  children,
}: {
  row: FocusRow;
  enabled: boolean;
  onTogglePin: (row: FocusRow) => void;
  children: ReactNode;
}) {
  const gt = useGT();
  const id = focusRowKey(row);
  const pinned = !!row.queuePinned;
  const drag = useDraggable({ id, data: { queue: true, pinned }, disabled: !enabled });
  const drop = useDroppable({
    id,
    data: { queueTarget: true, pinned },
    disabled: !enabled || !pinned,
  });
  const label = pinned ? gt`Unpin suggestion` : gt`Pin next in lineup`;
  return (
    <li
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      {...drag.listeners}
      data-queue-pinned={pinned}
      className={cn(
        "group/queue flex items-center rounded-md",
        drag.isDragging && "opacity-50",
        drop.isOver && !drag.isDragging && "ring-1 ring-inset ring-ring",
      )}
    >
      <SharedTooltipTrigger
        label={label}
        render={
          <button
            type="button"
            data-thread-selection-safe
            aria-label={label}
            disabled={!enabled}
            className={cn(
              "inline-flex size-6 shrink-0 touch-none items-center justify-center rounded-md text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              !pinned &&
                "opacity-0 group-focus-within/queue:opacity-100 group-hover/queue:opacity-100 pointer-coarse:opacity-100",
            )}
            onClick={() => onTogglePin(row)}
          />
        }
      >
        <PinIcon aria-hidden className={cn("size-3.5", pinned && "fill-current")} />
      </SharedTooltipTrigger>
      <ul role="presentation" className="min-w-0 flex-1">
        {children}
      </ul>
    </li>
  );
}
