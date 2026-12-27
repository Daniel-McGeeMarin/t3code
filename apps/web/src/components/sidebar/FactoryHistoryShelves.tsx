// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory history labels stay in English.
import {
  factoryLogFilters,
  factoryLogStatus,
  lineupHistoryStatus,
  type FactoryHistoryStatus,
  type FactoryHistoryTone,
  type FactoryLogFilter,
} from "@t3tools/client-runtime/state/factory-board";
import { focusTime, type FocusLineupHistoryRow } from "@t3tools/client-runtime/state/focus";
import { landmark } from "@t3tools/client-runtime/state/task-graph";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  rankLineupHistory,
  splitFactoryTaskSearchResults,
  type FactorySearchHint,
} from "@t3tools/shared/factorySearch";
import type { SearchRange } from "@t3tools/shared/paletteSearch";
import { useRouter } from "@tanstack/react-router";
import { RotateCcwIcon, WorkflowIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { useGraphCommands } from "../graph/useGraphCommands";
import { NewTurnButton } from "../graph/astra/FactoryControls";
import {
  factoryMatchThread,
  FactorySearchHintLine,
  findFactoryMatch,
} from "../graph/astra/FactorySearchMatch";
import { HighlightedSearchText } from "../ThreadSearchMatch";
import { factoryRosterLabels } from "../../hooks/useFactoryRoster";
import type { FactoryTaskDraftTarget } from "../../hooks/useOpenFactoryTaskDraft";
import { useTaskPages } from "../../hooks/useTaskPages";
import { cn } from "../../lib/utils";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebar } from "../ui/sidebar";

export const sidebarActionStyle =
  "inline-flex min-h-7 items-center rounded-md px-2 text-xs font-medium text-sidebar-foreground hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

const rowActionStyle =
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-sidebar-muted-foreground opacity-0 outline-none group-focus-within/history-row:opacity-100 group-hover/history-row:opacity-100 pointer-coarse:opacity-100 hover:bg-sidebar-foreground/8 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";

export const LINEUP_HISTORY_SHELF = "shelf:lineup-history";
export const FACTORY_LOGS_SHELF = "shelf:factory-logs";
/** A short history reads at a glance; only a longer one earns a filter box. */
const HISTORY_FILTER_THRESHOLD = 4;

/** Opens a task in Factory, remembering where to come back to. */
export function useOpenGraphNode() {
  const router = useRouter();
  const { isMobile, setOpenMobile } = useSidebar();
  return (environmentId: EnvironmentId, nodeId: string) => {
    if (isMobile) setOpenMobile(false);
    void router.navigate({
      to: "/graph",
      search: { env: environmentId, node: nodeId },
      state: { graphOrigin: router.state.location.state.__TSR_index },
    });
  };
}

const toneStyle: Record<FactoryHistoryTone, string> = {
  success: "bg-success/15 text-success-foreground",
  info: "bg-info/12 text-info-foreground",
  warning: "bg-warning/12 text-warning",
  muted: "bg-sidebar-foreground/8 text-sidebar-muted-foreground",
};

function HistoryNewTurn({
  environmentId,
  taskId,
  onOpen,
}: {
  environmentId: EnvironmentId;
  taskId: string;
  onOpen: () => void;
}) {
  const commands = useGraphCommands(environmentId, false);
  return <NewTurnButton taskId={taskId} commands={commands} onOpen={onOpen} />;
}

function StatusPill({ status }: { status: FactoryHistoryStatus }) {
  const className = cn(
    "inline-flex shrink-0 items-center rounded-sm px-1 font-medium whitespace-nowrap",
    toneStyle[status.tone],
  );
  if (!status.detail)
    return (
      <span data-task-status={status.label} className={className}>
        {status.label}
      </span>
    );
  // How a finished task ended shows on hover, so the row itself stays one glance wide.
  return (
    <SharedTooltipTrigger
      label={status.detail}
      render={
        <span
          data-task-status={status.label}
          data-task-detail={status.detail}
          className={className}
        />
      }
    >
      {status.label}
    </SharedTooltipTrigger>
  );
}

function HistoryRow({
  rowKey,
  parent,
  title,
  ranges = [],
  status,
  lane,
  at,
  hint,
  onOpen,
  children,
  ...data
}: {
  rowKey: string;
  parent: string;
  title: string;
  /** Where a search matched in the title. */
  ranges?: ReadonlyArray<SearchRange> | undefined;
  status: FactoryHistoryStatus;
  lane?: string | null | undefined;
  at: string;
  /** A third line: why a search matched when the title does not show it. */
  hint?: FactorySearchHint | undefined;
  onOpen: () => void;
  /** Hover actions at the trailing edge. */
  children?: ReactNode;
  [key: `data-${string}`]: string;
}) {
  const time = focusTime(at, true);
  return (
    <li data-thread-selection-safe className="list-none" {...data}>
      <div className="group/history-row flex items-center gap-0.5 rounded-md pe-1 hover:bg-sidebar-row-hover">
        <button
          type="button"
          data-sidebar-row={rowKey}
          data-sidebar-parent={parent}
          className="flex min-w-0 flex-1 flex-col gap-0.5 self-stretch rounded-md py-1.5 ps-(--sidebar-row-content-inset) pe-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={onOpen}
        >
          <span
            className={cn(
              "truncate text-sm font-medium",
              ranges.length > 0 ? "text-sidebar-foreground/75" : "text-sidebar-foreground",
            )}
            dir="auto"
          >
            <HighlightedSearchText text={title} ranges={ranges} />
          </span>
          <span className="flex min-w-0 items-center gap-1.5 text-2xs/4 text-sidebar-muted-foreground">
            <StatusPill status={status} />
            {lane ? <span className="shrink-0">{lane}</span> : null}
            {time ? (
              <time dateTime={at} className="min-w-0 truncate tabular-nums">
                {time}
              </time>
            ) : null}
          </span>
          {hint ? <FactorySearchHintLine hint={hint} className="text-2xs/4" /> : null}
        </button>
        {children}
      </div>
    </li>
  );
}

function ShelfNote({ children }: { children: ReactNode }) {
  return (
    <li
      data-thread-selection-safe
      role="status"
      className="mx-2 py-2 text-xs text-balance text-sidebar-muted-foreground"
    >
      {children}
    </li>
  );
}

function OpenInFactory({ onClick }: { onClick: () => void }) {
  return (
    <SharedTooltipTrigger
      label={factoryRosterLabels.openInFactory}
      render={
        <button
          type="button"
          aria-label={factoryRosterLabels.openInFactory}
          className={rowActionStyle}
          onClick={onClick}
        />
      }
    >
      <WorkflowIcon aria-hidden className="size-3.5" />
    </SharedTooltipTrigger>
  );
}

export interface FactoryHistoryActions {
  readonly onOpen: (ref: ScopedThreadRef) => void;
  readonly onOpenTaskDraft: (task: FactoryTaskDraftTarget) => void;
  readonly canOperate: (environmentId: EnvironmentId) => boolean;
}

/** Everything that has ever sat in the lineup and left it, most recently active first. */
export function LineupHistoryShelf({
  rows,
  expanded,
  onToggle,
  onReadd,
  preferredEnvironmentId,
  actions,
}: {
  rows: readonly FocusLineupHistoryRow[];
  expanded: boolean;
  onToggle: () => void;
  /** Resolves once the task is back in the lineup, or the attempt was refused. */
  onReadd: (row: FocusLineupHistoryRow) => Promise<unknown>;
  preferredEnvironmentId: EnvironmentId | null;
  actions: FactoryHistoryActions;
}) {
  const openGraph = useOpenGraphNode();
  const [filter, setFilter] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  // Recency only breaks ties between equal matches, so the clock is read once per shelf.
  const [now] = useState(() => Date.now());
  const filterable = rows.length > HISTORY_FILTER_THRESHOLD;
  const shown = rankLineupHistory(rows, filterable ? filter : "", now);
  return (
    <>
      <li data-thread-selection-safe className="mx-0.5 mt-1">
        <CollapsibleSectionHeader
          data-sidebar-row={LINEUP_HISTORY_SHELF}
          expanded={expanded}
          onClick={onToggle}
          accessory={<span className="shrink-0 font-normal tabular-nums">({rows.length})</span>}
        >
          {factoryRosterLabels.lineupHistory}
        </CollapsibleSectionHeader>
      </li>
      {expanded && filterable ? (
        <li data-thread-selection-safe className="mx-1 py-1">
          <Input
            type="search"
            size="compact"
            aria-label={factoryRosterLabels.searchLineupHistory}
            placeholder={factoryRosterLabels.searchLineupHistory}
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </li>
      ) : null}
      {expanded && rows.length === 0 ? (
        <ShelfNote>{factoryRosterLabels.lineupHistoryEmpty}</ShelfNote>
      ) : null}
      {expanded && rows.length > 0 && shown.length === 0 ? (
        <ShelfNote>{factoryRosterLabels.noTasksMatch}</ShelfNote>
      ) : null}
      {expanded
        ? shown.map(({ item: row, ranges, hint }) => {
            // The Factory that owns this task is the board's server; a started chat may live on another machine.
            const factoryEnvironmentId = row.factoryEnvironmentId;
            const threadEnvironmentId = row.environmentId ?? preferredEnvironmentId;
            const title = landmark(row);
            const open = () => {
              if (row.threadId && threadEnvironmentId)
                return actions.onOpen({
                  environmentId: threadEnvironmentId,
                  threadId: row.threadId,
                });
              if (!factoryEnvironmentId) return;
              if (row.autonomy === "human" && row.state !== "done" && row.state !== "trashed")
                return actions.onOpenTaskDraft({
                  environmentId: factoryEnvironmentId,
                  nodeId: row.nodeId,
                  title,
                  project: row.project,
                  starterPrompt: row.starterPrompt,
                  revision: row.revision,
                });
              openGraph(factoryEnvironmentId, row.nodeId);
            };
            return (
              <HistoryRow
                key={row.nodeId}
                rowKey={"lineup-history:" + row.nodeId}
                parent={LINEUP_HISTORY_SHELF}
                data-lineup-history={row.nodeId}
                title={title}
                ranges={ranges}
                hint={hint}
                status={lineupHistoryStatus(row)}
                at={row.lastActivityAt}
                onOpen={open}
              >
                {row.state === "done" &&
                factoryEnvironmentId &&
                actions.canOperate(factoryEnvironmentId) ? (
                  <HistoryNewTurn
                    environmentId={factoryEnvironmentId}
                    taskId={row.nodeId}
                    onOpen={() => openGraph(factoryEnvironmentId, row.nodeId)}
                  />
                ) : row.state !== "done" ? (
                  <SharedTooltipTrigger
                    label={factoryRosterLabels.readd}
                    render={
                      <button
                        type="button"
                        data-lineup-history-readd={row.nodeId}
                        aria-label={`${factoryRosterLabels.readd}: ${title}`}
                        aria-busy={busy === row.nodeId || undefined}
                        disabled={
                          busy !== null ||
                          !factoryEnvironmentId ||
                          !actions.canOperate(factoryEnvironmentId)
                        }
                        className={rowActionStyle}
                        onClick={() => {
                          setBusy(row.nodeId);
                          void onReadd(row).finally(() => setBusy(null));
                        }}
                      />
                    }
                  >
                    <RotateCcwIcon aria-hidden className="size-3.5" />
                  </SharedTooltipTrigger>
                ) : null}
              </HistoryRow>
            );
          })
        : null}
    </>
  );
}

const logFilterStyle = (active: boolean) =>
  cn(
    "inline-flex h-6 items-center rounded-full px-2.5 text-2xs font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
    active
      ? "bg-sidebar-foreground/10 text-sidebar-foreground"
      : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
  );

/** Every task that has gone through the Factory, newest first, with search and a status filter. */
export function FactoryLogsShelf({
  environmentId,
  expanded,
  onToggle,
  actions,
}: {
  environmentId: EnvironmentId;
  expanded: boolean;
  onToggle: () => void;
  actions: Pick<FactoryHistoryActions, "onOpen" | "canOperate">;
}) {
  const openGraph = useOpenGraphNode();
  const [text, setText] = useState("");
  const [q, search] = useState("");
  const [status, setStatus] = useState<FactoryLogFilter>("all");
  const [includeTelemetry, setIncludeTelemetry] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Debounce the log request while typing.
  useEffect(() => {
    const timer = setTimeout(() => search(text.trim()), 200);
    return () => clearTimeout(timer);
  }, [text]);
  // A collapsed shelf asks the server for nothing.
  const page = useTaskPages(
    {
      environmentId,
      status,
      domain: "factory",
      q,
      limit: 20,
      ...(includeTelemetry ? { includeTelemetry: true } : {}),
    },
    expanded ? "" : null,
  );
  // Recency only breaks ties between equal matches, so the clock is read once per shelf.
  const [now] = useState(() => Date.now());
  // Rows on screen answer the settled query, which trails the box while a request is out.
  const shownQuery = page.settledQuery;
  const found = new Map<
    string,
    { ranges: ReadonlyArray<SearchRange>; hint: FactorySearchHint | undefined }
  >();
  if (shownQuery.trim()) {
    const { directMatches, contentMatches } = splitFactoryTaskSearchResults(
      page.items,
      shownQuery,
      page.matches,
      now,
    );
    for (const row of [...directMatches, ...contentMatches]) found.set(row.item.id, row);
  }
  return (
    <>
      <li data-thread-selection-safe className="mx-0.5 mt-1">
        <CollapsibleSectionHeader
          data-sidebar-row={FACTORY_LOGS_SHELF}
          expanded={expanded}
          onClick={onToggle}
          accessory={
            expanded && page.total !== undefined ? (
              <span className="shrink-0 font-normal tabular-nums">({page.total})</span>
            ) : null
          }
        >
          {factoryRosterLabels.factoryLogs}
        </CollapsibleSectionHeader>
      </li>
      {expanded ? (
        <>
          <li data-thread-selection-safe className="mx-1 space-y-1.5 py-1">
            <Input
              type="search"
              size="compact"
              aria-label={factoryRosterLabels.searchFactoryLogs}
              placeholder={factoryRosterLabels.searchFactoryLogs}
              value={text}
              onChange={(event) => setText(event.target.value)}
            />
            <div className="flex flex-wrap gap-1">
              <div role="radiogroup" aria-label="Filter factory logs" className="flex gap-1">
                {factoryLogFilters.map((filter) => (
                  <button
                    key={filter.status}
                    type="button"
                    role="radio"
                    aria-checked={status === filter.status}
                    data-factory-log-filter={filter.status}
                    className={logFilterStyle(status === filter.status)}
                    onClick={() => setStatus(filter.status)}
                  >
                    {filter.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                aria-pressed={includeTelemetry}
                data-factory-log-telemetry=""
                className={logFilterStyle(includeTelemetry)}
                onClick={() => setIncludeTelemetry(!includeTelemetry)}
              >
                Telemetry / Glances
              </button>
            </div>
          </li>
          {page.items.map((node) => {
            const title = landmark(node);
            const thread = node.threadId
              ? { environmentId: node.environmentId ?? environmentId, threadId: node.threadId }
              : null;
            const inGraph = () => openGraph(environmentId, node.id);
            // A search can match a chat or a field the row does not show; say so, or the hit looks unrelated.
            const match = found.get(node.id);
            const hint = match?.hint;
            const hit = Object.hasOwn(page.matches, node.id) ? page.matches[node.id] : undefined;
            // A hit inside a chat opens that chat at the matched message.
            const matched = factoryMatchThread(hit, environmentId);
            const open = () => {
              if (matched && hit) {
                actions.onOpen(matched);
                findFactoryMatch(matched, hit, shownQuery);
              } else if (thread) actions.onOpen(thread);
              else inGraph();
            };
            return (
              <HistoryRow
                key={node.id}
                rowKey={"factory-log:" + node.id}
                parent={FACTORY_LOGS_SHELF}
                data-factory-log={node.id}
                title={title}
                ranges={match?.ranges}
                hint={hint}
                status={factoryLogStatus(node)}
                lane={node.lane}
                at={node.doneAt ?? node.updatedAt}
                onOpen={open}
              >
                {node.state === "done" && actions.canOperate(environmentId) ? (
                  <HistoryNewTurn environmentId={environmentId} taskId={node.id} onOpen={inGraph} />
                ) : null}
                {thread || matched ? <OpenInFactory onClick={inGraph} /> : null}
              </HistoryRow>
            );
          })}
          {page.items.length === 0 && page.loading ? (
            <li aria-hidden className="mx-2 flex h-10 items-center gap-2 motion-safe:animate-pulse">
              <span className="h-2 w-3/5 rounded bg-sidebar-foreground/10" />
            </li>
          ) : null}
          {page.items.length === 0 && !page.loading && !page.error ? (
            <ShelfNote>{factoryRosterLabels.noTasksMatch}</ShelfNote>
          ) : null}
          {page.error ? (
            <li data-thread-selection-safe>
              <button
                type="button"
                className={cn(sidebarActionStyle, "text-sidebar-muted-foreground")}
                onClick={page.retry}
              >
                Retry
              </button>
            </li>
          ) : page.more ? (
            <li data-thread-selection-safe>
              <button
                type="button"
                data-sidebar-row="factory-logs:more"
                data-sidebar-parent={FACTORY_LOGS_SHELF}
                className={cn(sidebarActionStyle, "text-sidebar-muted-foreground")}
                onClick={page.more}
              >
                Show more
              </button>
            </li>
          ) : null}
        </>
      ) : null}
    </>
  );
}
