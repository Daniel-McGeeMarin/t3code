import { useAtomValue } from "@effect/atom-react";
import {
  dismissPipelineNotice,
  PipelineHealthDismissals,
  selectPipelineNotice,
  selectPipelineQueue,
  type PipelineNotice,
  type PipelineWait,
  type PipelineWaitingTask,
} from "@t3tools/client-runtime/pipeline-health";
import { pipelineCluster } from "@t3tools/client-runtime/state/task-graph";
import type { EnvironmentId, FactoryGraphResponse } from "@t3tools/contracts";
import { Link, useRouter } from "@tanstack/react-router";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { ChevronDownIcon, TriangleAlertIcon, WorkflowIcon, XIcon } from "lucide-react";
import { useId, useState } from "react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "../../state/focus";
import { useEnvironmentQuerySelector } from "../../state/query";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { BlockingPill } from "../graph/PipelineBlockingPill";
import { openTaskGraph } from "../graph/navigation";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";

const DISMISSALS_KEY = "t3code:pipeline-health-dismissals:v2";
const frame =
  "mx-1 mb-1.5 overflow-hidden rounded-md border border-status-attention/30 isolate bg-sidebar pipeline-surface";
const focusRing =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

// The last graph the sidebar loaded, kept through a refetch and a failed one.
const loadedGraph = (result: AsyncResult.AsyncResult<FactoryGraphResponse, unknown>) =>
  Option.getOrNull(AsyncResult.value(result));

/**
 * The delivery pipeline's work that waits on a person, under the fire strip on every tab: one
 * amber line that opens its tasks in place, each a click from its chat. Amber and never crimson,
 * because nothing here is a customer incident. Tasks an agent is shipping unattended stay out of
 * it, so with nothing waiting it renders nothing, unless the checks themselves went quiet.
 */
export function PipelineHealthStrip() {
  const gt = useGT();
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const servers = useAtomValue(focusEnvironment.servers);
  const environmentId = useAtomValue(defaultGraphEnvironmentAtom);
  // The same cached query the Graph page reads. The sidebar already keeps it warm.
  const graph = useEnvironmentQuerySelector(
    environmentId ? focusEnvironment.graph({ environmentId }) : null,
    loadedGraph,
  );
  const [dismissed, setDismissed] = useLocalStorage(DISMISSALS_KEY, {}, PipelineHealthDismissals);
  const [expanded, setExpanded] = useState(false);
  const listId = useId();
  const { waiting, autoFixing } = selectPipelineQueue(graph);
  const notice = selectPipelineNotice(servers, dismissed);
  if (!environmentId || !waiting.length)
    return notice ? (
      // Built on what is stored at the click, so a hide for another server made since is kept.
      <ChecksDownNotice
        notice={notice}
        onHide={() => setDismissed((stored) => dismissPipelineNotice(stored, notice))}
      />
    ) : null;
  const closeSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };
  const openGraph = (node?: string) => {
    closeSidebar();
    void openTaskGraph(router, {
      env: environmentId,
      cluster: pipelineCluster,
      ...(node ? { node } : {}),
    });
  };
  const [first] = waiting;
  const preview =
    waiting.length > 1
      ? gt`${{ count: waiting.length }} waiting on you`
      : first!.blocking
        ? gt`Blocking · ${{ title: first!.title }}`
        : first!.title;
  return (
    <section
      aria-label={gt`Pipeline tasks waiting on you`}
      data-pipeline-health-strip="waiting"
      data-thread-selection-safe
      className={frame}
    >
      <div className="flex h-6 items-stretch">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={listId}
          data-pipeline-toggle=""
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 ps-2 pe-1 text-start text-xs hover:bg-status-attention/10 aria-expanded:bg-status-attention/10",
            focusRing,
          )}
          onClick={() => setExpanded(!expanded)}
        >
          <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-status-attention" />
          <span className="shrink-0 font-medium text-status-attention">
            <T>Pipeline</T>
          </span>
          <span
            data-pipeline-count=""
            className={cn(
              "shrink-0 rounded-sm px-1 font-mono text-2xs/4 font-medium tabular-nums",
              waiting.some((row) => row.blocking)
                ? "bg-status-attention text-background"
                : "bg-status-attention/15 text-status-attention",
            )}
          >
            {waiting.length}
          </span>
          <span className="min-w-0 flex-1 truncate text-sidebar-muted-foreground" dir="auto">
            {preview}
          </span>
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-sidebar-muted-foreground transition-transform motion-reduce:transition-none",
              expanded && "rotate-180",
            )}
          />
        </button>
        <SharedTooltipTrigger
          label={gt`Open Pipeline in Graph`}
          side="right"
          render={
            <button
              type="button"
              aria-label={gt`Open Pipeline in Graph`}
              data-pipeline-graph=""
              className={cn(
                "inline-flex w-6 shrink-0 items-center justify-center border-s border-status-attention/20 text-status-attention/80 hover:bg-status-attention/10 hover:text-status-attention",
                focusRing,
              )}
              onClick={(event) => {
                // The bar around it toggles the list. This button only leaves for the graph.
                event.stopPropagation();
                openGraph();
              }}
            />
          }
        >
          <WorkflowIcon aria-hidden className="size-3" />
        </SharedTooltipTrigger>
      </div>
      {expanded ? (
        <div id={listId} className="bg-inherit border-t border-status-attention/20">
          <ul className="bg-inherit max-h-[min(40dvh,18rem)] divide-y divide-status-attention/10 overflow-y-auto">
            {waiting.map((row) => (
              <WaitingRow
                key={row.task.id}
                row={row}
                environmentId={environmentId}
                onOpenTask={openGraph}
                onNavigate={closeSidebar}
              />
            ))}
          </ul>
          <div className="bg-inherit flex min-h-6 items-center justify-between gap-2 border-t border-status-attention/20 px-2 py-1 text-2xs text-sidebar-muted-foreground">
            <InlineButton tone="muted" data-pipeline-open-all="" onClick={() => openGraph()}>
              <T>Open all in Pipeline graph</T>
            </InlineButton>
            {autoFixing > 0 ? (
              <span data-pipeline-auto-fixing="" className="min-w-0 truncate">
                {gt`${{ count: autoFixing }} auto-fixing in background`}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function WaitingRow({
  row: { task, wait, blocking, title },
  environmentId,
  onOpenTask,
  onNavigate,
}: {
  row: PipelineWaitingTask;
  environmentId: EnvironmentId;
  onOpenTask: (node: string) => void;
  onNavigate: () => void;
}) {
  const gt = useGT();
  const label = useWaitLabel(wait);
  const className = cn(
    "flex min-h-8 w-full min-w-0 items-start gap-1.5 px-2 py-1.5 text-start text-xs hover:bg-status-attention/10",
    focusRing,
  );
  const content = (
    <>
      {blocking ? <BlockingPill className="mt-px" /> : null}
      <span
        className="line-clamp-2 min-w-0 flex-1 wrap-anywhere text-sidebar-foreground"
        dir="auto"
      >
        {title}
      </span>
      <span
        data-pipeline-wait={wait}
        className={cn(
          "mt-px inline-flex shrink-0 items-center rounded-sm px-1 text-2xs/4 font-medium whitespace-nowrap",
          wait === "needs_you"
            ? "bg-status-attention/15 text-status-attention"
            : "bg-foreground/6 text-sidebar-muted-foreground",
        )}
      >
        {label}
      </span>
    </>
  );
  return (
    <li data-pipeline-task={task.id}>
      {task.threadId ? (
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId: task.environmentId ?? environmentId, threadId: task.threadId }}
          aria-label={gt`${{ title }}: ${{ status: label }}. Open its chat`}
          className={className}
          onClick={onNavigate}
        >
          {content}
        </Link>
      ) : (
        // Nothing has been started for it yet, so it opens where a chat can be.
        <button
          type="button"
          aria-label={gt`${{ title }}: ${{ status: label }}. Open it in the graph`}
          className={className}
          onClick={() => onOpenTask(task.id)}
        >
          {content}
        </button>
      )}
    </li>
  );
}

function useWaitLabel(wait: PipelineWait) {
  const gt = useGT();
  switch (wait) {
    case "needs_you":
      return gt`Needs you`;
    case "review":
      return gt`Review`;
    case "plan":
      return gt`Plan`;
    case "blocked":
      return gt`Blocked`;
    case "stalled":
      return gt`Stalled`;
    case "unassigned":
      return gt`Unassigned`;
    case "manual":
      return gt`Manual`;
  }
}

/** With no task waiting, the bar still says when the checks behind it stopped or broke. */
function ChecksDownNotice({ notice, onHide }: { notice: PipelineNotice; onHide: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const { health } = notice;
  const reported = health.updatedAt ? formatRelativeTimeLabel(health.updatedAt, now, m) : "";
  const unreadable = health.items.find((item) => item.key === "pipeline_health_malformed");
  // The server names what it could not read. That is the one detail worth a hover here.
  const reason = unreadable?.detail || unreadable?.summary;
  const label = <span className="min-w-0 flex-1 truncate font-medium text-status-attention" />;
  const text = health.stale ? gt`Pipeline checks stopped` : gt`Pipeline report unreadable`;
  return (
    <div
      role="status"
      data-pipeline-health-strip={health.stale ? "stale" : "unreadable"}
      data-thread-selection-safe
      className={cn(frame, "flex h-6 items-center gap-1.5 ps-2 pe-1 text-xs")}
    >
      <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-status-attention" />
      <SharedTooltipTrigger label={reason ?? text} side="right" disabled={!reason} render={label}>
        {text}
      </SharedTooltipTrigger>
      <span className="shrink-0 font-mono text-2xs text-sidebar-muted-foreground tabular-nums">
        {reported}
      </span>
      <Button
        variant="ghost-warning"
        size="icon-tiny"
        aria-label={gt`Hide the pipeline warning until it changes`}
        onClick={onHide}
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  );
}
