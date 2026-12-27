// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  formatDigestItemManagerPrompt,
  formatDigestManagerPrompt,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  FactoryDigest,
  FactoryDigestFlow,
  FactoryDigestMess,
  FactoryDigestMessKind,
  FactoryDigestOp,
  FactoryDigestShipped,
} from "@t3tools/contracts/factory";
import {
  CheckIcon,
  CopyIcon,
  FileTextIcon,
  HardHatIcon,
  MessageSquareIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { cn } from "../../../lib/utils";
import { focusEnvironment } from "../../../state/focus";
import { useEnvironmentQuery } from "../../../state/query";
import { PullRequestGlyph } from "../../pullRequest/pullRequestIcons";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { RefreshIcon } from "../../ui/refresh-icon";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";

const windows = [
  { hours: 24, label: "24h" },
  { hours: 72, label: "72h" },
  { hours: 168, label: "7d" },
] as const;
type WindowHours = (typeof windows)[number]["hours"];

const messName: Record<FactoryDigestMessKind, string> = {
  mess_report: "Mess Report",
  release_rollback: "Release rollback",
  evict_main: "Reverted from main",
  emergency: "Emergency",
};

const percent = (value: number) => `${Math.round(value)}%`;
const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const outcomeName = (outcome: string) =>
  outcome.charAt(0).toUpperCase() + outcome.slice(1).replaceAll("_", " ");

type DigestItem = FactoryDigestMess | FactoryDigestShipped | FactoryDigestOp;
interface ItemLinks {
  readonly openChat: (threadId: ThreadId) => void;
  readonly onAskManager: (draft: string) => void;
  readonly askManagerDisabled?: boolean | undefined;
}

/** Where to read more about one entry, and the way to ask about it. */
function ItemActions({
  item,
  openChat,
  onAskManager,
  askManagerDisabled = false,
  children,
}: ItemLinks & { item: DigestItem; children?: ReactNode }) {
  const { threadId, title } = item;
  const prUrl = "prUrl" in item && item.prUrl?.startsWith("https://") ? item.prUrl : null;
  const prNumber = "prNumber" in item ? item.prNumber : null;
  return (
    <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 pt-1 text-xs text-muted-foreground">
      {children}
      {prUrl ? (
        <a
          href={prUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 underline underline-offset-2 tabular-nums hover:text-foreground"
        >
          <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />
          {prNumber === null ? "Pull request" : `#${prNumber}`}
        </a>
      ) : null}
      {threadId ? (
        <button
          type="button"
          aria-label={`Open chat: ${title}`}
          className="inline-flex cursor-pointer items-center gap-1 underline underline-offset-2 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => openChat(threadId)}
        >
          <MessageSquareIcon aria-hidden className="size-3.5" />
          Open chat
        </button>
      ) : null}
      <span className="ms-auto flex">
        <Button
          size="xs"
          variant="outline"
          disabled={askManagerDisabled}
          aria-label={`Ask Factory Manager: ${title}`}
          onClick={() => onAskManager(formatDigestItemManagerPrompt(item))}
        >
          <HardHatIcon />
          Ask Factory Manager
        </Button>
      </span>
    </div>
  );
}

function MessBanner({ messes, ...links }: ItemLinks & { messes: readonly FactoryDigestMess[] }) {
  const loud = messes.some(({ kind }) => kind !== "release_rollback");
  return (
    <section
      data-digest-mess-banner=""
      aria-label="Messes and alerts"
      className={cn(
        "rounded-lg border-2",
        loud ? "border-destructive/60 bg-destructive/10" : "border-warning/50 bg-warning/10",
      )}
    >
      <h2
        className={cn(
          "flex items-center gap-2 px-4 pt-3 text-sm font-semibold",
          loud ? "text-destructive-foreground" : "text-warning-foreground",
        )}
      >
        <TriangleAlertIcon aria-hidden className="size-4 shrink-0" />
        Messes &amp; alerts
        <span className="font-normal tabular-nums">{messes.length}</span>
      </h2>
      <ul className="divide-y divide-foreground/10 px-4 pb-1">
        {messes.map((mess) => {
          const broke = mess.whatBroke?.trim() || null;
          const summary = mess.messSummary?.trim() || null;
          return (
            <li
              key={[mess.kind, mess.taskId, mess.prNumber, mess.title, mess.occurredAt].join("\0")}
              data-digest-mess={mess.kind}
              className="space-y-1.5 py-3 text-sm"
            >
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <Badge variant={mess.kind === "release_rollback" ? "warning" : "destructive"}>
                  {messName[mess.kind]}
                </Badge>
                <h3 dir="auto" className="min-w-0 font-medium wrap-anywhere">
                  {mess.title}
                </h3>
              </div>
              {broke || summary ? (
                <p dir="auto" className="wrap-anywhere">
                  {broke ?? summary}
                </p>
              ) : null}
              {broke && summary && summary !== broke ? (
                <p dir="auto" className="text-xs wrap-anywhere text-muted-foreground">
                  {summary}
                </p>
              ) : null}
              {mess.blastRadius ? (
                <p className="text-xs wrap-anywhere">
                  <span className="text-muted-foreground">Blast radius: </span>
                  <bdi>{mess.blastRadius}</bdi>
                </p>
              ) : null}
              <ItemActions item={mess} {...links}>
                {mess.repo ? <bdi>{mess.repo}</bdi> : null}
                <time dateTime={mess.occurredAt}>{focusTime(mess.occurredAt, true)}</time>
              </ItemActions>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function FlowPulse({ flow }: { flow: FactoryDigestFlow }) {
  const { necessary, avoidable } = flow.humanPauses;
  const segments = [
    ["active", flow.activeSeconds, "bg-success"],
    ["necessary", flow.necessaryHumanWaitSeconds, "bg-info"],
    ["avoidable", flow.avoidableHumanWaitSeconds, "bg-warning"],
    ["other", flow.otherWaitSeconds, "bg-foreground/20"],
  ] as const;
  const human = percent(flow.necessaryHumanWaitPct + flow.avoidableHumanWaitPct);
  const swatch = "me-1.5 inline-block size-2 rounded-full";
  return (
    <section
      data-digest-flow=""
      aria-label="Flow efficiency"
      className="space-y-2.5 rounded-lg border border-border bg-card/70 px-4 py-3 text-xs"
    >
      <h2 className="text-sm font-semibold">Flow efficiency</h2>
      {flow.totalTrackedSeconds > 0 ? (
        <>
          <div aria-hidden className="flex h-2 gap-0.5 overflow-hidden rounded-full">
            {segments.map(([name, seconds, tone]) =>
              seconds > 0 ? (
                <span
                  key={name}
                  data-flow-segment={name}
                  className={cn("min-w-0.5 basis-0", tone)}
                  style={{ flexGrow: seconds }}
                />
              ) : null,
            )}
          </div>
          <dl className="flex flex-wrap gap-x-6 gap-y-2 tabular-nums">
            <div>
              <dt className="text-muted-foreground">
                <span aria-hidden className={cn(swatch, "bg-success")} />
                Active
              </dt>
              <dd className="text-sm font-semibold">{percent(flow.activePct)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Human Wait</dt>
              <dd className="flex flex-wrap items-baseline gap-x-3">
                <span className="text-sm font-semibold">{human}</span>
                <span>
                  <span aria-hidden className={cn(swatch, "bg-info")} />
                  Necessary {percent(flow.necessaryHumanWaitPct)} · {counted(necessary, "pause")}
                </span>
                <span className={cn(avoidable > 0 && "font-medium text-warning-foreground")}>
                  <span aria-hidden className={cn(swatch, "bg-warning")} />
                  Avoidable {percent(flow.avoidableHumanWaitPct)} · {counted(avoidable, "pause")}
                </span>
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                <span aria-hidden className={cn(swatch, "bg-foreground/20")} />
                Other Wait
              </dt>
              <dd className="text-sm font-semibold">{percent(flow.otherWaitPct)}</dd>
            </div>
          </dl>
        </>
      ) : (
        <p className="text-muted-foreground">No tracked time in this window.</p>
      )}
    </section>
  );
}

function FinishedCard({
  item,
  badge,
  children,
  ...links
}: ItemLinks & {
  item: FactoryDigestShipped | FactoryDigestOp;
  badge?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <li
      data-digest-item={item.taskId}
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-card/70 p-3 text-sm"
    >
      <h3 dir="auto" className="font-medium wrap-anywhere">
        {item.title}
      </h3>
      <div className="flex flex-wrap items-center gap-1.5">
        {badge}
        <Badge size="sm" variant="outline">
          {item.priority.toUpperCase()}
        </Badge>
        {item.repo ? (
          <Badge size="sm" variant="outline">
            <bdi>{item.repo}</bdi>
          </Badge>
        ) : null}
        {item.lane ? (
          <Badge size="sm" variant="outline">
            <bdi>{item.lane}</bdi>
          </Badge>
        ) : null}
      </div>
      {children}
      <ItemActions item={item} {...links}>
        <span className="tabular-nums">
          {counted(item.turnsTotal, "turn")}
          {"reviewRounds" in item ? ` · ${counted(item.reviewRounds, "review round")}` : null}
        </span>
        <time dateTime={item.doneAt}>{focusTime(item.doneAt, true)}</time>
      </ItemActions>
    </li>
  );
}

const sectionHeading = "mb-2 flex items-baseline gap-2 text-sm font-semibold";
const sectionCount = "text-xs font-normal text-muted-foreground tabular-nums";
const cards = "grid gap-2 @4xl/digest:grid-cols-2";

function DigestBoard({ digest, ...links }: ItemLinks & { digest: FactoryDigest }) {
  const { messesAndAlerts, shipped, completedOps, flowEfficiency, glanceTelemetry } = digest;
  const { count, p50Seconds, escalatedCount } = glanceTelemetry;
  return (
    <div className="space-y-5">
      {messesAndAlerts.length ? <MessBanner messes={messesAndAlerts} {...links} /> : null}
      <FlowPulse flow={flowEfficiency} />
      {shipped.length ? (
        <section data-digest-shipped="" aria-label="Shipped and verified">
          <h2 className={sectionHeading}>
            Shipped &amp; Verified <span className={sectionCount}>{shipped.length}</span>
          </h2>
          <ul className={cards}>
            {shipped.map((item) => (
              <FinishedCard key={item.taskId} item={item} {...links} />
            ))}
          </ul>
        </section>
      ) : null}
      {completedOps.length ? (
        <section data-digest-ops="" aria-label="Completed ops and investigations">
          <h2 className={sectionHeading}>
            Completed Ops &amp; Investigations{" "}
            <span className={sectionCount}>{completedOps.length}</span>
          </h2>
          <ul className={cards}>
            {completedOps.map((item) => (
              <FinishedCard
                key={item.taskId}
                item={item}
                badge={
                  <Badge size="sm" variant="info">
                    {outcomeName(item.doneOutcome)}
                  </Badge>
                }
                {...links}
              >
                {item.doneReason ? (
                  <p
                    dir="auto"
                    className="line-clamp-4 text-xs wrap-anywhere text-muted-foreground"
                  >
                    {item.doneReason}
                  </p>
                ) : null}
              </FinishedCard>
            ))}
          </ul>
        </section>
      ) : null}
      {shipped.length || completedOps.length ? null : (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          Nothing finished in this window.
        </p>
      )}
      <p
        data-digest-glance=""
        className="truncate border-t border-border pt-3 text-xs text-muted-foreground tabular-nums"
      >
        Stage-1 Glance telemetry: {count} classified · p50{" "}
        {p50Seconds === null ? "n/a" : `${Math.round(p50Seconds)}s`} · {escalatedCount} escalated
      </p>
    </div>
  );
}

/** What the Factory finished lately, what went wrong, and where the time went. */
export function DailyDigestPanel({
  environmentId,
  onOpenChat,
  onAskManager,
  askManagerDisabled = false,
}: {
  environmentId: EnvironmentId;
  onOpenChat: (ref: ScopedThreadRef) => void;
  onAskManager: (draft: string) => void;
  askManagerDisabled?: boolean | undefined;
}) {
  const [windowHours, setWindowHours] = useState<WindowHours>(24);
  const [asText, setAsText] = useState(false);
  const {
    data: digest,
    error,
    isPending,
    refresh,
  } = useEnvironmentQuery(focusEnvironment.digest({ environmentId, input: { windowHours } }));
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: "Couldn’t copy the digest" }),
  });
  const openChat = (threadId: ThreadId) => onOpenChat({ environmentId, threadId });
  return (
    <section
      data-digest-panel=""
      aria-label="Daily digest"
      className="@container/digest flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/80 py-2 pr-(--workspace-gutter-end) pl-(--workspace-gutter-start)">
        <h2 className="text-sm font-semibold">Digest</h2>
        <ToggleGroup
          aria-label="Digest window"
          value={[String(windowHours)]}
          onValueChange={([next]) => {
            const picked = windows.find(({ hours }) => String(hours) === next);
            if (picked) setWindowHours(picked.hours);
          }}
        >
          {windows.map(({ hours, label }) => (
            <Toggle key={hours} value={String(hours)}>
              {label}
            </Toggle>
          ))}
        </ToggleGroup>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Refresh digest"
          disabled={isPending}
          onClick={refresh}
        >
          <RefreshIcon refreshing={isPending} />
        </Button>
        {digest ? (
          <span className="text-xs text-muted-foreground tabular-nums">
            as of {focusTime(digest.generatedAt)}
          </span>
        ) : null}
        <div className="ms-auto flex flex-wrap items-center gap-1.5">
          <Button
            size="sm"
            variant={asText ? "outline" : "ghost"}
            aria-pressed={asText}
            onClick={() => setAsText(!asText)}
          >
            <FileTextIcon />
            View as text
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!digest?.plainText}
            onClick={() => digest && copyToClipboard(digest.plainText)}
          >
            {isCopied ? <CheckIcon /> : <CopyIcon />}
            <span aria-live="polite">{isCopied ? "Copied" : "Copy text"}</span>
          </Button>
          <Button
            size="sm"
            data-digest-ask=""
            disabled={!digest || askManagerDisabled}
            onClick={() => digest && onAskManager(formatDigestManagerPrompt(digest))}
          >
            <HardHatIcon />
            Ask Factory Manager
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto py-4 pr-(--workspace-gutter-end) pl-(--workspace-gutter-start)">
        {error ? (
          <div
            role="alert"
            className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-destructive/30 bg-destructive/8 px-3 py-2 text-sm"
          >
            <span className="min-w-0 flex-1 wrap-anywhere">{error}</span>
            <Button size="sm" variant="outline" disabled={isPending} onClick={refresh}>
              Retry
            </Button>
          </div>
        ) : null}
        {digest ? (
          asText ? (
            <pre
              data-digest-plain-text=""
              className="overflow-x-auto font-mono text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere select-text"
            >
              {digest.plainText}
            </pre>
          ) : (
            <DigestBoard
              digest={digest}
              openChat={openChat}
              onAskManager={onAskManager}
              askManagerDisabled={askManagerDisabled}
            />
          )
        ) : error ? null : (
          <p
            role="status"
            className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground"
          >
            <Spinner size="sm" />
            Loading digest…
          </p>
        )}
      </div>
    </section>
  );
}
