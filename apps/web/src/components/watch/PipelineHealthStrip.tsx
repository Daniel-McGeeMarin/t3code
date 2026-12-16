import { useAtomValue } from "@effect/atom-react";
import {
  dismissPipelineNotice,
  PipelineHealthDismissals,
  selectPipelineNotice,
} from "@t3tools/client-runtime/pipeline-health";
import type { PipelineHealthItem } from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowUpRightIcon, WorkflowIcon, XIcon } from "lucide-react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { focusEnvironment } from "../../state/focus";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button, InlineButton } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";

const DISMISSALS_KEY = "t3code:pipeline-health-dismissals:v2";

/**
 * The delivery pipeline's own health, under the fire strip on every tab: one
 * amber line that opens the findings. Amber and never crimson, because nothing
 * here is a customer incident. A healthy pipeline renders nothing.
 */
export function PipelineHealthStrip() {
  const gt = useGT();
  const m = useMessages();
  const servers = useAtomValue(focusEnvironment.servers);
  const [dismissed, setDismissed] = useLocalStorage(DISMISSALS_KEY, {}, PipelineHealthDismissals);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const notice = selectPipelineNotice(servers, dismissed);
  if (!notice) return null;
  const { health } = notice;
  const degraded = !health.ok || health.items.length > 0;
  const reported = health.updatedAt ? formatRelativeTimeLabel(health.updatedAt, now, m) : "";
  // Built on what is stored at the click, so a hide for another server made since is kept.
  const hide = () => setDismissed((stored) => dismissPipelineNotice(stored, notice));
  return (
    <Popover>
      <div
        data-pipeline-health-strip={degraded ? "degraded" : "stale"}
        data-thread-selection-safe
        className="group/pipeline relative mx-1 mb-1.5 overflow-hidden rounded-md border border-status-attention/30 bg-status-attention/5"
      >
        <PopoverTrigger
          render={
            <button
              type="button"
              className="flex h-6 w-full min-w-0 items-center gap-1.5 px-2 text-left text-xs outline-none hover:bg-status-attention/10 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset data-popup-open:bg-status-attention/10 group-focus-within/pipeline:pr-6 group-hover/pipeline:pr-6 pointer-coarse:pr-6"
            />
          }
        >
          <WorkflowIcon aria-hidden className="size-3 shrink-0 text-status-attention" />
          {degraded ? (
            <>
              <span className="shrink-0 font-medium text-status-attention">{gt`Pipeline degraded`}</span>
              {health.degradedCount > 0 ? (
                <span className="shrink-0 font-mono text-2xs text-status-attention tabular-nums">
                  {health.degradedCount}
                </span>
              ) : null}
              <span className="min-w-0 flex-1 truncate text-sidebar-muted-foreground" dir="auto">
                {health.items.map((item) => item.title).join(" · ")}
              </span>
            </>
          ) : (
            <>
              <span className="min-w-0 flex-1 truncate font-medium text-status-attention">
                {gt`Pipeline checks stopped`}
              </span>
              <span className="shrink-0 font-mono text-2xs text-sidebar-muted-foreground tabular-nums">
                {reported}
              </span>
            </>
          )}
        </PopoverTrigger>
        <span className="absolute inset-y-0 right-1 flex items-center opacity-0 transition-opacity group-focus-within/pipeline:opacity-100 group-hover/pipeline:opacity-100 pointer-coarse:opacity-100">
          <Button
            variant="ghost-warning"
            size="icon-tiny"
            aria-label={gt`Hide the pipeline warning until it changes`}
            onClick={hide}
          >
            <XIcon className="size-3" />
          </Button>
        </span>
      </div>
      <PopoverPopup side="bottom" align="start" width="md" padding="compact">
        <div className="flex max-h-[min(70dvh,30rem)] flex-col">
          <PopoverTitle>
            <T>Delivery pipeline</T>
          </PopoverTitle>
          <p className="mt-1 text-2xs text-muted-foreground">
            <T>
              Checks on the path from a merged change to production. Nothing here is a customer
              incident.
            </T>
          </p>
          {health.stale ? (
            <p
              data-pipeline-health-stale=""
              className="mt-2 rounded-sm border border-status-attention/30 bg-status-attention/5 px-2 py-1 text-2xs text-status-attention"
            >
              {health.items.length > 0
                ? gt`The checks stopped reporting. These are the last findings, from ${{ reported }}.`
                : gt`The checks stopped reporting. The last report, from ${{ reported }}, found no problems.`}
            </p>
          ) : null}
          {health.items.length > 0 ? (
            <ul className="mt-2 min-h-0 flex-1 divide-y divide-border/60 overflow-y-auto border-t border-border/60">
              {health.items.map((item) => (
                <PipelineFinding key={item.key} item={item} />
              ))}
            </ul>
          ) : null}
          <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2 text-2xs text-muted-foreground">
            <span className="min-w-0 truncate">
              {health.stale || !reported ? null : gt`Checked ${{ reported }}`}
            </span>
            <InlineButton tone="muted" onClick={hide}>
              <T>Hide until this changes</T>
            </InlineButton>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function PipelineFinding({ item }: { item: PipelineHealthItem }) {
  const critical = item.severity === "critical";
  return (
    <li data-pipeline-health-item={item.key} className="py-2">
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            critical ? "bg-status-attention" : "border border-status-attention",
          )}
        />
        <span className="min-w-0 flex-1 text-xs font-medium" dir="auto">
          {item.title}
        </span>
        <span
          className={cn(
            "shrink-0 font-mono text-2xs tracking-wide uppercase",
            critical ? "text-status-attention" : "text-muted-foreground",
          )}
        >
          {critical ? <T>Critical</T> : <T>Warning</T>}
        </span>
      </div>
      {item.summary ? (
        <p className="mt-1 pl-3.5 text-xs text-muted-foreground" dir="auto">
          {item.summary}
        </p>
      ) : null}
      {item.detail ? (
        <p
          className="mt-1 ml-3.5 max-h-24 overflow-y-auto rounded-sm bg-muted/50 px-1.5 py-1 font-mono text-2xs break-words whitespace-pre-wrap text-muted-foreground"
          dir="auto"
        >
          {item.detail}
        </p>
      ) : null}
      {item.actionUrl ? (
        <div className="mt-1 pl-3.5 text-2xs">
          <InlineButton
            render={<a href={item.actionUrl} target="_blank" rel="noopener noreferrer" />}
          >
            <T>View details</T>
            <ArrowUpRightIcon aria-hidden className="size-3" />
          </InlineButton>
        </div>
      ) : null}
    </li>
  );
}
