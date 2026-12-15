import { MAX_FACTORY_ROSTER_SIZE, MIN_FACTORY_ROSTER_SIZE } from "@t3tools/contracts/settings";
import { useGT } from "gt-react";
import { MinusIcon, PlusIcon } from "lucide-react";

import { cn } from "../../lib/utils";

const step =
  "inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground outline-none hover:bg-foreground/8 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-35";

/** The lineup size control: one slot fewer, the size, one slot more. */
export function RosterStepper({
  size,
  onResize,
  disabled,
  className,
}: {
  size: number;
  onResize: (delta: 1 | -1) => void;
  disabled?: boolean;
  className?: string;
}) {
  const gt = useGT();
  return (
    <span
      role="group"
      aria-label={gt`Lineup size`}
      data-roster-stepper=""
      className={cn("inline-flex shrink-0 items-center gap-0.5 text-xs", className)}
    >
      <button
        type="button"
        className={step}
        aria-label={gt`Remove a lineup slot`}
        disabled={disabled || size <= MIN_FACTORY_ROSTER_SIZE}
        onClick={() => onResize(-1)}
      >
        <MinusIcon aria-hidden className="size-3" />
      </button>
      <span
        aria-live="polite"
        className="min-w-4 text-center font-medium text-foreground/80 tabular-nums"
      >
        {size}
      </span>
      <button
        type="button"
        className={step}
        aria-label={gt`Add a lineup slot`}
        disabled={disabled || size >= MAX_FACTORY_ROSTER_SIZE}
        onClick={() => onResize(1)}
      >
        <PlusIcon aria-hidden className="size-3" />
      </button>
    </span>
  );
}
