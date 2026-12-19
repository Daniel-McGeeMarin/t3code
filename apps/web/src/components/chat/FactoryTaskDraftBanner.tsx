// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { Link } from "@tanstack/react-router";
import { FactoryIcon, WorkflowIcon } from "lucide-react";

import type { DraftFactoryTask } from "../../composerDraftStore";

/**
 * Sits above the composer of a draft that starts a Factory task: names the task, says what
 * sending does, and links to the task in the Graph.
 */
export function FactoryTaskDraftBanner({ task }: { readonly task: DraftFactoryTask }) {
  return (
    <div
      data-factory-task-draft={task.nodeId}
      className="pointer-events-auto mb-2 flex items-center gap-2.5 rounded-xl border border-border/60 bg-card/70 py-2 ps-3 pe-1.5"
    >
      <FactoryIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground" dir="auto">
          <span className="font-normal text-muted-foreground">Factory task · </span>
          {task.title}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          Press Enter to approve &amp; start this Factory task. Factory picks the worker&apos;s
          model and workspace.
        </p>
      </div>
      <Link
        to="/graph"
        search={{ env: task.environmentId, node: task.nodeId }}
        className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground outline-none hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <WorkflowIcon aria-hidden className="size-3.5" />
        <span className="max-sm:sr-only">Open in Graph</span>
      </Link>
    </div>
  );
}
