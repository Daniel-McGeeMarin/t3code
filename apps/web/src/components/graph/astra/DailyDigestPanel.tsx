// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  deliveryStageElapsed,
  formatDigestItemManagerPrompt,
  formatDigestManagerPrompt,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime } from "@t3tools/client-runtime/state/focus";
import { landmark } from "@t3tools/client-runtime/state/task-graph";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  FactoryDigest,
  FactoryDigestFlow,
  FactoryDigestMess,
  FactoryDigestMessKind,
  FactoryDigestOp,
  FactoryDigestShipped,
} from "@t3tools/contracts/factory";
import { CheckIcon, CopyIcon, FileTextIcon, HardHatIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";
import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { cn } from "../../../lib/utils";
import { focusEnvironment } from "../../../state/focus";
import { useEnvironmentQuery } from "../../../state/query";
import { PullRequestGlyph } from "../../pullRequest/pullRequestIcons";
import { Button } from "../../ui/button";
import { RefreshIcon } from "../../ui/refresh-icon";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { toneText } from "../../watch/incidentLook";
import { hasTurnChat, openTurnChat } from "../GraphControls";
import type { AstraGraphViewProps } from "./AstraGraphView";
import { NeedsYouCard } from "./FactoryControls";

const windows = [
  { hours: 24, label: "24h", spoken: "24 hours" },
  { hours: 72, label: "72h", spoken: "72 hours" },
  { hours: 168, label: "7d", spoken: "7 days" },
] as const;
export type ReportWindow = (typeof windows)[number]["hours"];
export const reportWindowName = (hours: ReportWindow) =>
  windows.find((window) => window.hours === hours)!.spoken;

export function ReportWindowToggle({
  value,
  onChange,
}: {
  value: ReportWindow;
  onChange: (hours: ReportWindow) => void;
}) {
  return (
    <ToggleGroup
      aria-label="Report window"
      value={[String(value)]}
      onValueChange={([next]) => {
        const picked = windows.find(({ hours }) => String(hours) === next);
        if (picked) onChange(picked.hours);
      }}
    >
      {windows.map(({ hours, label }) => (
        <Toggle key={hours} value={String(hours)}>
          {label}
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

export const messName: Record<FactoryDigestMessKind, string> = {
  mess_report: "Mess report",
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
  /** A summary on another page: shorter rows that say how long ago instead of when. */
  readonly now?: number | undefined;
  readonly openChat: (threadId: ThreadId) => void;
  /** Absent where a report is only a summary and the full one is a press away. */
  readonly onAskManager?: ((draft: string) => void) | undefined;
  readonly askManagerDisabled?: boolean | undefined;
}

function PullRequestLink({ item }: { item: DigestItem }) {
  const url = "prUrl" in item && item.prUrl?.startsWith("https://") ? item.prUrl : null;
  if (!url) return null;
  const number = "prNumber" in item ? item.prNumber : null;
  return (
    <a
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      className="relative z-1 inline-flex items-center gap-1 rounded-sm font-mono underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <PullRequestGlyph.pullRequest aria-hidden className="size-3" />
      {number === null ? "Pull request" : `#${number}`}
    </a>
  );
}

function AskManager({
  item,
  onAskManager,
  askManagerDisabled = false,
}: Omit<ItemLinks, "openChat"> & { item: DigestItem }) {
  if (!onAskManager) return null;
  return (
    <SharedTooltipTrigger
      label="Ask Factory Manager"
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          disabled={askManagerDisabled}
          aria-label={`Ask Factory Manager: ${item.title}`}
          onClick={() => onAskManager(formatDigestItemManagerPrompt(item))}
        />
      }
    >
      <HardHatIcon />
    </SharedTooltipTrigger>
  );
}

function When({ at, now }: { at: string; now: number | undefined }) {
  const elapsed = now === undefined ? null : deliveryStageElapsed(at, now);
  return (
    <time dateTime={at} className="shrink-0 font-mono text-2xs/5 text-secondary-label tabular-nums">
      {elapsed ? `${elapsed} ago` : focusTime(at, true)}
    </time>
  );
}

/**
 * One finished task as a receipt: what landed, where, and how it ended. The whole row opens
 * the chat that did it.
 */
export function ReceiptRow({
  item,
  now,
  openChat,
  ...ask
}: ItemLinks & { item: FactoryDigestShipped | FactoryDigestOp }) {
  const { threadId } = item;
  const shipped = "reviewRounds" in item;
  const reason = "doneReason" in item ? item.doneReason?.trim() : null;
  return (
    <li
      data-digest-item={item.taskId}
      className={cn(
        "relative flex min-w-0 items-start gap-2.5 px-3.5",
        now === undefined ? "py-2.5" : "py-2",
        threadId && "hover:bg-foreground/4",
      )}
    >
      <CheckIcon
        aria-hidden
        strokeWidth={2.5}
        className={cn(
          "mt-0.5 size-3.5 shrink-0",
          shipped ? toneText.live : "text-muted-foreground",
        )}
      />
      <div className="min-w-0 flex-1">
        <h3 dir="auto" className="text-sm/5 font-medium wrap-anywhere">
          {threadId ? (
            <button
              type="button"
              aria-label={`Open chat: ${item.title}`}
              className="cursor-pointer text-start outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
              onClick={() => openChat(threadId)}
            >
              {item.title}
            </button>
          ) : (
            item.title
          )}
        </h3>
        {reason ? (
          <p
            dir="auto"
            className={cn(
              "text-xs/4.5 wrap-anywhere text-secondary-label",
              now === undefined ? "line-clamp-2" : "line-clamp-1",
            )}
          >
            {reason}
          </p>
        ) : null}
        <p className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-2xs/4.5 text-secondary-label tabular-nums">
          <span className={cn(shipped && toneText.live)}>{outcomeName(item.doneOutcome)}</span>
          <PullRequestLink item={item} />
          {item.repo ? (
            <span dir="ltr" className="min-w-0 truncate font-mono">
              {item.repo}
            </span>
          ) : null}
          <span>
            {counted(item.turnsTotal, "turn")}
            {"reviewRounds" in item ? ` · ${counted(item.reviewRounds, "review round")}` : null}
          </span>
        </p>
      </div>
      <When at={item.doneAt} now={now} />
      {ask.onAskManager ? (
        <span className="relative z-1 -my-0.5 flex shrink-0">
          <AskManager item={item} {...ask} />
        </span>
      ) : null}
    </li>
  );
}

/** Something that went wrong and is no longer waiting on an answer, or never was. */
export function MessRow({ mess, now, openChat, ...ask }: ItemLinks & { mess: FactoryDigestMess }) {
  const { threadId } = mess;
  const tone = mess.kind === "release_rollback" ? "attention" : "critical";
  const broke = mess.whatBroke?.trim() || mess.messSummary?.trim() || null;
  const summary = mess.whatBroke?.trim() ? mess.messSummary?.trim() || null : null;
  return (
    <li
      data-digest-mess={mess.kind}
      className={cn(
        "relative flex min-w-0 items-start gap-2.5 px-3.5",
        now === undefined ? "py-2.5" : "py-2",
        threadId && "hover:bg-foreground/4",
      )}
    >
      <TriangleAlertIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0", toneText[tone])} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h3 dir="auto" className="min-w-0 text-sm/5 font-medium wrap-anywhere">
            {threadId ? (
              <button
                type="button"
                aria-label={`Open chat: ${mess.title}`}
                className="cursor-pointer text-start outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                onClick={() => openChat(threadId)}
              >
                {mess.title}
              </button>
            ) : (
              mess.title
            )}
          </h3>
          <span className={cn("text-2xs/4 font-medium", toneText[tone])}>
            {messName[mess.kind]}
          </span>
        </div>
        {broke || mess.blastRadius ? (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-xs/4.5">
            {[
              ["What broke", broke],
              ["Blast radius", mess.blastRadius],
            ].map(([label, value]) =>
              value ? (
                <div key={label} className="col-span-2 grid grid-cols-subgrid">
                  <dt className="text-secondary-label">{label}</dt>
                  <dd dir="auto" className="wrap-anywhere">
                    {value}
                  </dd>
                </div>
              ) : null,
            )}
          </dl>
        ) : null}
        {summary && summary !== broke ? (
          <p dir="auto" className="text-xs/4.5 wrap-anywhere text-secondary-label">
            {summary}
          </p>
        ) : null}
        {mess.repo || mess.prUrl ? (
          <p className="flex min-w-0 flex-wrap items-center gap-x-2.5 text-2xs/4 text-secondary-label">
            <PullRequestLink item={mess} />
            {mess.repo ? (
              <span dir="ltr" className="min-w-0 truncate font-mono">
                {mess.repo}
              </span>
            ) : null}
          </p>
        ) : null}
      </div>
      <When at={mess.occurredAt} now={now} />
      {ask.onAskManager ? (
        <span className="relative z-1 -my-0.5 flex shrink-0">
          <AskManager item={mess} {...ask} />
        </span>
      ) : null}
    </li>
  );
}

/** Where the time went, as one bar and the numbers it stands for. */
export function FlowPulse({
  flow,
  compact = false,
}: {
  flow: FactoryDigestFlow;
  compact?: boolean;
}) {
  const { necessary, avoidable } = flow.humanPauses;
  const segments = [
    ["active", flow.activeSeconds, "bg-(--incident-live)"],
    ["avoidable", flow.avoidableHumanWaitSeconds, "bg-status-attention"],
    [
      "necessary",
      flow.necessaryHumanWaitSeconds,
      compact ? "bg-status-attention" : "bg-foreground/55",
    ],
    ["other", flow.otherWaitSeconds, "bg-foreground/20"],
  ] as const;
  const swatch = "me-1.5 inline-block size-1.5 rounded-full align-middle";
  // Two kinds of waiting on a person matter to the report. The summary adds them up.
  const parts = compact
    ? ([
        ["Agents working", flow.activePct, segments[0][2], null],
        [
          "Waiting on you",
          flow.avoidableHumanWaitPct + flow.necessaryHumanWaitPct,
          segments[1][2],
          null,
        ],
        ["Other waiting", flow.otherWaitPct, segments[3][2], null],
      ] as const)
    : ([
        ["Agents working", flow.activePct, segments[0][2], null],
        ["Waiting on you, avoidable", flow.avoidableHumanWaitPct, segments[1][2], avoidable],
        ["Waiting on you, needed", flow.necessaryHumanWaitPct, segments[2][2], necessary],
        ["Other waiting", flow.otherWaitPct, segments[3][2], null],
      ] as const);
  if (flow.totalTrackedSeconds <= 0)
    return compact ? null : (
      <p data-digest-flow="" className="text-xs text-secondary-label">
        No tracked time in this window.
      </p>
    );
  return (
    <section data-digest-flow="" aria-label="Where the time went" className="space-y-2 text-xs">
      <div aria-hidden className="flex h-1.5 gap-0.5 overflow-hidden rounded-full">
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
      <dl className="flex flex-wrap gap-x-4 gap-y-1 text-2xs/4 text-secondary-label">
        {parts.map(([label, value, tone, pauses]) => (
          <div key={label} className="flex items-baseline gap-1.5">
            <dt>
              <span aria-hidden className={cn(swatch, tone)} />
              {label}
            </dt>
            <dd className="font-mono text-foreground tabular-nums">
              {percent(value)}
              {pauses !== null && !compact ? (
                <span className="font-sans text-secondary-label">
                  {" "}
                  · {counted(pauses, "pause")}
                </span>
              ) : null}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export const reportPanel =
  "divide-y divide-(--incident-line) overflow-hidden rounded-lg border border-(--incident-line) bg-(--incident-panel)";

const sectionHeading = "mb-2 flex items-baseline gap-2 text-sm font-semibold";
const sectionCount = "font-mono text-xs font-normal text-secondary-label tabular-nums";

function DigestBoard({
  digest,
  graph,
  ...links
}: ItemLinks & {
  digest: FactoryDigest;
  graph: Parameters<typeof DailyDigestPanel>[0]["graph"];
}) {
  const { index, commands, onPick, onOpenChat } = graph;
  const { messesAndAlerts, shipped, completedOps, flowEfficiency, glanceTelemetry } = digest;
  const { count, p50Seconds, escalatedCount } = glanceTelemetry;
  const messes = messesAndAlerts.map((mess) => ({
    mess,
    key: [mess.kind, mess.taskId, mess.prNumber, mess.title, mess.occurredAt].join("\0"),
    task: mess.kind === "mess_report" && mess.taskId ? index.tasks.get(mess.taskId) : undefined,
  }));
  // A mess that still waits for its answer takes it here.
  const open = messes.flatMap(({ key, task }) =>
    task?.state === "waiting_human" ? [{ key, task }] : [],
  );
  const closed = messes.filter(({ task }) => task?.state !== "waiting_human");
  return (
    <div className="mx-auto max-w-5xl space-y-7">
      <FlowPulse flow={flowEfficiency} />
      {messes.length ? (
        <section data-digest-mess-banner="" aria-label="What went wrong">
          <h2 className={sectionHeading}>
            What went wrong <span className={sectionCount}>{messes.length}</span>
          </h2>
          <div className="space-y-2">
            {open.map(({ key, task }) => (
              <NeedsYouCard
                key={key}
                node={task}
                commands={commands}
                title={landmark(task)}
                onOpenTask={() => onPick(task.id)}
                onOpenChat={
                  hasTurnChat(task, commands.environmentId)
                    ? () => void openTurnChat(task, commands, onOpenChat)
                    : undefined
                }
              />
            ))}
            {closed.length ? (
              <ul className={reportPanel}>
                {closed.map(({ key, mess }) => (
                  <MessRow key={key} mess={mess} {...links} />
                ))}
              </ul>
            ) : null}
          </div>
        </section>
      ) : null}
      {shipped.length ? (
        <section data-digest-shipped="" aria-label="Shipped and verified">
          <h2 className={sectionHeading}>
            Shipped and verified <span className={sectionCount}>{shipped.length}</span>
          </h2>
          <ul className={reportPanel}>
            {shipped.map((item) => (
              <ReceiptRow key={item.taskId} item={item} {...links} />
            ))}
          </ul>
        </section>
      ) : null}
      {completedOps.length ? (
        <section data-digest-ops="" aria-label="Finished without a code change">
          <h2 className={sectionHeading}>
            Finished without a code change{" "}
            <span className={sectionCount}>{completedOps.length}</span>
          </h2>
          <ul className={reportPanel}>
            {completedOps.map((item) => (
              <ReceiptRow key={item.taskId} item={item} {...links} />
            ))}
          </ul>
        </section>
      ) : null}
      {shipped.length || completedOps.length ? null : (
        <p role="status" className="py-8 text-center text-sm text-secondary-label">
          Nothing finished in this window.
        </p>
      )}
      <p data-digest-glance="" className="truncate text-xs text-muted-foreground tabular-nums">
        First-look triage: {count} alerts classified, median{" "}
        {p50Seconds === null ? "n/a" : `${Math.round(p50Seconds)}s`}, {escalatedCount} escalated
      </p>
    </div>
  );
}

/** What the Factory finished lately, what went wrong, and where the time went. */
export function DailyDigestPanel({
  graph,
  windowHours,
  setWindowHours,
}: {
  graph: Pick<
    AstraGraphViewProps,
    "index" | "commands" | "onPick" | "onOpenChat" | "onAskManager" | "askManagerDisabled"
  >;
  windowHours: ReportWindow;
  setWindowHours: (hours: ReportWindow) => void;
}) {
  const { onOpenChat, onAskManager, askManagerDisabled = false } = graph;
  const { environmentId } = graph.commands;
  const [asText, setAsText] = useState(false);
  const {
    data: digest,
    error,
    isPending,
    refresh,
  } = useEnvironmentQuery(focusEnvironment.digest({ environmentId, input: { windowHours } }));
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onError: () => toastManager.add({ type: "error", title: "Couldn’t copy the report" }),
  });
  const openChat = (threadId: ThreadId) => onOpenChat({ environmentId, threadId });
  return (
    <section
      data-digest-panel=""
      aria-label="Daily report"
      className="@container/digest flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-(--incident-line) py-2 pr-(--workspace-gutter-end) pl-(--workspace-gutter-start)">
        <h2 className="text-sm font-semibold">Daily report</h2>
        <ReportWindowToggle value={windowHours} onChange={setWindowHours} />
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label="Refresh report"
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
              graph={graph}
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
            Loading the report…
          </p>
        )}
      </div>
    </section>
  );
}
