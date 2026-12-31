// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import {
  focusCountdown,
  focusPriority,
  focusTime,
  taskPriorityTag,
  type FocusRoster,
} from "@t3tools/client-runtime/state/focus";
import {
  dependencyWaitLabel,
  landmark,
  phaseLabel,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  BotIcon,
  CheckCheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CirclePauseIcon,
  HandIcon,
  HistoryIcon,
  LayersIcon,
  ListCheckIcon,
  ListPlusIcon,
  MessageSquareIcon,
  PanelRightIcon,
  ReplyIcon,
  RocketIcon,
  SearchIcon,
  TriangleAlertIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import * as Schema from "effect/Schema";
import {
  isReleasePaused,
  releasePauseReason,
  taskRing,
  waitLabel,
} from "@t3tools/client-runtime/state/factory-board";
import { threadIntentHandlers } from "../../../state/threadPrefetch";
import { environmentThreadShells } from "../../../state/threads";
import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { hasTurnChat, openTurnChat, turnChatRef, type GraphCommands } from "../GraphControls";
import { ClusterDot, FactoryProgress, OwnerPill } from "../GraphPrimitives";
import { PipelineBlockingPill } from "../PipelineBlockingPill";
import { TaskPriorityPill } from "../TaskPriorityPill";
import { HighlightedSearchText } from "../../ThreadSearchMatch";
import { incidentTheme } from "../../watch/incidentLook";
import { NeedsYouCard, NewTurnButton } from "./FactoryControls";
import {
  factoryMatchThread,
  FactorySearchHintLine,
  openFactorySearchResult,
  resultChat,
} from "./FactorySearchMatch";
import {
  domainFilter,
  isNarrowed,
  lineupState,
  type AstraFilter,
  type Entry,
  type Flow,
  type ListRow,
  type SearchResultRow,
} from "./flow";
import { shownDeliveryPhase, TurnProgressBar, TurnTimeline, TurnsBadge } from "./TaskRun";

const groups = {
  needs_you: {
    title: "Needs you",
    note: "Stopped until you decide",
    icon: HandIcon,
    tone: "text-status-attention",
  },
  crafts: {
    title: "Owned by you",
    note: "Moves when you move it",
    icon: UserRoundIcon,
    tone: "text-foreground",
  },
  active: {
    title: "Autonomous, live",
    note: "Running and shipping without you",
    icon: BotIcon,
    tone: "text-(--incident-live)",
  },
  auto: {
    title: "Autonomous, queued",
    note: "Starts by itself as slots open",
    icon: LayersIcon,
    tone: "text-muted-foreground",
  },
  personal: { title: "Personal", note: null, icon: ListCheckIcon, tone: "text-foreground" },
  parked: {
    title: "Parked",
    note: "Nothing runs until you unpark it",
    icon: CirclePauseIcon,
    tone: "text-muted-foreground",
  },
  done: { title: "Done", note: null, icon: CheckCheckIcon, tone: "text-muted-foreground" },
};

interface RowActions {
  commands: GraphCommands;
  pick: (id: string) => void;
  onOpenChat: (ref: ScopedThreadRef) => void;
  roster: FocusRoster;
  toggleLineup: (task: Task) => void;
}

function Outcome({ task }: { task: Task }) {
  const outcome = task.doneOutcome ?? "completed";
  const label = outcome.replaceAll("_", " ");
  return (
    <span
      data-done-outcome={outcome}
      className={cn(
        "rounded px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap",
        outcome === "error"
          ? "bg-destructive/10 text-destructive-foreground"
          : outcome === "merged" || outcome === "completed"
            ? "bg-success/10 text-success-foreground"
            : "bg-foreground/5 text-muted-foreground",
      )}
    >
      {label[0]?.toUpperCase()}
      {label.slice(1)}
    </span>
  );
}

function TaskRow({
  row,
  selected,
  now,
  commands,
  pick,
  onOpenChat,
  roster,
  toggleLineup,
}: RowActions & {
  row: ListRow;
  selected: boolean;
  now: string;
}) {
  const { entry, depth, subtask } = row;
  const { task, blockers, owner, group, phase } = entry;
  const [expanded, setExpanded] = useState<"history" | "reply" | null>(null);
  const chat = !owner && hasTurnChat(task, commands.environmentId);
  const chatIntent = threadIntentHandlers(chat ? turnChatRef(task, commands.environmentId) : null);
  const open = () => void openTurnChat(task, commands, onOpenChat);
  const inspect = () => pick(task.id);
  const title = landmark(task);
  const ringing = useAtomValue(environmentThreadShells.ringsAtom, (rings) =>
    taskRing(rings, task, commands.environmentId),
  );
  const done = group === "done";
  const waiting = group === "needs_you";
  const question = task.humanQuestion?.trim() || task.gate?.question || "Waiting for your answer";
  const recommendation =
    task.humanRecommended?.trim() || task.gate?.options.find((option) => option.recommended)?.label;
  const seat = lineupState(task, roster);
  const inLineup = seat === "in";
  const due = entry.deadline && focusCountdown(task.deadlineAt, now);
  const history = !!task.turns?.length;
  const v3Chat = !!task.state && chat;
  return (
    <li
      className="min-w-0"
      style={depth ? { marginInlineStart: `min(${Math.min(depth, 6) * 1.25}rem, 18%)` } : undefined}
    >
      <article
        data-task-card={task.id}
        data-thread-ringing={ringing}
        data-subtask={subtask ? task.id : undefined}
        data-blocker={row.parent}
        data-task-owner={entry.ownership}
        data-phase={phase}
        data-selected={selected || undefined}
        className={cn(
          "relative border-b border-border/50 hover:bg-foreground/[.025] focus-within:bg-foreground/[.025]",
          depth > 0 &&
            "border-s border-s-border before:absolute before:top-6 before:left-0 before:w-2 before:border-t before:border-border",
          selected && "bg-(--incident-well) hover:bg-(--incident-well)",
        )}
      >
        <div className="flex items-center gap-2 px-3 py-2.5 @lg/list:gap-4 @lg/list:px-4">
          <button
            type="button"
            data-task-node={subtask ? undefined : task.id}
            aria-label={task.title}
            aria-description={v3Chat ? "Open its chat" : "Inspect task"}
            onClick={v3Chat ? open : inspect}
            {...(v3Chat ? chatIntent : {})}
            className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @2xl/list:flex-row @2xl/list:items-center @2xl/list:gap-5"
          >
            <span className="flex w-full min-w-0 flex-1 flex-col gap-1">
              <span className="flex min-w-0 items-center gap-2">
                <bdi
                  className={cn(
                    "min-w-0 truncate text-sm leading-5 font-medium",
                    done && "text-foreground/80",
                  )}
                >
                  {title}
                </bdi>
                {done && <Outcome task={task} />}
                {entry.seated && !done && (
                  <span
                    data-lineup-seat=""
                    className="inline-flex h-4.5 shrink-0 items-center rounded-sm border border-(--incident-line) px-1 text-2xs font-medium text-secondary-label"
                  >
                    In lineup
                  </span>
                )}
                {owner && <OwnerPill owner={owner} />}
              </span>
              {waiting && expanded !== "reply" && (
                <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
                  <bdi className="line-clamp-2 wrap-anywhere text-foreground/85">{question}</bdi>
                  {recommendation && (
                    <span className="max-w-full truncate rounded-sm border border-status-attention/40 px-1.5 py-0.5 text-2xs font-medium text-status-attention">
                      Recommended · <bdi>{recommendation}</bdi>
                    </span>
                  )}
                </span>
              )}
              <span
                data-task-status={phase}
                className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground tabular-nums"
              >
                {!done && (
                  <TaskPriorityPill
                    tag={taskPriorityTag(
                      focusPriority(task.effectivePriority),
                      task.kind === "errand",
                    )}
                  />
                )}
                {task.project && (
                  <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
                    <ClusterDot name={task.project} />
                    <bdi className="truncate">{task.project}</bdi>
                  </span>
                )}
                {blockers.length > 0 && (
                  <span
                    data-dependency-wait={blockers.length}
                    className="rounded bg-foreground/6 px-1.5 leading-4 text-muted-foreground"
                  >
                    {dependencyWaitLabel(blockers.length)}
                  </span>
                )}
                {!task.state && !done && !blockers.length && <span>{phaseLabel(phase)}</span>}
                {done && task.doneAt && (
                  <time dateTime={task.doneAt}>{focusTime(task.doneAt, true)}</time>
                )}
                {due && (
                  <time
                    dateTime={task.deadlineAt ?? undefined}
                    data-deadline={entry.deadline}
                    className={cn(
                      entry.deadline === "overdue"
                        ? "text-destructive-foreground"
                        : entry.deadline === "due_soon" && "text-warning-foreground",
                    )}
                  >
                    {due.late ? "Overdue" : "Due"} · {due.text}
                  </time>
                )}
                {entry.factory && <FactoryProgress progress={entry.factory} />}
                <PipelineBlockingPill task={task} />
                <TurnsBadge task={task} />
              </span>
            </span>
            <TurnProgressBar
              task={task}
              compact
              className="w-full max-w-48 shrink-0 @2xl/list:w-48"
            />
          </button>
          <div className="flex max-w-[42%] shrink-0 flex-wrap items-center justify-end gap-1 @2xl/list:w-56">
            {task.state === "done" && !owner && (
              <NewTurnButton commands={commands} taskId={task.id} onOpen={inspect} />
            )}
            {waiting && task.state === "waiting_human" && !owner && !commands.readOnly && (
              <Button
                size="xs"
                variant="outline"
                aria-expanded={expanded === "reply"}
                onClick={() => setExpanded(expanded === "reply" ? null : "reply")}
              >
                <ReplyIcon />
                Reply
              </Button>
            )}
            {chat && (
              <Button
                size="xs"
                variant="ghost"
                data-task-chat=""
                aria-label={`Open chat for ${title}`}
                onClick={open}
                {...chatIntent}
              >
                <MessageSquareIcon />
                <span className="@max-lg/list:sr-only">Open chat</span>
              </Button>
            )}
            {!commands.readOnly && (entry.eligible || inLineup) && (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                data-lineup-toggle={inLineup ? "remove" : "add"}
                data-in-lineup={inLineup ? "" : undefined}
                aria-label={
                  inLineup ? `Remove ${title} from the lineup` : `Add ${title} to the lineup`
                }
                disabled={commands.busy || seat === "full"}
                onClick={() => toggleLineup(task)}
              >
                {inLineup ? <XIcon /> : <ListPlusIcon />}
              </Button>
            )}
            {(history || !!task.turnsTotal) && (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`Turns for ${title}`}
                aria-expanded={expanded === "history"}
                onClick={() =>
                  history && (task.turnsTotal ?? 0) <= (task.turns?.length ?? 0)
                    ? setExpanded(expanded === "history" ? null : "history")
                    : inspect()
                }
              >
                <HistoryIcon />
              </Button>
            )}
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={`Inspect ${title}`}
              onClick={inspect}
            >
              <PanelRightIcon />
            </Button>
          </div>
        </div>
        {expanded === "history" && (
          <TurnTimeline
            task={task}
            environmentId={commands.environmentId}
            onOpen={(ref) => onOpenChat(ref)}
            className="mx-4 max-w-lg border-s border-border ps-3 pb-3"
          />
        )}
        {waiting && expanded === "reply" && (
          <div className="mx-4 max-w-xl pb-3">
            <NeedsYouCard node={task} commands={commands} locked={!!owner} />
          </div>
        )}
      </article>
    </li>
  );
}

/** The group a result would sit in on the board, said in a word, so a ranked list still shows state. */
function StatePill({ entry }: { entry: Entry }) {
  const { group, task } = entry;
  const { title, icon, tone } = groups[group];
  const shipping = task.state === "waiting_release";
  const paused = isReleasePaused(task);
  const pauseReason = paused ? releasePauseReason(task) : null;
  const Icon = paused ? TriangleAlertIcon : shipping ? RocketIcon : icon;
  const label = shipping
    ? waitLabel(task)
    : group === "active"
      ? task.state === "sleeping"
        ? "Sleeping"
        : "Running"
      : group === "auto"
        ? entry.dependencyWaiting
          ? dependencyWaitLabel(entry.blockers.length)
          : "Queued"
        : title;
  const badge = (
    <span
      data-search-state={group}
      data-delivery-phase={shownDeliveryPhase(task)}
      data-pause-reason={pauseReason ?? undefined}
      className={cn(
        incidentTheme,
        "inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-2xs font-medium whitespace-nowrap",
        paused
          ? "bg-status-attention/15 text-status-attention"
          : shipping
            ? "bg-(--incident-live)/12 text-(--incident-live)"
            : ["bg-foreground/5", tone],
      )}
    >
      <Icon aria-hidden className="size-3" />
      {label}
    </span>
  );
  return pauseReason ? <SharedTooltipTrigger label={pauseReason} render={badge} /> : badge;
}

function SearchRow({
  row,
  query,
  active,
  selected,
  commands,
  pick,
  onOpenChat,
}: Pick<RowActions, "commands" | "pick" | "onOpenChat"> & {
  row: SearchResultRow;
  query: string;
  active: boolean;
  selected: boolean;
}) {
  const { entry, ranges, hint } = row;
  const { task, owner, group } = entry;
  const title = landmark(task);
  const done = group === "done";
  const jump = row.content && !!factoryMatchThread(row.serverMatch, commands.environmentId);
  const chat = !owner && hasTurnChat(task, commands.environmentId);
  const inspect = () => pick(task.id);
  return (
    <li className="min-w-0">
      <article
        data-task-card={task.id}
        data-search-result={row.content ? "content" : "direct"}
        data-search-active={active ? "" : undefined}
        data-selected={selected || undefined}
        className={cn(
          "relative border-b border-border/50 hover:bg-foreground/[.025] focus-within:bg-foreground/[.025]",
          active && "bg-foreground/[.04] ring-1 ring-ring/70 ring-inset",
          selected && "bg-(--incident-well) hover:bg-(--incident-well)",
        )}
      >
        <div className="flex items-center gap-2 px-3 py-2 @lg/list:gap-4 @lg/list:px-4">
          <button
            type="button"
            data-task-node={task.id}
            aria-label={task.title}
            aria-description={
              jump
                ? "Open matched chat"
                : resultChat(row, commands.environmentId)
                  ? "Open its chat"
                  : "Inspect task"
            }
            onClick={() =>
              openFactorySearchResult(row, query, commands.environmentId, { pick, onOpenChat })
            }
            className="flex min-w-0 flex-1 cursor-pointer flex-col gap-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          >
            <span className="flex min-w-0 items-center gap-2">
              <bdi
                className={cn(
                  "min-w-0 truncate text-sm leading-5 font-medium",
                  (done || ranges.length > 0) && "text-foreground/80",
                )}
              >
                <HighlightedSearchText text={title} ranges={ranges} />
              </bdi>
              <StatePill entry={entry} />
              {done && task.doneOutcome && task.doneOutcome !== "completed" && (
                <Outcome task={task} />
              )}
              {owner && <OwnerPill owner={owner} />}
            </span>
            {hint && <FactorySearchHintLine hint={hint} />}
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground tabular-nums">
              {!done && (
                <TaskPriorityPill
                  tag={taskPriorityTag(
                    focusPriority(task.effectivePriority),
                    task.kind === "errand",
                  )}
                />
              )}
              {task.project && (
                <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
                  <ClusterDot name={task.project} />
                  <bdi className="truncate">{task.project}</bdi>
                </span>
              )}
              <time dateTime={task.doneAt ?? task.updatedAt}>
                {focusTime(task.doneAt ?? task.updatedAt, true)}
              </time>
              <TurnsBadge task={task} />
            </span>
          </button>
          <div className="flex shrink-0 items-center justify-end gap-1">
            {chat && (
              <Button
                size="xs"
                variant="ghost"
                data-task-chat=""
                aria-label={`Open chat for ${title}`}
                onClick={() => void openTurnChat(task, commands, onOpenChat)}
                {...threadIntentHandlers(turnChatRef(task, commands.environmentId))}
              >
                <MessageSquareIcon />
                <span className="@max-lg/list:sr-only">Open chat</span>
              </Button>
            )}
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={`Inspect ${title}`}
              onClick={inspect}
            >
              <PanelRightIcon />
            </Button>
          </div>
        </div>
      </article>
    </li>
  );
}

/** Search answers one question, so it lists by relevance. The board's groups return when it ends. */
function SearchResults({
  results,
  query,
  selected,
  activeResult,
  ...actions
}: Pick<RowActions, "commands" | "pick" | "onOpenChat"> & {
  results: NonNullable<Flow["searchResults"]>;
  query: string;
  selected: string | null;
  activeResult: string | null;
}) {
  const sections = [
    { key: "direct", title: "Tasks", icon: SearchIcon, rows: results.direct },
    { key: "content", title: "Matched in chat", icon: MessageSquareIcon, rows: results.content },
  ];
  return sections.map(({ key, title, icon: Icon, rows }) =>
    rows.length ? (
      <section key={key} data-search-section={key} role="group" aria-label={title}>
        <h2 className="sticky top-0 z-1 flex h-10 items-center gap-2 border-b border-(--incident-line) bg-(--incident-ground) px-3 text-xs font-semibold @lg/list:px-4">
          <Icon className="size-3.5 text-muted-foreground" aria-hidden />
          {title}
          <span className="font-normal text-muted-foreground tabular-nums">{rows.length}</span>
        </h2>
        <ul>
          {rows.map((row) => (
            <SearchRow
              key={row.entry.task.id}
              row={row}
              query={query}
              active={row.entry.task.id === activeResult}
              selected={row.entry.task.id === selected}
              {...actions}
            />
          ))}
        </ul>
      </section>
    ) : null,
  );
}

/** Rows a list draws at first, and how many more each press reveals. */
const ROW_PAGE = 50;

/** A long group a page at a time. The selected row is always drawn, so a link can scroll to it. */
function PagedRows({
  rows,
  selected,
  renderRow,
}: {
  rows: readonly ListRow[];
  selected: string | null;
  renderRow: (row: ListRow) => ReactNode;
}) {
  const [limit, setLimit] = useState(ROW_PAGE);
  const drawn =
    rows.length > limit
      ? rows.filter((row, index) => index < limit || row.entry.task.id === selected)
      : rows;
  const remaining = rows.length - drawn.length;
  return (
    <ul>
      {drawn.map(renderRow)}
      {remaining > 0 && (
        <li>
          <button
            type="button"
            data-show-more-rows=""
            onClick={() => setLimit(limit + ROW_PAGE)}
            className="flex h-9 w-full cursor-pointer items-center gap-1.5 border-b border-border/50 px-3 text-xs text-muted-foreground tabular-nums hover:bg-foreground/[.025] hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @lg/list:px-4"
          >
            <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
            Show more ({remaining} remaining)
          </button>
        </li>
      )}
    </ul>
  );
}

const sectionPreferences = Schema.Record(Schema.String, Schema.Boolean);

function TaskGroup({
  section,
  selected,
  now,
  searching,
  ...actions
}: RowActions & {
  section: Flow["sections"][number];
  selected: string | null;
  now: string;
  searching: boolean;
}) {
  const { group, rows, waitingRows, count, waitingCount } = section;
  const { title, note, icon: Icon, tone } = groups[group];
  const isSelected = (row: ListRow) => row.entry.task.id === selected;
  const waitingSelected = waitingRows.some(isSelected);
  const containsSelection = waitingSelected || rows.some(isSelected);
  const [preferences, save] = useLocalStorage("t3.factory.sectionOpen.v1", {}, sectionPreferences);
  const [temporary, setTemporary] = useState<boolean | null>(containsSelection || null);
  const [waitingChoice, setWaitingChoice] = useState<boolean | null>(null);
  const waitingOpen = waitingChoice ?? (searching || waitingSelected);
  const open =
    temporary ?? (searching || (preferences[group] ?? (group !== "done" || containsSelection)));
  const [revealed, setRevealed] = useState(selected);
  if (selected !== revealed) {
    setRevealed(selected);
    setTemporary(containsSelection ? true : null);
    if (waitingSelected) setWaitingChoice(true);
  }
  const taskRow = (row: ListRow) => (
    <TaskRow
      key={JSON.stringify([row.parent, row.entry.task.id])}
      row={row}
      selected={isSelected(row)}
      now={now}
      {...actions}
    />
  );
  const WaitingChevron = waitingOpen ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section data-board-group={group} role="group" aria-label={title}>
      <h2 className="sticky top-0 z-1 border-b border-(--incident-line) bg-(--incident-ground)">
        <button
          className="flex h-10 w-full cursor-pointer items-center gap-2 px-3 text-xs font-semibold hover:bg-foreground/[.03] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @lg/list:px-4"
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (searching) setTemporary(!open);
            else {
              setTemporary(null);
              save((before) => ({ ...before, [group]: !open }));
            }
          }}
        >
          <Icon className={cn("size-3.5", tone)} aria-hidden />
          {title}
          <span className="font-mono font-normal text-secondary-label tabular-nums">{count}</span>
          {note ? (
            <span className="truncate font-normal text-muted-foreground @max-lg/list:hidden">
              {note}
            </span>
          ) : null}
          {open ? (
            <ChevronDownIcon className="ms-auto size-3.5 text-muted-foreground" />
          ) : (
            <ChevronRightIcon className="ms-auto size-3.5 text-muted-foreground" />
          )}
        </button>
      </h2>
      {open && rows.length > 0 && <PagedRows rows={rows} selected={selected} renderRow={taskRow} />}
      {open && waitingRows.length > 0 && (
        <div data-waiting-group={group} className="bg-foreground/[.01]">
          <button
            type="button"
            data-waiting-toggle={group}
            aria-expanded={waitingOpen}
            onClick={() => setWaitingChoice(!waitingOpen)}
            className="flex h-8 w-full cursor-pointer items-center gap-1.5 border-b border-border/50 px-3 text-2xs text-muted-foreground hover:bg-foreground/[.025] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring @lg/list:px-4"
          >
            <WaitingChevron className="size-3 shrink-0" aria-hidden />
            Waiting on dependencies
            <span className="rounded bg-foreground/6 px-1.5 leading-4 tabular-nums">
              {waitingCount}
            </span>
          </button>
          {waitingOpen && <PagedRows rows={waitingRows} selected={selected} renderRow={taskRow} />}
        </div>
      )}
    </section>
  );
}

export function FactoryList({
  flow,
  filter,
  selected,
  reset,
  change,
  now,
  activeResult = null,
  searching = false,
  ...actions
}: RowActions & {
  flow: Flow;
  filter: AstraFilter;
  selected: string | null;
  reset: () => void;
  /** Lets an empty search offer the other world's matches. */
  change?: (next: AstraFilter) => void;
  now: string;
  /** The result the search box's arrow keys rest on. */
  activeResult?: string | null;
  /** The server is still looking through chats for the query. */
  searching?: boolean;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const query = filter.query?.trim() ?? "";
  const results = query ? flow.searchResults : undefined;
  const found = results ? results.direct.length + results.content.length : flow.sections.length;
  const elsewhere = results && change ? results.otherDomainCount : 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the result the arrow keys moved to in view.
  useLayoutEffect(() => {
    if (activeResult)
      viewport.current
        ?.querySelector<HTMLElement>("[data-search-active]")
        ?.scrollIntoView({ block: "nearest" });
  }, [activeResult]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A new search starts at the first match.
  useLayoutEffect(() => {
    if (isNarrowed(filter)) viewport.current?.scrollTo({ top: 0 });
  }, [filter]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reveal the selected task when following a deep link.
  useLayoutEffect(() => {
    if (selected)
      viewport.current
        ?.querySelector<HTMLElement>("[data-selected]")
        ?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  return (
    <div
      ref={viewport}
      data-task-viewport=""
      role="region"
      aria-label="Factory tasks"
      tabIndex={0}
      className="@container/list scrollbar-gutter-both min-w-0 flex-1 scroll-pt-12 overflow-y-auto overscroll-contain"
    >
      <div className="mx-auto max-w-[90rem] pb-6">
        {results ? (
          <SearchResults
            results={results}
            query={query}
            selected={selected}
            activeResult={activeResult}
            commands={actions.commands}
            pick={actions.pick}
            onOpenChat={actions.onOpenChat}
          />
        ) : (
          flow.sections.map((section) => (
            <TaskGroup
              key={section.group + (isNarrowed(filter) ? JSON.stringify(filter) : "")}
              section={section}
              selected={selected}
              now={now}
              searching={isNarrowed(filter)}
              {...actions}
            />
          ))
        )}
        {!found && (
          <div
            role="status"
            className="flex flex-col items-center gap-3 py-16 text-sm text-muted-foreground"
          >
            <p>
              {results && searching
                ? "Searching chats…"
                : isNarrowed(filter)
                  ? "No tasks match this view."
                  : filter.domainScope === "factory"
                    ? "No Factory tasks yet."
                    : "No personal tasks yet."}
            </p>
            {isNarrowed(filter) && (
              <div className="flex flex-wrap items-center justify-center gap-2">
                {results && change && elsewhere > 0 && (
                  <Button
                    size="sm"
                    data-search-other-domain={results.otherDomain}
                    onClick={() => change(domainFilter(filter, results.otherDomain))}
                  >
                    Show {elsewhere} in {results.otherDomain === "factory" ? "Factory" : "Personal"}
                  </Button>
                )}
                <Button size="sm" variant="outline" onClick={reset}>
                  Reset filters
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
