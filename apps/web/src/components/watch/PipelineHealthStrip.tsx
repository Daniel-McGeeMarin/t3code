import { useAtomValue } from "@effect/atom-react";
import {
  dismissPipelineNotice,
  PipelineHealthDismissals,
  selectPipelineNotice,
  type PipelineNotice,
} from "@t3tools/client-runtime/pipeline-health";
import { useGT, useMessages } from "gt-react";
import { TriangleAlertIcon, XIcon } from "lucide-react";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useNowMinute } from "../../hooks/useNowMinute";
import { focusEnvironment } from "../../state/focus";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const DISMISSALS_KEY = "t3code:pipeline-health-dismissals:v2";

export function PipelineHealthStrip() {
  const servers = useAtomValue(focusEnvironment.servers);
  const [dismissed, setDismissed] = useLocalStorage(DISMISSALS_KEY, {}, PipelineHealthDismissals);
  const notice = selectPipelineNotice(servers, dismissed);
  return notice ? (
    <HealthNotice
      notice={notice}
      onHide={() => setDismissed((stored) => dismissPipelineNotice(stored, notice))}
    />
  ) : null;
}

function HealthNotice({ notice, onHide }: { notice: PipelineNotice; onHide: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const { kind, health, detail } = notice;
  const reported =
    kind === "stale" && health?.updatedAt ? formatRelativeTimeLabel(health.updatedAt, m, now) : "";
  const first = health?.items[0];
  const text =
    kind === "stale"
      ? gt`Factory checks stopped`
      : kind === "unreadable"
        ? gt`Factory report unreadable`
        : kind === "factory_unreachable"
          ? gt`Factory unreachable`
          : first?.title || first?.summary || gt`Factory checks degraded`;
  const label = <span className="min-w-0 flex-1 truncate font-medium text-status-attention" />;
  return (
    <div
      role="status"
      data-pipeline-health-strip={kind}
      data-thread-selection-safe
      className="pipeline-surface mx-1 mb-1.5 flex h-6 items-center gap-1.5 overflow-hidden rounded-md border border-sidebar-border bg-sidebar ps-2 pe-1 text-xs"
    >
      <TriangleAlertIcon aria-hidden className="size-3 shrink-0 text-status-attention" />
      <SharedTooltipTrigger label={detail || text} side="right" disabled={!detail} render={label}>
        {text}
      </SharedTooltipTrigger>
      <span className="shrink-0 font-mono text-2xs text-sidebar-muted-foreground tabular-nums">
        {reported}
      </span>
      <Button
        variant="ghost-warning"
        size="icon-tiny"
        aria-label={gt`Hide the Factory warning until it changes`}
        onClick={onHide}
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  );
}
