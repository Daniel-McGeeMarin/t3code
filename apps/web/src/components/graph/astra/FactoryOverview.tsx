// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  deliveryPrLink,
  deliveryStageElapsed,
  isReleasePaused,
  lineupHistoryStatus,
  taskProgress,
  taskTurnLabel,
  waitLabel,
} from "@t3tools/client-runtime/state/factory-board";
import { taskNeighbors } from "@t3tools/client-runtime/state/factory-agent-graph";
import { overviewReport } from "@t3tools/client-runtime/state/factory-overview";
import {
  focusPriority,
  focusTime,
  taskPriorityTag,
  type FocusLineupHistoryRow,
} from "@t3tools/client-runtime/state/focus";
import {
  landmark,
  needsTaskDetail,
  phaseLabel,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryDigest } from "@t3tools/contracts/factory";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  MessageSquareIcon,
  PanelRightIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { factoryRosterLabels } from "../../../hooks/useFactoryRoster";
import { cn } from "../../../lib/utils";
import { focusEnvironment } from "../../../state/focus";
import { useEnvironmentQuery } from "../../../state/query";
import { PullRequestGlyph } from "../../pullRequest/pullRequestIcons";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { Skeleton } from "../../ui/skeleton";
import {
  IncidentPill,
  plural,
  ToneDot,
  toneText,
  type IncidentTone,
} from "../../watch/incidentLook";
import { Vital } from "../../watch/ProductionVitalsStrip";
import { TaskAgentGraph } from "../AgentGraph";
import { hasTurnChat, openTurnChat } from "../GraphControls";
import { OwnershipPill } from "../GraphPrimitives";
import { LineupSlots } from "../LineupTray";
import { TaskPriorityPill } from "../TaskPriorityPill";
import type { AstraGraphViewProps } from "./AstraGraphView";
import {
  FlowPulse,
  MessRow,
  ReceiptRow,
  reportPanel,
  ReportWindowToggle,
  reportWindowName,
  type ReportWindow,
} from "./DailyDigestPanel";
import { NeedsYouCard, NewTurnButton, WakeButton } from "./FactoryControls";
import { ownership, type Ownership } from "./factory";
import { DeliveryRail } from "./TurnStatusView";
import type { Entry, Flow, Group } from "./flow";

const focusRing =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";
const RECEIPTS = 6;
const OWNED = 5;
const HISTORY = 6;

function SectionHead({
  title,
  count,
  note,
  children,
}: {
  title: string;
  count?: number | undefined;
  note?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mb-2.5 flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1">
      <h2 className="text-sm font-semibold">{title}</h2>
      {count === undefined ? null : (
        <span className="font-mono text-xs text-secondary-label tabular-nums">{count}</span>
      )}
      {note ? <span className="truncate text-xs text-secondary-label">{note}</span> : null}
      {children ? <div className="ms-auto flex items-center gap-1.5">{children}</div> : null}
    </div>
  );
}

export const byGroup = (flow: Flow, group: Group) =>
  [...flow.entries.values()]
    .filter((entry) => entry.group === group)
    .sort((a, b) => a.task.effectivePriority.localeCompare(b.task.effectivePriority));

/** The state of the Factory as one hairline strip, the way the War Room shows production. */
export function Pulse({
  flow,
  digest,
  windowHours,
  live,
  onBoard,
  compact = false,
}: {
  compact?: boolean;
  flow: Flow;
  digest: FactoryDigest | null;
  windowHours: ReportWindow;
  live: readonly Entry[];
  onBoard: (owner: Ownership) => void;
}) {
  const needs = byGroup(flow, "needs_you");
  const messes = needs.filter(({ task }) => task.pauseKind === "mess_report").length;
  const shipping = live.filter(({ task }) => task.state === "waiting_release");
  const paused = shipping.filter(({ task }) => isReleasePaused(task)).length;
  const queue = flow.sections.find(({ group }) => group === "auto");
  const { running, queued } = flow.factory;
  const owned = byGroup(flow, "crafts").length;
  const jump = (value: number, owner: "escalated" | "auto" | "human", label: string) =>
    value ? (
      <button
        type="button"
        aria-label={label}
        className={cn(
          "-mx-1.5 flex cursor-pointer items-center gap-1.5 rounded-sm px-1.5 hover:bg-foreground/6",
          focusRing,
        )}
        onClick={() => onBoard(owner)}
      >
        {value}
        <ArrowRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
      </button>
    ) : (
      0
    );
  return (
    <section
      aria-label="Factory pulse"
      className="overflow-hidden rounded-lg border border-(--incident-line)"
    >
      <dl className="grid grid-cols-2 gap-px bg-(--incident-line) @2xl/overview:grid-cols-3 @5xl/overview:grid-cols-6">
        <Vital
          compact={compact}
          id="needs-you"
          label="Needs you"
          tone={messes ? "critical" : needs.length ? "attention" : "neutral"}
          value={jump(needs.length, "escalated", `${needs.length} need you. Show them`)}
        >
          {messes
            ? plural(messes, "mess report")
            : needs.length
              ? "Waiting for answers"
              : "All clear"}
        </Vital>
        <Vital
          compact={compact}
          id="owned"
          label="Owned by you"
          value={jump(owned, "human", `${owned} owned by you. Show them`)}
        >
          Moves when you move it
        </Vital>
        <Vital
          compact={compact}
          id="running"
          label="Agents running"
          tone={running ? "live" : "neutral"}
          value={running}
        >
          Working without you
        </Vital>
        <Vital
          compact={compact}
          id="shipping"
          label="Shipping"
          tone={paused ? "attention" : "neutral"}
          value={shipping.length}
        >
          {paused ? `${paused} paused` : "Between review and live"}
        </Vital>
        <Vital
          compact={compact}
          id="queued"
          label="Queued"
          value={jump(queued, "auto", `${queued} queued. Show them`)}
        >
          {queue?.waitingCount
            ? `${queue.waitingCount} waiting on other tasks`
            : "Starts as slots open"}
        </Vital>
        <Vital
          compact={compact}
          id="shipped"
          label="Shipped"
          tone={digest?.shipped.length ? "live" : "neutral"}
          value={digest ? digest.shipped.length : "--"}
        >
          In the last {reportWindowName(windowHours)}
        </Vital>
      </dl>
    </section>
  );
}

export function DailyReport({
  room = RECEIPTS,
  report,
  waiting,
  windowHours,
  setWindowHours,
  openChat,
  onFullReport,
}: {
  /** How many receipts fit. The full report holds the rest. */
  room?: number;
  report: {
    readonly data: FactoryDigest | null;
    readonly error: string | null;
    readonly isPending: boolean;
    readonly refresh: () => void;
  };
  /** Tasks that already ask for an answer on this page. */
  waiting: ReadonlySet<string>;
  windowHours: ReportWindow;
  setWindowHours: (hours: ReportWindow) => void;
  openChat: Parameters<typeof ReceiptRow>[0]["openChat"];
  onFullReport: () => void;
}) {
  const { data: digest, error, isPending, refresh } = report;
  const summary = digest ? overviewReport(digest, waiting, room) : null;
  const now = digest ? Date.parse(digest.generatedAt) : undefined;
  return (
    <section data-overview-report="" aria-label="Daily report" className="min-w-0">
      <SectionHead title="Daily report" count={summary?.finished} note="finished">
        <ReportWindowToggle value={windowHours} onChange={setWindowHours} />
        <Button size="sm" variant="ghost" onClick={onFullReport}>
          Full report
          <ArrowRightIcon />
        </Button>
      </SectionHead>
      {digest && summary ? (
        <div className={reportPanel}>
          {digest.flowEfficiency.totalTrackedSeconds > 0 ? (
            <div className="px-3.5 py-3">
              <FlowPulse flow={digest.flowEfficiency} compact />
            </div>
          ) : null}
          {summary.messes.length ? (
            <ul className="divide-y divide-(--incident-line)">
              {summary.messes.map((mess) => (
                <MessRow
                  key={[mess.kind, mess.taskId, mess.title, mess.occurredAt].join("\0")}
                  mess={mess}
                  now={now}
                  openChat={openChat}
                />
              ))}
            </ul>
          ) : null}
          {summary.receipts.length ? (
            <ul className="divide-y divide-(--incident-line)">
              {summary.receipts.map((item) => (
                <ReceiptRow key={item.taskId} item={item} now={now} openChat={openChat} />
              ))}
            </ul>
          ) : (
            <p role="status" className="px-3.5 py-6 text-center text-xs text-secondary-label">
              Nothing finished in the last {reportWindowName(windowHours)}.
            </p>
          )}
          {summary.more > 0 ? (
            <button
              type="button"
              className={cn(
                "flex w-full cursor-pointer items-center justify-center gap-1.5 px-3.5 py-2 text-xs text-secondary-label hover:bg-foreground/4 hover:text-foreground",
                focusRing,
              )}
              onClick={onFullReport}
            >
              {summary.more} more in the full report
            </button>
          ) : null}
        </div>
      ) : error ? (
        <div
          role="alert"
          className={cn(reportPanel, "flex items-center gap-3 px-3.5 py-3 text-xs")}
        >
          <span className="min-w-0 flex-1 wrap-anywhere text-secondary-label">{error}</span>
          <Button size="xs" variant="outline" disabled={isPending} onClick={refresh}>
            Retry
          </Button>
        </div>
      ) : (
        <div role="status" aria-label="Loading the report">
          <Skeleton shape="card" className="h-64 w-full" />
        </div>
      )}
    </section>
  );
}

/** Every stop that waits for a person. One is open at a time, so the page never becomes a form. */
export function NeedsYou({
  entries,
  graph,
  onAll,
}: {
  entries: readonly Entry[];
  graph: AstraGraphViewProps;
  onAll: () => void;
}) {
  const { commands, onPick, onOpenChat } = graph;
  const [chosen, setChosen] = useState<string | null>(null);
  const [sent, setSent] = useState<{ id: string; title: string; answer: string } | null>(null);
  // While the card is still here it says so itself.
  const confirmed = sent && !entries.some(({ task }) => task.id === sent.id) ? sent : null;
  const loud = entries.toSorted(
    (a, b) =>
      Number(b.task.pauseKind === "mess_report") - Number(a.task.pauseKind === "mess_report"),
  );
  const shown = loud.slice(0, 5);
  const open = shown.some(({ task }) => task.id === chosen) ? chosen : shown[0]?.task.id;
  return (
    <section data-overview-needs-you="" aria-label="Decisions waiting for you" className="min-w-0">
      <SectionHead
        title="Needs you"
        count={entries.length}
        {...(entries.length ? { note: "stopped until you decide" } : {})}
      >
        {loud.length > shown.length ? (
          <Button size="sm" variant="ghost" onClick={onAll}>
            See all
            <ArrowRightIcon />
          </Button>
        ) : null}
      </SectionHead>
      {confirmed ? (
        <div
          role="status"
          data-answer-sent={confirmed.id}
          className="mb-2 flex min-w-0 items-center gap-2 rounded-lg border border-(--incident-line) py-1.5 ps-3.5 pe-1.5 text-xs"
        >
          <CheckIcon aria-hidden className={cn("size-3.5 shrink-0", toneText.live)} />
          <button
            type="button"
            className={cn(
              "min-w-0 flex-1 cursor-pointer truncate rounded-sm text-start",
              focusRing,
            )}
            onClick={() => onPick(confirmed.id)}
          >
            Sent: <bdi className="font-medium">{confirmed.answer}</bdi>
            <span className="text-secondary-label">
              {" "}
              to <bdi>{confirmed.title}</bdi>
            </span>
          </button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Dismiss"
            onClick={() => setSent(null)}
          >
            <XIcon />
          </Button>
        </div>
      ) : null}
      {shown.length ? (
        <div className="space-y-2">
          {shown.map(({ task, owner }) => {
            const chat = !owner && hasTurnChat(task, commands.environmentId);
            const mess = task.pauseKind === "mess_report";
            return (
              <div key={task.id}>
                {/* A closed card keeps its draft, so it is hidden and not removed. */}
                <div hidden={task.id !== open}>
                  <NeedsYouCard
                    node={task}
                    commands={commands}
                    locked={!!owner}
                    title={landmark(task)}
                    onOpenTask={() => onPick(task.id)}
                    onSent={(answer) => setSent({ id: task.id, title: landmark(task), answer })}
                    onOpenChat={
                      chat ? () => void openTurnChat(task, commands, onOpenChat) : undefined
                    }
                  />
                </div>
                {task.id === open ? null : (
                  <button
                    type="button"
                    aria-expanded={false}
                    data-needs-you-closed={task.id}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-lg border border-(--incident-line) bg-(--incident-panel) px-3.5 py-2.5 text-start text-xs hover:border-foreground/30 hover:bg-(--incident-well)",
                      focusRing,
                    )}
                    onClick={() => setChosen(task.id)}
                  >
                    <ToneDot tone={mess ? "critical" : "attention"} />
                    <bdi className="min-w-0 flex-1 truncate font-medium">{landmark(task)}</bdi>
                    {mess ? (
                      <span className={cn("shrink-0 text-2xs", toneText.critical)}>
                        Mess report
                      </span>
                    ) : null}
                    <ChevronDownIcon
                      aria-hidden
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                  </button>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <p
          role="status"
          className="flex items-center gap-2 rounded-lg border border-(--incident-line) px-3.5 py-3 text-xs text-secondary-label"
        >
          <CheckIcon aria-hidden className={cn("size-3.5", toneText.live)} />
          Nothing is waiting on you.
        </p>
      )}
    </section>
  );
}

function OwnedByYou({
  entries,
  graph,
  onAll,
}: {
  entries: readonly Entry[];
  graph: AstraGraphViewProps;
  onAll: () => void;
}) {
  const { commands, onPick, onOpenChat } = graph;
  const shown = entries.slice(0, OWNED);
  return (
    <section data-overview-owned="" aria-label="Owned by you" className="min-w-0">
      <SectionHead title="Owned by you" count={entries.length} note="moves when you move it">
        {entries.length > shown.length ? (
          <Button size="sm" variant="ghost" onClick={onAll}>
            See all
            <ArrowRightIcon />
          </Button>
        ) : null}
      </SectionHead>
      {shown.length ? (
        <ul className={reportPanel}>
          {shown.map(({ task, blockers, owner }) => (
            <li
              key={task.id}
              className="relative flex min-w-0 items-center gap-2.5 px-3.5 py-2 hover:bg-foreground/4"
            >
              <TaskPriorityPill
                tag={taskPriorityTag(focusPriority(task.effectivePriority), task.kind === "errand")}
              />
              <button
                type="button"
                className="min-w-0 flex-1 cursor-pointer text-start outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                onClick={() => onPick(task.id)}
              >
                <bdi className="block truncate text-xs/4.5 font-medium">{landmark(task)}</bdi>
                <span className="block truncate text-2xs/4 text-secondary-label">
                  {task.state || blockers.length
                    ? taskProgress(task, blockers.length).headline
                    : task.threadId
                      ? "Has a chat"
                      : "Not started yet"}
                </span>
              </button>
              {!owner && hasTurnChat(task, commands.environmentId) ? (
                <span className="relative z-1 flex">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Open chat for ${landmark(task)}`}
                    onClick={() => void openTurnChat(task, commands, onOpenChat)}
                  >
                    <MessageSquareIcon />
                  </Button>
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded-lg border border-(--incident-line) px-3.5 py-3 text-xs text-secondary-label">
          You hold no Factory tasks.
        </p>
      )}
    </section>
  );
}

const liveTone = (task: Task): IncidentTone =>
  isReleasePaused(task) ? "attention" : task.state === "sleeping" ? "neutral" : "live";

/** One live task as its agents: the graph, and the ways into the task and its chat. */
export function LiveTask({
  entry,
  graph,
  flow,
  full: whole = false,
}: {
  entry: Entry;
  graph: AstraGraphViewProps;
  flow: Flow;
  /** On a page of its own the task also shows its release milestones and what counts as done. */
  full?: boolean;
}) {
  const { commands, index, onPick, onOpenChat, readOnly } = graph;
  const { environmentId } = commands;
  const { task: listed, blockers, owner } = entry;
  const detail = useEnvironmentQuery(
    needsTaskDetail(listed)
      ? focusEnvironment.getTask({
          environmentId,
          input: { environmentId, nodeId: listed.id },
        })
      : null,
  );
  const full = detail.data?.node;
  const task: Task = full?.turns?.length ? { ...listed, turns: full.turns } : listed;
  const acceptance = (full ?? listed).acceptance?.trim();
  const { headline, detail: asked } = taskProgress(task, blockers.length);
  const pr = deliveryPrLink(task);
  const links = taskNeighbors(task, (id) => index.tasks.get(id), blockers);
  const chat = !owner && hasTurnChat(task, environmentId);
  return (
    <div className="flex min-w-0 flex-col gap-4 p-4" data-live-task={task.id}>
      <div className="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-72">
          <div className="flex min-w-0 items-center gap-2">
            <h3 dir="auto" className="min-w-0 truncate text-sm/6 font-semibold">
              {landmark(task)}
            </h3>
            <OwnershipPill owner={ownership(task)} />
          </div>
          <p className="truncate text-xs/4.5 text-secondary-label" dir="auto">
            {task.state ? headline : phaseLabel(entry.phase)}
            {task.project ? <bdi> · {task.project}</bdi> : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {pr ? (
            <a
              href={pr.url}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(
                "inline-flex h-7 items-center gap-1.5 rounded-md border border-(--incident-line) bg-(--incident-well) px-2 font-mono text-xs tabular-nums hover:border-foreground/30",
                focusRing,
              )}
            >
              <PullRequestGlyph.pullRequest aria-hidden className="size-3.5" />
              {pr.number === null ? "PR" : `#${pr.number}`}
            </a>
          ) : null}
          {owner || readOnly ? null : <WakeButton node={task} commands={commands} />}
          {chat ? (
            <Button
              size="sm"
              variant="outline"
              disabled={commands.busy}
              onClick={() => void openTurnChat(task, commands, onOpenChat)}
            >
              <MessageSquareIcon />
              Open chat
            </Button>
          ) : null}
          <Button size="sm" variant="ghost" onClick={() => onPick(task.id)}>
            <PanelRightIcon />
            Details
          </Button>
        </div>
      </div>
      <TaskAgentGraph
        key={task.id}
        task={task}
        environmentId={environmentId}
        upstream={links.upstream}
        downstream={links.downstream}
        onOpenChat={onOpenChat}
        onPickTask={onPick}
      >
        {asked ? (
          <p
            dir="auto"
            className="mt-2 line-clamp-3 ps-3.5 text-xs/4.5 wrap-anywhere text-secondary-label"
          >
            {asked}
          </p>
        ) : null}
      </TaskAgentGraph>
      {flow.deadlines.get(task.id) === "overdue" && task.deadlineAt ? (
        <p className={cn("text-xs", toneText.critical)}>
          Overdue since {focusTime(task.deadlineAt, true)}
        </p>
      ) : null}
      {whole && task.state === "waiting_release" && !task.waitOnTasks?.length ? (
        <DeliveryRail task={task} />
      ) : null}
      {whole && acceptance ? (
        <section className="space-y-1 border-t border-(--incident-line) pt-4">
          <h4 className="text-xs font-semibold">Acceptance criteria</h4>
          <p dir="auto" className="max-w-[72ch] text-xs/5 wrap-anywhere text-secondary-label">
            {acceptance}
          </p>
        </section>
      ) : null}
    </div>
  );
}

export function LiveWork({
  entries,
  graph,
  flow,
  onQueue,
}: {
  entries: readonly Entry[];
  graph: AstraGraphViewProps;
  flow: Flow;
  onQueue: () => void;
}) {
  const [chosen, setChosen] = useState<string | null>(null);
  const current = entries.find(({ task }) => task.id === chosen) ?? entries[0];
  const queue = flow.sections.find(({ group }) => group === "auto");
  const parked = flow.sections.find(({ group }) => group === "parked")?.count ?? 0;
  const ready = queue ? queue.count - queue.waitingCount : 0;
  const summary = [
    `${ready} queued to start`,
    ...(queue?.waitingCount ? [`${queue.waitingCount} waiting on other tasks`] : []),
    ...(parked ? [`${parked} parked`] : []),
  ].join(", ");
  return (
    <section data-overview-live="" aria-label="Autonomous work" className="min-w-0">
      <SectionHead
        title="Running without you"
        count={entries.length}
        note="press any agent to open its chat"
      />
      <div className="overflow-hidden rounded-lg border border-(--incident-line) bg-(--incident-panel)/40">
        {current ? (
          <div className="grid @4xl/overview:grid-cols-[15.5rem_minmax(0,1fr)]">
            {/* Beside the graph, the list scrolls inside its height instead of setting it. */}
            <div className="relative min-w-0 border-(--incident-line) bg-(--incident-panel) @max-4xl/overview:border-b @4xl/overview:min-h-64 @4xl/overview:border-e">
              <ul
                aria-label="Live tasks"
                className="max-h-60 overflow-y-auto overscroll-contain p-1.5 @4xl/overview:absolute @4xl/overview:inset-0 @4xl/overview:max-h-none"
              >
                {entries.map(({ task }) => {
                  const on = task.id === current.task.id;
                  const paused = isReleasePaused(task);
                  return (
                    <li key={task.id}>
                      <button
                        type="button"
                        data-live-row={task.id}
                        aria-current={on || undefined}
                        className={cn(
                          "flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md px-2.5 py-2 text-start hover:bg-foreground/4 aria-[current]:bg-foreground/8",
                          focusRing,
                        )}
                        onClick={() => setChosen(task.id)}
                      >
                        <ToneDot tone={liveTone(task)} className="mt-1.5" />
                        <span className="min-w-0 flex-1">
                          <bdi className="block truncate text-xs/4.5 font-medium">
                            {landmark(task)}
                          </bdi>
                          <span
                            className={cn(
                              "block truncate text-2xs/4 tabular-nums",
                              paused ? toneText.attention : "text-secondary-label",
                            )}
                          >
                            {task.state === "waiting_release"
                              ? waitLabel(task)
                              : task.state === "sleeping"
                                ? "Sleeping"
                                : (taskTurnLabel(task) ?? "Working")}
                          </span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
            <LiveTask entry={current} graph={graph} flow={flow} />
          </div>
        ) : (
          <p role="status" className="px-4 py-6 text-center text-xs text-secondary-label">
            No agent is running. Queued work starts by itself as slots open.
          </p>
        )}
        <button
          type="button"
          data-overview-queue=""
          className={cn(
            "flex w-full cursor-pointer items-center gap-2 border-t border-(--incident-line) bg-(--incident-panel) px-4 py-2 text-start text-xs text-secondary-label hover:bg-(--incident-well) hover:text-foreground",
            focusRing,
          )}
          onClick={onQueue}
        >
          <span className="min-w-0 flex-1 truncate tabular-nums">{summary}</span>
          Open the queue
          <ArrowRightIcon aria-hidden className="size-3.5" />
        </button>
      </div>
    </section>
  );
}

const historyTone = {
  success: "live",
  info: "live",
  warning: "attention",
  muted: "neutral",
} as const satisfies Record<string, IncidentTone>;

/** What has held a lineup slot and left it, newest first, with the way back in. */
function LineupHistory({
  rows,
  graph,
}: {
  rows: readonly FocusLineupHistoryRow[];
  graph: AstraGraphViewProps;
}) {
  const { commands, lineup, onPick, onOpenChat, readOnly } = graph;
  const [now] = useState(() => Date.now());
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const shown = all ? rows : rows.slice(0, HISTORY);
  const chatOf = (row: FocusLineupHistoryRow, fallback: EnvironmentId) =>
    row.threadId ? { environmentId: row.environmentId ?? fallback, threadId: row.threadId } : null;
  return (
    <section data-overview-history="" aria-label="Lineup history" className="min-w-0">
      <SectionHead title="Lineup history" count={rows.length} />
      {shown.length ? (
        <ul className={reportPanel}>
          {shown.map((row) => {
            const status = lineupHistoryStatus(row);
            const title = landmark(row);
            const chat = chatOf(row, commands.environmentId);
            return (
              <li
                key={row.nodeId}
                data-lineup-history={row.nodeId}
                className="relative flex min-w-0 items-center gap-2.5 px-3.5 py-2 hover:bg-foreground/4"
              >
                <span className="flex w-20 shrink-0">
                  <IncidentPill tone={historyTone[status.tone]} title={status.detail}>
                    {status.label}
                  </IncidentPill>
                </span>
                <button
                  type="button"
                  className="min-w-0 flex-1 cursor-pointer truncate text-start text-xs/5 font-medium outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                  onClick={() => (chat ? onOpenChat(chat) : onPick(row.nodeId))}
                >
                  <bdi>{title}</bdi>
                </button>
                <time
                  dateTime={row.lastActivityAt}
                  className="shrink-0 font-mono text-2xs text-secondary-label tabular-nums"
                >
                  {deliveryStageElapsed(row.lastActivityAt, now)} ago
                </time>
                {readOnly ? null : (
                  <span className="relative z-1 flex shrink-0 justify-end">
                    {row.state === "done" ? (
                      <NewTurnButton
                        iconOnly
                        taskId={row.nodeId}
                        commands={commands}
                        onOpen={() => onPick(row.nodeId)}
                      />
                    ) : (
                      <SharedTooltipTrigger
                        label={factoryRosterLabels.readd}
                        render={
                          <Button
                            size="icon-xs"
                            variant="ghost-muted"
                            aria-label={`${factoryRosterLabels.readd}: ${title}`}
                            disabled={busy !== null}
                            onClick={() => {
                              setBusy(row.nodeId);
                              void lineup
                                .readd(row.nodeId, {
                                  state: row.state,
                                  environmentId: row.factoryEnvironmentId,
                                  revision: row.revision,
                                })
                                .finally(() => setBusy(null));
                            }}
                          />
                        }
                      >
                        <RotateCcwIcon />
                      </SharedTooltipTrigger>
                    )}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-lg border border-(--incident-line) px-3.5 py-3 text-xs text-secondary-label">
          {factoryRosterLabels.lineupHistoryEmpty}
        </p>
      )}
      {rows.length > HISTORY ? (
        <div className="mt-1.5 flex justify-center">
          <Button size="xs" variant="ghost-muted" onClick={() => setAll(!all)}>
            {all ? "Show fewer" : `Show all ${rows.length}`}
          </Button>
        </div>
      ) : null}
    </section>
  );
}

export const liveRank = (task: Task) =>
  task.state === "sleeping" ? 2 : task.state === "waiting_release" ? 1 : 0;

/**
 * The Opus design, and the sections the Hybrid builds on. The Factory on one page: the
 * report and the live agents are the Factory's side; the decisions and the tasks a person
 * holds are theirs. Nothing here has to be asked for.
 */
export function FactoryOverview({
  graph,
  flow,
  addToLineup,
  windowHours,
  setWindowHours,
  onFullReport,
  onBoard,
}: {
  graph: AstraGraphViewProps;
  flow: Flow;
  addToLineup: (task: Task) => void;
  windowHours: ReportWindow;
  setWindowHours: (hours: ReportWindow) => void;
  onFullReport: () => void;
  onBoard: (owner: Ownership) => void;
}) {
  const { environmentId } = graph.commands;
  const report = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours } }),
  );
  const needs = byGroup(flow, "needs_you");
  const owned = byGroup(flow, "crafts");
  const live = byGroup(flow, "active").sort((a, b) => liveRank(a.task) - liveRank(b.task));
  return (
    <div
      role="region"
      aria-label="Factory overview"
      data-factory-overview=""
      tabIndex={0}
      className="@container/overview scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain outline-none"
    >
      <div className="mx-auto max-w-[84rem] space-y-6 px-4 pt-4 pb-12 @3xl/overview:px-6">
        <Pulse
          flow={flow}
          digest={report.data}
          windowHours={windowHours}
          live={live}
          onBoard={onBoard}
        />
        <div className="grid gap-x-6 gap-y-7 @4xl/overview:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <DailyReport
            report={report}
            waiting={new Set(needs.map(({ task }) => task.id))}
            windowHours={windowHours}
            setWindowHours={setWindowHours}
            openChat={(threadId) => graph.onOpenChat({ environmentId, threadId })}
            onFullReport={onFullReport}
          />
          <NeedsYou entries={needs} graph={graph} onAll={() => onBoard("escalated")} />
        </div>
        <LiveWork entries={live} graph={graph} flow={flow} onQueue={() => onBoard("auto")} />
        <div className="grid gap-x-6 gap-y-7 @4xl/overview:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-7">
            <LineupSlots graph={graph} flow={flow} add={addToLineup} />
            <OwnedByYou entries={owned} graph={graph} onAll={() => onBoard("human")} />
          </div>
          <LineupHistory rows={graph.lineup.history} graph={graph} />
        </div>
      </div>
    </div>
  );
}
