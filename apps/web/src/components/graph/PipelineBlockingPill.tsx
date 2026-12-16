import { pipelineBlocking, type Task } from "@t3tools/client-runtime/state/task-graph";
import { T } from "gt-react";
import { cn } from "../../lib/utils";

/** The amber mark of a Pipeline task that holds up delivery. Every other task renders nothing. */
export function PipelineBlockingPill({ task, className }: { task: Task; className?: string }) {
  if (!pipelineBlocking(task)) return null;
  return <BlockingPill className={className} />;
}

export function BlockingPill({ className }: { className?: string | undefined }) {
  return (
    <span
      data-pipeline-blocking=""
      className={cn(
        "inline-flex shrink-0 items-center rounded-sm bg-status-attention/12 px-1 text-2xs/4 font-medium whitespace-nowrap text-status-attention ring-1 ring-status-attention/25 ring-inset",
        className,
      )}
    >
      <T>Blocking</T>
    </span>
  );
}
