import { CheckIcon, FlagIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";
import { toneText } from "./incidentLook";

export type StageState = "completed" | "active" | "paused" | "blocked" | "pending";
export interface Stage {
  readonly key: string;
  readonly label: string;
  readonly state: StageState;
  /** What is happening inside an active stage. */
  readonly detail?: string | undefined;
  /** Where this work counts as finished. */
  readonly target?: boolean;
  /** Past where this work is headed. */
  readonly faint?: boolean;
}

const markTone: Record<StageState, string> = {
  completed: "border-(--incident-live) bg-(--incident-live) text-(--incident-panel)",
  active: "border-(--incident-live) bg-(--incident-panel)",
  paused: "border-status-attention bg-(--incident-panel) text-status-attention",
  blocked: "border-status-critical bg-(--incident-panel) text-status-critical",
  pending: "border-muted-foreground/50 bg-(--incident-panel)",
};

const mark: Record<StageState, ReactNode> = {
  completed: <CheckIcon className="size-2.5" strokeWidth={3} />,
  active: <span className="size-1.5 rounded-full bg-(--incident-live)" />,
  paused: <TriangleAlertIcon className="size-2.5" strokeWidth={2.5} />,
  blocked: <XIcon className="size-2.5" strokeWidth={3} />,
  pending: null,
};

/** Five steps from here to done, with the one in progress marked. */
export function StageRail({
  label,
  steps,
  itemProps,
  className,
}: {
  label: string;
  steps: readonly Stage[];
  itemProps?: (step: Stage) => Record<`data-${string}`, string | undefined>;
  className?: string;
}) {
  const current =
    steps.find((step) => step.state === "paused") ?? steps.find((step) => step.state === "active");
  return (
    <ol aria-label={label} className={cn("grid auto-cols-fr grid-flow-col", className)}>
      {steps.map((step, index) => (
        <li
          key={step.key}
          data-fix-step={step.key}
          data-step-state={step.state}
          {...itemProps?.(step)}
          aria-current={step === current ? "step" : undefined}
          className={cn(
            "relative flex min-w-0 flex-col items-center gap-1.5",
            step.faint && "opacity-50",
          )}
        >
          {index > 0 ? (
            <span
              aria-hidden
              className={cn(
                "absolute end-1/2 top-[7px] h-0.5 w-full",
                steps[index - 1]!.state === "completed" && step.state !== "pending"
                  ? "bg-(--incident-live)"
                  : "bg-(--incident-line)",
              )}
            />
          ) : null}
          <span
            aria-hidden
            className={cn(
              "relative z-1 flex size-4 items-center justify-center rounded-full border",
              markTone[step.state],
            )}
          >
            {step.target && step.state === "pending" ? (
              <FlagIcon className="size-2.5 text-foreground" strokeWidth={2.5} />
            ) : (
              mark[step.state]
            )}
          </span>
          <span
            className={cn(
              "max-w-full truncate text-3xs/4",
              step.state === "blocked"
                ? toneText.critical
                : step.state === "paused"
                  ? toneText.attention
                  : step.state === "active"
                    ? "font-semibold text-foreground"
                    : "text-secondary-label",
            )}
          >
            {step.label}
          </span>
          {step.detail ? (
            <span
              data-step-detail=""
              className="-mt-1.5 max-w-full truncate text-3xs/4 text-secondary-label"
            >
              {step.detail}
            </span>
          ) : null}
          <span className="sr-only">{step.state}</span>
          {step.target ? <span className="sr-only">target</span> : null}
        </li>
      ))}
    </ol>
  );
}
