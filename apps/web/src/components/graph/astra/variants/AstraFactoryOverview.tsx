// oxlint-disable t3code/no-untranslated-copy -- Factory shares English copy across chat and board.
import {
  deliveryPrLink,
  lineupHistoryStatus,
  taskStateName,
  taskTurnLabel,
  turnThread,
  waitLabel,
} from "@t3tools/client-runtime/state/factory-board";
import { focusRowKey, focusTime, rosterHasOpenSlot } from "@t3tools/client-runtime/state/focus";
import {
  graphIndex,
  landmark,
  mergeTaskPages,
  needsTaskDetail,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  HistoryIcon,
  PinIcon,
  PlusIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { cn } from "../../../../lib/utils";
import { focusEnvironment } from "../../../../state/focus";
import { useEnvironmentQuery } from "../../../../state/query";
import { PullRequestGlyph } from "../../../pullRequest/pullRequestIcons";
import { Button } from "../../../ui/button";
import { Input } from "../../../ui/input";
import { IncidentPill, ToneDot } from "../../../watch/incidentLook";
import { LineupSlots } from "../../LineupTray";
import { OwnershipPill } from "../../GraphPrimitives";
import type { AstraGraphViewProps, FactoryView } from "../AstraGraphView";
import { NeedsYouCard, NewTurnButton } from "../FactoryControls";
import type { Ownership } from "../factory";
import type { Entry, Flow } from "../flow";
import { AstraAgentGraph } from "./AstraAgentGraph";

type Graph = AstraGraphViewProps;
type Show = (view: FactoryView) => void;
const heading = "flex items-center gap-2 text-base font-semibold tracking-tight";
const count = "font-mono text-xs font-normal text-secondary-label tabular-nums";
const row =
  "flex min-w-0 w-full cursor-pointer items-center gap-2.5 rounded-md py-2 text-start text-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

function DailyReport({ graph, show }: { graph: Graph; show: Show }) {
  const { environmentId } = graph.data;
  const { data, error, refresh } = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours: 24 } }),
  );
  const flow = data?.flowEfficiency;
  const finished = [...(data?.shipped ?? []), ...(data?.completedOps ?? [])].toSorted((a, b) =>
    b.doneAt.localeCompare(a.doneAt),
  );
  const segments = flow
    ? ([
        ["Active", flow.activePct, "bg-(--incident-live)"],
        [
          "Human wait",
          flow.necessaryHumanWaitPct + flow.avoidableHumanWaitPct,
          "bg-status-attention",
        ],
        ["Other wait", flow.otherWaitPct, "bg-foreground/25"],
      ] as const)
    : [];
  return (
    <section aria-label="Daily report" className="space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold tracking-tight">Daily report</h2>
        <Button size="sm" variant="ghost-muted" onClick={() => show("digest")}>
          Last 24 hours <ArrowRightIcon />
        </Button>
      </header>
      {error && (
        <p role="alert" className="text-xs text-status-attention">
          {error}{" "}
          <Button size="xs" variant="outline" onClick={refresh}>
            Retry
          </Button>
        </p>
      )}
      {data && flow ? (
        <>
          <div className="space-y-3 rounded-xl border border-(--incident-line) bg-(--incident-panel) p-4">
            <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2">
              <h3 className="me-auto text-xs font-medium text-secondary-label">Flow pulse</h3>
              {segments.map(([label, value, color]) => (
                <span
                  key={label}
                  className="inline-flex items-center gap-1.5 text-xs text-secondary-label"
                >
                  <span className={cn("size-1.5 rounded-full", color)} />
                  {label}
                  <strong className="font-mono text-foreground tabular-nums">
                    {flow.totalTrackedSeconds ? Math.round(value) + "%" : "--"}
                  </strong>
                </span>
              ))}
            </div>
            <div
              className="flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-(--incident-well)"
              aria-hidden
            >
              {segments.map(
                ([label, value, color]) =>
                  value > 0 && <span key={label} className={color} style={{ flexGrow: value }} />,
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-secondary-label">
              <span>
                <strong className="font-mono text-sm text-foreground">{data.shipped.length}</strong>{" "}
                shipped &amp; verified
              </span>
              <span>
                <strong className="font-mono text-sm text-foreground">
                  {data.completedOps.length}
                </strong>{" "}
                ops completed
              </span>
              {data.messesAndAlerts.length > 0 && (
                <button
                  type="button"
                  className="ms-auto cursor-pointer text-status-attention hover:underline"
                  onClick={() => show("digest")}
                >
                  {data.messesAndAlerts.length}{" "}
                  {data.messesAndAlerts.length === 1 ? "alert" : "alerts"}
                </button>
              )}
            </div>
          </div>
          <div>
            <h3 className="mb-1 text-xs font-medium text-secondary-label">Latest receipts</h3>
            {finished.slice(0, 4).map((item) => {
              const pr = "prUrl" in item ? deliveryPrLink(item) : null;
              const Icon = pr ? PullRequestGlyph.merged : CheckIcon;
              return (
                <div
                  key={item.taskId}
                  className="flex items-center gap-3 border-b border-(--incident-line) last:border-0"
                >
                  <button
                    type="button"
                    className={row}
                    onClick={() =>
                      item.threadId
                        ? graph.onOpenChat({ environmentId, threadId: item.threadId })
                        : graph.onPick(item.taskId)
                    }
                  >
                    <Icon className="size-3.5 shrink-0 text-(--incident-live)" />
                    <bdi className="min-w-0 flex-1 truncate">{item.title}</bdi>
                    <bdi className="hidden max-w-32 truncate font-mono text-2xs text-secondary-label @4xl/graph:block">
                      {item.repo}
                    </bdi>
                  </button>
                  {pr && (
                    <a
                      className="flex shrink-0 items-center gap-1 font-mono text-xs text-secondary-label hover:text-foreground hover:underline"
                      target="_blank"
                      rel="noopener noreferrer"
                      href={pr.url}
                    >
                      {pr.number ? `#${pr.number}` : "PR"}
                      <ArrowUpRightIcon className="size-3" />
                    </a>
                  )}
                  <time
                    className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums"
                    dateTime={item.doneAt}
                  >
                    {focusTime(item.doneAt)}
                  </time>
                </div>
              );
            })}
            {!finished.length && (
              <p className="py-2 text-sm text-muted-foreground">
                Nothing finished in the last 24 hours.
              </p>
            )}
          </div>
        </>
      ) : (
        !error && (
          <p role="status" className="text-sm text-secondary-label">
            Loading receipts…
          </p>
        )
      )}
    </section>
  );
}

function NextInLineup({ graph }: { graph: Graph }) {
  const { lineup, readOnly, onPick, onOpenChat } = graph;
  const [expanded, setExpanded] = useState(false);
  const rows = lineup.queue.filter(
    (item) => item.kind === "thread" || item.environmentId === graph.data.environmentId,
  );
  if (!rows.length) return null;
  return (
    <section className="space-y-2 border-t border-(--incident-line) pt-5">
      <h2 className={heading}>
        Next in lineup <span className={count}>{rows.length}</span>
      </h2>
      <p className="text-xs text-secondary-label">
        Pinned first, then ranked automatically. Adding a task keeps its current owner.
      </p>
      <ul className="divide-y divide-(--incident-line)">
        {(expanded ? rows : rows.slice(0, 6)).map((item) => {
          const title = item.kind === "task" ? landmark(item) : item.thread.title;
          return (
            <li key={focusRowKey(item)} className="flex items-center gap-2 py-1">
              <button
                type="button"
                className={row}
                onClick={() =>
                  item.kind === "task"
                    ? onPick(item.nodeId)
                    : onOpenChat({
                        environmentId: item.thread.environmentId,
                        threadId: item.thread.id,
                      })
                }
              >
                {item.queuePinned && (
                  <PinIcon aria-label="Pinned" className="size-3.5 shrink-0 text-secondary-label" />
                )}
                <bdi className="truncate">{title}</bdi>
                <ArrowUpRightIcon className="size-3.5 shrink-0 text-secondary-label" />
              </button>
              {!readOnly &&
                rosterHasOpenSlot(lineup.roster) &&
                !(item.kind === "task" && item.parked) && (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`Add ${title} to lineup`}
                    onClick={() => lineup.add(item.rosterKey)}
                  >
                    <PlusIcon />
                    Lineup
                  </Button>
                )}
            </li>
          );
        })}
      </ul>
      {rows.length > 6 && (
        <Button size="xs" variant="ghost-muted" onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer" : `Show ${rows.length - 6} more`}
        </Button>
      )}
    </section>
  );
}

function History({
  graph,
  onViewAll,
}: {
  graph: Graph;
  /** Present on the overview, which lists only the latest few. */
  onViewAll?: () => void;
}) {
  const compact = onViewAll !== undefined;
  const [search, setSearch] = useState("");
  const { lineup, commands } = graph;
  const history = lineup.history.filter(
    (item) => item.factoryEnvironmentId === graph.data.environmentId,
  );
  const rows = history.filter((item) =>
    landmark(item).toLowerCase().includes(search.toLowerCase().trim()),
  );
  return (
    <section className="min-w-0 space-y-3">
      <header className="flex items-center justify-between gap-2">
        <h2 className={heading}>
          <HistoryIcon className="size-4 text-secondary-label" />
          Lineup history <span className={count}>{history.length}</span>
        </h2>
        {onViewAll && (
          <Button variant="ghost-muted" size="xs" onClick={onViewAll}>
            View all <ArrowRightIcon />
          </Button>
        )}
      </header>
      {!compact && history.length > 4 && (
        <Input
          type="search"
          size="sm"
          aria-label="Search lineup history"
          placeholder="Search lineup history"
          value={search}
          onChange={(e) => setSearch(e.currentTarget.value)}
        />
      )}
      <ul className="divide-y divide-(--incident-line)">
        {(compact ? rows.slice(0, 3) : rows).map((item) => {
          const status = lineupHistoryStatus(item);
          const title = landmark(item);
          const pick = () => graph.onPick(item.nodeId);
          return (
            <li key={item.nodeId} className="flex min-w-0 items-center gap-2 py-1">
              <button
                type="button"
                className={cn(row, "flex-1")}
                onClick={() =>
                  item.threadId && item.environmentId
                    ? graph.onOpenChat({
                        environmentId: item.environmentId,
                        threadId: item.threadId,
                      })
                    : pick()
                }
              >
                <span className="min-w-0 flex-1">
                  <bdi className="block truncate">{title}</bdi>
                  <span className="flex items-center gap-2 pt-1 text-xs text-secondary-label">
                    <ToneDot
                      tone={
                        status.tone === "warning"
                          ? "attention"
                          : status.tone === "success"
                            ? "live"
                            : "neutral"
                      }
                    />
                    {status.detail || status.label}
                    <time className={count} dateTime={item.lastActivityAt}>
                      {focusTime(item.lastActivityAt, true)}
                    </time>
                  </span>
                </span>
              </button>
              {!graph.readOnly &&
                !compact &&
                (item.state === "done" ? (
                  <NewTurnButton taskId={item.nodeId} commands={commands} onOpen={pick} />
                ) : (
                  <Button
                    size="xs"
                    variant="outline"
                    aria-label={`Restore ${title} to lineup`}
                    onClick={() =>
                      void lineup.readd(item.nodeId, {
                        state: item.state,
                        revision: item.revision,
                        environmentId: item.factoryEnvironmentId,
                      })
                    }
                  >
                    <RotateCcwIcon />
                    Restore
                  </Button>
                ))}
            </li>
          );
        })}
      </ul>
      {!rows.length && (
        <p className="text-xs text-secondary-label">
          {history.length ? "No matching tasks." : "Tasks appear here when they leave your lineup."}
        </p>
      )}
    </section>
  );
}

/** The lineup's slots and what would take the next one, beside everything that has left it. */
export function LineupHistoryView({
  graph,
  flow,
  toggleLineup,
}: {
  graph: Graph;
  flow: Flow;
  toggleLineup: (task: Task) => void;
}) {
  return (
    <>
      <div className="min-w-0 space-y-6">
        <LineupSlots graph={graph} flow={flow} add={toggleLineup} />
        <NextInLineup graph={graph} />
      </div>
      <History graph={graph} />
    </>
  );
}

/** Every task an agent holds or a release carries. The picked one shows beside it. */
export function RunningRail({
  entries,
  selected,
  onSelect,
}: {
  entries: readonly Entry[];
  selected: string | undefined;
  onSelect: (id: string) => void;
}) {
  return (
    <section aria-label="Running and shipping" className="min-w-0">
      <h2 className={heading}>Running &amp; shipping</h2>
      <ul className="mt-3 space-y-1">
        {entries.map(({ task }) => (
          <li key={task.id}>
            <button
              type="button"
              data-running-task={task.id}
              aria-pressed={task.id === selected}
              className={cn(row, "px-3 py-3 aria-pressed:bg-(--incident-well)")}
              onClick={() => onSelect(task.id)}
            >
              <ToneDot tone={task.state === "running" ? "live" : "neutral"} />
              <span className="min-w-0 flex-1">
                <bdi className="block truncate font-medium">{landmark(task)}</bdi>
                <span className="text-xs text-secondary-label">
                  {task.state === "waiting_release"
                    ? waitLabel(task)
                    : task.state
                      ? (taskTurnLabel(task) ?? taskStateName[task.state])
                      : "In progress"}
                </span>
              </span>
              <ChevronRightIcon className="size-4 text-secondary-label" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A page of the Factory with its columns set by what it shows. */
export function FactoryColumns({
  page,
  slimRail = false,
  children,
}: {
  page: "overview" | "live" | "lineup";
  /** Leaves the task beside the rail room for a graph three columns wide. */
  slimRail?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-factory-page={page}
      className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both"
    >
      <div
        className={cn(
          "mx-auto grid max-w-[88rem] gap-6 p-4 @3xl/graph:p-6 @5xl/graph:gap-9 @7xl/graph:p-8",
          page === "live" && slimRail
            ? "@3xl/graph:grid-cols-[15rem_minmax(0,1fr)] @5xl/graph:gap-6"
            : page === "live"
              ? "@3xl/graph:grid-cols-[minmax(15rem,0.75fr)_minmax(0,2fr)]"
              : page === "lineup"
                ? "@3xl/graph:grid-cols-2"
                : "@3xl/graph:grid-cols-[minmax(0,1.55fr)_minmax(20rem,1fr)]",
        )}
      >
        {children}
      </div>
    </div>
  );
}

interface Props {
  graph: Graph;
  flow: Flow;
  view: Exclude<FactoryView, "board" | "digest">;
  show: Show;
  toggleLineup: (task: Task) => void;
  filterByOwner: (owner: Ownership) => void;
}

/** The Astra design: report and decisions above the fold, and a page each for agents and the lineup. */
export function AstraFactoryOverview({
  graph,
  flow,
  view,
  show,
  toggleLineup,
  filterByOwner,
}: Props) {
  const { commands, data, index, onOpenChat, onPick } = graph;
  const [focused, focus] = useState<string>();
  const entries = [...flow.entries.values()]
    .filter((entry) => !entry.owner)
    .sort((a, b) => a.task.effectivePriority.localeCompare(b.task.effectivePriority));
  const decisions = entries.filter((entry) => entry.group === "needs_you");
  const active = entries.filter((entry) => entry.group === "active");
  const candidate =
    active.find((entry) => entry.task.id === focused)?.task ??
    active.find((entry) => entry.task.state === "running")?.task ??
    active[0]?.task;
  const { environmentId } = data;
  const detail = useEnvironmentQuery(
    view !== "lineup" && candidate && needsTaskDetail(candidate)
      ? focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId: candidate.id } })
      : null,
  ).data;
  const selected = detail?.node ?? candidate;
  const summary = view === "overview";
  const decision = decisions[0]?.task;
  const chat =
    decision &&
    (turnThread(decision, data.environmentId) ??
      (decision.threadId
        ? {
            environmentId: decision.environmentId ?? data.environmentId,
            threadId: decision.threadId,
          }
        : null));
  const live = (
    <section className="min-w-0 space-y-3">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 className={heading}>
          Autonomous work <span className={count}>{active.length}</span>
        </h2>
        <Button size="xs" variant="ghost-muted" onClick={() => filterByOwner("auto")}>
          {flow.factory.queued} queued <ArrowRightIcon />
        </Button>
      </header>
      {selected ? (
        <div className="space-y-3">
          <button
            type="button"
            className={cn(row, "py-0 font-medium")}
            onClick={() => onPick(selected.id)}
          >
            <OwnershipPill owner="auto" />
            <bdi className="truncate">{landmark(selected)}</bdi>
            <ChevronRightIcon className="size-4 shrink-0 text-secondary-label" />
          </button>
          {!summary && selected.description && (
            <p dir="auto" className="max-w-[70ch] text-sm/6 text-secondary-label wrap-anywhere">
              {selected.description}
            </p>
          )}
          <AstraAgentGraph
            key={selected.id}
            task={selected}
            index={detail ? graphIndex(mergeTaskPages(data, [], detail)) : index}
            environmentId={data.environmentId}
            onPick={onPick}
            onOpen={onOpenChat}
          />
          {!summary && selected.acceptance && (
            <div className="mt-5 space-y-1 border-t border-(--incident-line) pt-4">
              <h3 className="text-sm font-semibold">Acceptance criteria</h3>
              <p dir="auto" className="max-w-[70ch] text-sm/6 text-secondary-label wrap-anywhere">
                {selected.acceptance}
              </p>
            </div>
          )}
        </div>
      ) : (
        <p className="text-sm text-secondary-label">No autonomous tasks running.</p>
      )}
      {summary && active.length > 1 && (
        <Button size="xs" variant="ghost-muted" onClick={() => show("live")}>
          See all agents <ArrowRightIcon />
        </Button>
      )}
    </section>
  );
  return (
    <FactoryColumns page={view}>
      {view === "lineup" ? (
        <LineupHistoryView graph={graph} flow={flow} toggleLineup={toggleLineup} />
      ) : view === "live" ? (
        <>
          <RunningRail entries={active} selected={selected?.id} onSelect={focus} />
          {live}
        </>
      ) : (
        <>
          <div className="min-w-0 space-y-6">
            <DailyReport graph={graph} show={show} />
            <div className="border-t border-(--incident-line) pt-5">{live}</div>
          </div>
          <div className="min-w-0 space-y-6 @3xl/graph:border-s @3xl/graph:border-(--incident-line) @3xl/graph:ps-6 @5xl/graph:ps-9">
            <section className="space-y-3">
              <header className="flex items-center justify-between">
                <h2 className={heading}>
                  Needs you <span className={count}>{decisions.length}</span>
                </h2>
                {decisions.length > 1 && (
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => filterByOwner("escalated")}
                  >
                    All decisions <ArrowRightIcon />
                  </Button>
                )}
              </header>
              {decision ? (
                <>
                  <button
                    type="button"
                    className={cn(row, "py-0")}
                    onClick={() => onPick(decision.id)}
                  >
                    <IncidentPill tone="attention">Decision</IncidentPill>
                    <bdi className="truncate">{landmark(decision)}</bdi>
                    <ChevronRightIcon className="size-4 shrink-0" />
                  </button>
                  <NeedsYouCard
                    key={decision.id + decision.humanQuestion}
                    node={decision}
                    commands={commands}
                    onOpenChat={chat ? () => onOpenChat(chat) : undefined}
                  />
                </>
              ) : (
                <p className="text-sm text-secondary-label">No decisions waiting.</p>
              )}
            </section>
            <div className="space-y-3 border-t border-(--incident-line) pt-4">
              <div className="flex items-center justify-between">
                <h2 className={heading}>
                  Owned by you <span className={count}>{flow.owners.human}</span>
                </h2>
                <Button size="xs" variant="ghost-muted" onClick={() => filterByOwner("human")}>
                  View tasks <ArrowRightIcon />
                </Button>
              </div>
              <LineupSlots graph={graph} flow={flow} add={toggleLineup} />
            </div>
            <History graph={graph} onViewAll={() => show("lineup")} />
          </div>
        </>
      )}
    </FactoryColumns>
  );
}
