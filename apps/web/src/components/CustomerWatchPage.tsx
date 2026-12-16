import { useAtomValue } from "@effect/atom-react";
import { useSearch } from "@tanstack/react-router";
import {
  focusTime,
  isActiveWatchItem,
  selectCustomerWatchHistory,
  selectDegradedPagerDetectors,
  type CustomerWatchItem,
} from "@t3tools/client-runtime/state/focus";
import { T, useGT } from "gt-react";
import {
  MessageSquareIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isElectron } from "../env";
import { useWatchActions } from "../hooks/useWatchActions";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { focusEnvironment } from "../state/focus";
import { TaskMarkdown } from "./graph/TaskMarkdown";
import { useNavigateToMainApp } from "./sidebar/mainAppLocation";
import { Button } from "./ui/button";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

function IncidentCard({ item, selected }: { item: CustomerWatchItem; selected: boolean }) {
  const gt = useGT();
  const { incident, environmentId, verdict, tone, stale } = item;
  const patch = incident.hotpatch;
  const actions = useWatchActions(item);
  const [confirm, setConfirm] = useState(false);
  const article = useRef<HTMLElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal a notification target after its server snapshot arrives
  useEffect(() => {
    if (selected) article.current?.scrollIntoView({ block: "center" });
  }, [selected]);
  const label =
    verdict === "needs_human"
      ? gt`Needs you`
      : verdict === "diagnosing"
        ? gt`Diagnosing`
        : verdict === "false_alarm"
          ? gt`False alarm`
          : verdict === "resolved"
            ? gt`Resolved`
            : patch?.active
              ? gt`Hotpatch active`
              : gt`Mitigated`;
  const urgency = stale
    ? gt`Last known status. Reconnect to verify.`
    : tone === "red"
      ? gt`Review now`
      : tone === "amber"
        ? gt`Investigation in progress`
        : patch?.active
          ? gt`Permanent fix pending`
          : gt`No action needed`;
  const time = incident.closedAt ?? incident.updatedAt ?? incident.startedAt;
  return (
    <article
      ref={article}
      aria-label={incident.title}
      aria-current={selected || undefined}
      className={cn(
        "rounded-lg border bg-card/50 px-4 py-3.5",
        selected ? "border-ring/65 ring-2 ring-ring/10" : "border-border/75",
      )}
    >
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h3 className="min-w-0 text-sm font-semibold wrap-anywhere" dir="auto">
          {incident.title}
        </h3>
        <span
          className={cn(
            "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-2xs font-medium",
            tone === "red"
              ? "bg-status-critical/10 text-status-critical"
              : tone === "amber"
                ? "bg-status-attention/10 text-status-attention"
                : verdict === "false_alarm"
                  ? "bg-muted text-muted-foreground"
                  : "bg-success-foreground/10 text-success-foreground",
          )}
        >
          <span aria-hidden className="size-1.5 rounded-full bg-current" />
          {label}
        </span>
        <time dateTime={time} className="ml-auto text-xs text-muted-foreground tabular-nums">
          {focusTime(time, true)}
        </time>
      </header>
      <dl className="my-3.5 grid min-w-0 grid-cols-1 gap-x-5 gap-y-1 text-xs sm:grid-cols-[auto_1fr] sm:gap-y-2">
        <dt className="text-muted-foreground">
          <T>Customer impact</T>
        </dt>
        <dd className="min-w-0 wrap-anywhere">
          <TaskMarkdown
            compact
            environmentId={environmentId}
            text={incident.impact || incident.whatBroke || gt`Impact not yet reported.`}
          />
        </dd>
        <dt className="text-muted-foreground">
          <T>Hotpatch</T>
        </dt>
        <dd className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 wrap-anywhere">
          {patch ? (
            <>
              <span>{patch.summary}</span>
              <span className="text-muted-foreground">
                {patch.confidence
                  ? gt`Confidence: ${{ confidence: patch.confidence }}`
                  : gt`Confidence unreported`}
              </span>
              {patch.active && patch.expiresAt ? (
                <span>{gt`Expires ${{ time: focusTime(patch.expiresAt, true) }}`}</span>
              ) : null}
              {!patch.active ? (
                <span className="text-muted-foreground">
                  <T>Inactive</T>
                </span>
              ) : null}
            </>
          ) : (
            <T>None active</T>
          )}
        </dd>
        <dt className="text-muted-foreground">
          <T>Urgency</T>
        </dt>
        <dd>{urgency}</dd>
      </dl>
      <footer className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
        <Button
          variant="outline"
          size="sm"
          disabled={actions.busy || !actions.canChat}
          onClick={actions.chat}
        >
          <MessageSquareIcon />
          <T>Open chat</T>
        </Button>
        {patch?.wave2TodoId ? (
          <Button variant="ghost-muted" size="sm" onClick={actions.fix}>
            <WorkflowIcon />
            <T>Open fix in Graph</T>
          </Button>
        ) : null}
        {verdict === "needs_human" && actions.canDismiss ? (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {confirm ? (
              <>
                <Button variant="ghost-muted" size="sm" onClick={() => setConfirm(false)}>
                  <T>Cancel</T>
                </Button>
                <Button size="sm" disabled={actions.busy} onClick={actions.dismiss}>
                  <T>Confirm false alarm</T>
                </Button>
              </>
            ) : (
              <Button variant="ghost-muted" size="sm" onClick={() => setConfirm(true)}>
                <T>Dismiss (false alarm)</T>
              </Button>
            )}
          </div>
        ) : null}
      </footer>
    </article>
  );
}

export function CustomerWatchPage() {
  const gt = useGT();
  const back = useNavigateToMainApp();
  const { incident } = useSearch({ from: "/_chat/customer-watch" });
  const servers = useAtomValue(focusEnvironment.servers);
  const all = selectCustomerWatchHistory(servers);
  const active = all.filter(isActiveWatchItem);
  const recent = all.filter((item) => !isActiveWatchItem(item));
  const loading = servers.some((s) => s.status === "loading");
  const fresh = servers.some(
    (s) => s.status === "live" && s.board?.sources.pager.status === "fresh",
  );
  const degradedDetectors = selectDegradedPagerDetectors(servers);
  return (
    <SidebarInset
      {...workspaceAreaProps("customer-watch", 1)}
      className="h-dvh min-h-0 overflow-hidden"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b border-border/70">
        <ShieldAlertIcon aria-hidden className="size-4 text-muted-foreground" />
        <h1 className="flex-1 truncate text-sm font-medium">
          <T>Customer Watch</T>
        </h1>
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={gt`Close Customer Watch`}
          onClick={() => void back()}
        >
          <XIcon />
        </Button>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto max-w-4xl space-y-7 px-4 py-6 sm:px-8">
          {!fresh ? (
            <p role="status" className="text-sm text-muted-foreground">
              {loading
                ? gt`Loading incidents…`
                : gt`Connect to a live server to verify incident status.`}
            </p>
          ) : null}
          {fresh && degradedDetectors.length > 0 ? (
            <div
              role="status"
              className="rounded-lg border border-status-attention/40 bg-status-attention/10 px-3.5 py-2.5 text-xs text-status-attention"
            >
              {degradedDetectors
                .map((d) => (d.detail ? `${d.name}: ${d.detail}` : d.name))
                .join(" · ")}
            </div>
          ) : null}
          {incident && fresh && !loading && !all.some((i) => i.incident.generation === incident) ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>This incident is no longer in the last 24 hours.</T>
            </p>
          ) : null}
          {(
            [
              [gt`Active`, active],
              [gt`Recent · 24 hours`, recent],
            ] as const
          ).map(([title, items]) => (
            <section key={title} className="space-y-3">
              <h2 className="flex items-center gap-2 text-sm font-medium">
                {title}
                <span className="text-xs text-muted-foreground tabular-nums">{items.length}</span>
              </h2>
              {fresh && !items.length ? (
                <div className="flex items-center gap-2 rounded-lg border border-dashed border-border px-4 py-5 text-sm text-muted-foreground">
                  {items === active ? (
                    <>
                      <ShieldCheckIcon className="size-4 text-success-foreground" />
                      <T>No active incidents</T>
                    </>
                  ) : (
                    <T>No recent incidents</T>
                  )}
                </div>
              ) : null}
              {items.map((item) => (
                <IncidentCard
                  key={item.incident.generation + ":" + item.incident.evidenceRev}
                  item={item}
                  selected={incident === item.incident.generation}
                />
              ))}
            </section>
          ))}
        </div>
      </div>
    </SidebarInset>
  );
}
