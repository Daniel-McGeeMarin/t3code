import { plural, part, T, useGT, Var } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

import type {
  FactoryResult,
  RecallHit,
  RecallLineageGroup,
  RecallResult,
} from "../../lib/factoryApi";
import { cn } from "../../lib/utils";
import { registerCommands } from "../../shortcuts/dispatcher";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Kbd } from "../ui/kbd";
import { ScrollArea } from "../ui/scroll-area";
import { Spinner } from "../ui/spinner";
import {
  collapseRecallGroups,
  flattenRecall,
  recallActionForKey,
  recallPointerLabel,
  type RecallRow,
} from "./factory.logic";
import { type CapsuleLoader, ThreadCapsuleBody, useThreadCapsule } from "./ThreadCapsule";

const SEARCH_DEBOUNCE_MS = 120;

export interface RecallTarget {
  readonly hit: RecallHit;
  readonly group: RecallLineageGroup;
}

export type RecallSearch = (
  query: string,
  signal: AbortSignal,
) => Promise<FactoryResult<RecallResult>>;

function formatHitDate(date: string): string {
  const at = Date.parse(date);
  return Number.isFinite(at)
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(at)
    : date;
}

function HitLine(props: { readonly hit: RecallHit }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
      <Badge variant="outline" size="sm">
        {props.hit.kind}
      </Badge>
      <span className="min-w-0 truncate font-mono">{recallPointerLabel(props.hit)}</span>
      {props.hit.date.length > 0 ? (
        <span className="shrink-0">{formatHitDate(props.hit.date)}</span>
      ) : null}
    </span>
  );
}

function RecallRowView(props: {
  readonly row: RecallRow;
  readonly active: boolean;
  readonly onActivate: () => void;
  readonly onPeek: () => void;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  const { row } = props;
  const branches = row.group.matchingNodes.length;
  return (
    <li
      id={row.id}
      role="option"
      aria-selected={props.active}
      data-recall-row={row.kind}
      data-recall-root={row.group.rootThreadId}
      data-active={props.active ? "true" : undefined}
      ref={(node) => {
        if (props.active) node?.scrollIntoView({ block: "nearest" });
      }}
      onPointerMove={props.onActivate}
      onClick={props.onPeek}
      className={cn(
        "flex cursor-pointer flex-col gap-1 rounded-md px-2 py-1.5",
        row.kind === "branch" && "ml-5 border-l border-border/60 rounded-l-none",
        props.active ? "bg-accent" : undefined,
      )}
    >
      {row.kind === "group" ? (
        <span className="flex min-w-0 items-center gap-1.5">
          {branches > 0 ? (
            <Button
              variant="ghost-muted"
              size="icon-tiny"
              aria-label={row.expanded ? gt`Collapse branches` : gt`Expand branches`}
              data-recall-toggle={row.group.rootThreadId}
              onClick={(event) => {
                event.stopPropagation();
                props.onToggle();
              }}
            >
              {row.expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}
            </Button>
          ) : null}
          <span className="min-w-0 truncate text-sm font-medium text-foreground">
            {row.group.rootTitle}
          </span>
          {branches > 1 ? (
            <span
              className="shrink-0 text-2xs text-muted-foreground"
              data-recall-branches={branches}
            >
              {gt`${plural(
                { count: branches },
                {
                  one: part`${{ count: branches }} matching thread`,
                  other: part`${{ count: branches }} matching threads`,
                },
              )}`}
            </span>
          ) : null}
          {row.group.latestStatus.length > 0 ? (
            <span className="ml-auto shrink-0 text-2xs text-muted-foreground">
              {row.group.latestStatus}
            </span>
          ) : null}
        </span>
      ) : (
        <span className="flex min-w-0 items-center gap-1.5 text-xs text-foreground">
          <span className="min-w-0 truncate">{row.hit.threadTitle}</span>
          <Badge variant="outline" size="sm">
            {row.hit.relationship}
          </Badge>
          {row.hit.settled ? (
            <span className="shrink-0 text-2xs text-muted-foreground">
              <T>settled</T>
            </span>
          ) : null}
        </span>
      )}
      <HitLine hit={row.hit} />
      {row.hit.snippet.length > 0 ? (
        <span className="line-clamp-2 text-xs text-foreground/80">{row.hit.snippet}</span>
      ) : null}
    </li>
  );
}

function RecallPeek(props: {
  readonly target: RecallTarget;
  readonly loadCapsule: CapsuleLoader;
  readonly onClose: () => void;
  readonly onOpenThread: (threadId: string) => void;
  readonly onContinue: () => void;
  readonly onInsert: () => void;
}) {
  const { hit } = props.target;
  const capsule = useThreadCapsule(hit.threadId, props.loadCapsule);
  return (
    <section
      data-recall-peek={hit.threadId}
      className="flex min-h-0 flex-1 flex-col gap-2 px-4 py-3"
    >
      <header className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-2xs text-muted-foreground">
            <T>Read-only peek. The thread is not opened and stays as it is.</T>
          </p>
          <HitLine hit={hit} />
        </div>
        <Button variant="ghost-muted" size="compact" onClick={props.onClose}>
          <T>Back to results</T>
        </Button>
      </header>
      <ScrollArea>
        <div className="flex flex-col gap-3 pr-2">
          {hit.snippet.length > 0 ? (
            <blockquote className="border-l-2 border-ring/60 pl-2 text-sm whitespace-pre-wrap text-foreground">
              {hit.snippet}
            </blockquote>
          ) : null}
          <ThreadCapsuleBody result={capsule} />
        </div>
      </ScrollArea>
      <footer className="flex flex-wrap items-center gap-1.5">
        <Button variant="outline" size="compact" onClick={props.onContinue}>
          <T>Continue in a new thread</T>
        </Button>
        <Button variant="outline" size="compact" onClick={props.onInsert}>
          <T>Insert pointer</T>
        </Button>
        <Button
          variant="ghost-muted"
          size="compact"
          onClick={() => props.onOpenThread(hit.threadId)}
        >
          <T>Open the thread itself</T>
        </Button>
      </footer>
    </section>
  );
}

/**
 * Searches decisions across every thread, one card per family. It is the body of the command
 * palette's recall mode, which remounts it by key on each open.
 */
export function DecisionRecallView(props: {
  readonly initialQuery: string;
  readonly search: RecallSearch;
  readonly loadCapsule: CapsuleLoader;
  readonly onOpenThread: (threadId: string) => void;
  readonly onContinue: (target: RecallTarget) => void;
  readonly onInsert: (target: RecallTarget) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState(props.initialQuery);
  const [settled, setSettled] = useState<{
    readonly query: string;
    readonly result: FactoryResult<RecallResult>;
  } | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [peekId, setPeekId] = useState<string | null>(null);
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; controller: AbortController }>(
    null,
  );

  const runSearch = (next: string, delayMs: number) => {
    if (pending.current) {
      clearTimeout(pending.current.timer);
      pending.current.controller.abort();
      pending.current = null;
    }
    const trimmed = next.trim();
    if (trimmed.length === 0) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const result = await props.search(trimmed, controller.signal);
      if (!controller.signal.aborted) setSettled({ query: trimmed, result });
    }, delayMs);
    pending.current = { timer, controller };
  };

  const startInitialSearch = useEffectEvent(() => runSearch(props.initialQuery, 0));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the search for the query the palette handed over and cancels the request in flight on close
  useEffect(() => {
    startInitialSearch();
    return () => {
      if (!pending.current) return;
      clearTimeout(pending.current.timer);
      pending.current.controller.abort();
      pending.current = null;
    };
  }, []);

  const trimmedQuery = query.trim();
  const current = settled !== null && settled.query === trimmedQuery ? settled.result : null;
  const searching = trimmedQuery.length > 0 && current === null;
  // The last answer stays on screen while the next keystroke's search is in flight.
  const shown = current ?? settled?.result ?? null;
  const groups = shown?.status === "ok" ? collapseRecallGroups(shown.data.groups) : [];
  const rows = trimmedQuery.length === 0 ? [] : flattenRecall(groups, expanded);
  const activeIndex = Math.max(
    rows.findIndex((row) => row.id === activeId),
    0,
  );
  const activeRow = rows[activeIndex] ?? null;
  const peekRow = rows.find((row) => row.id === peekId) ?? null;
  const matchedThreads = groups.reduce(
    (total, group) => total + Math.max(group.matchingNodes.length, 1),
    0,
  );

  const setGroupExpanded = (rootThreadId: string, open: boolean) =>
    setExpanded((value) => {
      const next = new Set(value);
      if (open) next.add(rootThreadId);
      else next.delete(rootThreadId);
      return next;
    });
  const target = (row: RecallRow): RecallTarget => ({ hit: row.hit, group: row.group });

  const peekOpen = peekRow !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- while a peek is open Escape closes it, ahead of the palette's own Escape scope that would leave recall
  useEffect(() => {
    if (!peekOpen) return;
    return registerCommands(
      {},
      {
        capture: true,
        onKeyDown: (event) => {
          if (event.key !== "Escape") return false;
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) setPeekId(null);
        },
      },
    );
  }, [peekOpen]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = rows[(activeIndex + step + rows.length) % rows.length]!.id;
      setActiveId(next);
      // While peeking, the arrows page through the decisions themselves.
      if (peekRow !== null) setPeekId(next);
      return;
    }
    if (activeRow === null) return;
    const caretAtEnd = event.currentTarget.selectionStart === event.currentTarget.value.length;
    if (event.key === "ArrowRight" && caretAtEnd && activeRow.kind === "group") {
      if (activeRow.group.matchingNodes.length === 0 || activeRow.expanded) return;
      event.preventDefault();
      setGroupExpanded(activeRow.group.rootThreadId, true);
      return;
    }
    if (
      event.key === "ArrowLeft" &&
      caretAtEnd &&
      (activeRow.kind === "branch" || activeRow.expanded)
    ) {
      event.preventDefault();
      setGroupExpanded(activeRow.group.rootThreadId, false);
      setActiveId(`group:${activeRow.group.rootThreadId}`);
      return;
    }
    const action = recallActionForKey(event);
    if (action === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "peek") setPeekId(activeRow.id);
    else if (action === "continue") props.onContinue(target(activeRow));
    else props.onInsert(target(activeRow));
  };

  return (
    <div data-decision-recall className="flex h-full min-h-0 flex-col">
      <label className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4 py-2.5">
        {searching ? <Spinner /> : <SearchIcon className="size-4 text-muted-foreground" />}
        <input
          autoFocus
          type="text"
          role="combobox"
          aria-expanded={rows.length > 0}
          aria-controls="decision-recall-results"
          aria-activedescendant={activeRow?.id}
          aria-label={gt`Search decisions`}
          placeholder={gt`Recall a decision across every thread, open or settled`}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setPeekId(null);
            setActiveId(null);
            runSearch(event.currentTarget.value, SEARCH_DEBOUNCE_MS);
          }}
          onKeyDown={onKeyDown}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-placeholder"
        />
        {shown?.status === "ok" && rows.length > 0 ? (
          <span
            className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums"
            data-recall-summary
          >
            <T>
              <Var>{matchedThreads}</Var> threads in <Var>{groups.length}</Var> lineages,{" "}
              <Var>{Math.round(shown.data.elapsedMs)}</Var>ms
            </T>
          </span>
        ) : null}
      </label>
      {peekRow !== null ? (
        <RecallPeek
          target={target(peekRow)}
          loadCapsule={props.loadCapsule}
          onClose={() => setPeekId(null)}
          onOpenThread={props.onOpenThread}
          onContinue={() => props.onContinue(target(peekRow))}
          onInsert={() => props.onInsert(target(peekRow))}
        />
      ) : (
        <ScrollArea>
          <div className="p-2">
            {trimmedQuery.length === 0 ? (
              <p className="px-2 py-1 text-xs text-muted-foreground" data-recall-state="idle">
                <T>
                  Matching threads from one lineage collapse into a single card. Expand a card to
                  see every branch.
                </T>
              </p>
            ) : shown === null ? null : shown.status === "unavailable" ? (
              <p
                className="px-2 py-1 text-xs text-muted-foreground"
                data-recall-state="unavailable"
              >
                <T>This server has no decision index yet.</T>
              </p>
            ) : shown.status === "failed" ? (
              <p className="px-2 py-1 text-xs text-muted-foreground" data-recall-state="failed">
                <T>
                  Search did not run: <Var>{shown.message}</Var>
                </T>
              </p>
            ) : rows.length === 0 ? (
              <p className="px-2 py-1 text-xs text-muted-foreground" data-recall-state="empty">
                <T>No decision matches that.</T>
              </p>
            ) : (
              <ul
                id="decision-recall-results"
                role="listbox"
                aria-label={gt`Decisions`}
                className="flex flex-col gap-0.5"
              >
                {rows.map((row) => (
                  <RecallRowView
                    key={row.id}
                    row={row}
                    active={row.id === activeRow?.id}
                    onActivate={() => {
                      if (row.id !== activeRow?.id) setActiveId(row.id);
                    }}
                    onPeek={() => {
                      setActiveId(row.id);
                      setPeekId(row.id);
                    }}
                    onToggle={() =>
                      setGroupExpanded(
                        row.group.rootThreadId,
                        !(row.kind === "group" && row.expanded),
                      )
                    }
                  />
                ))}
              </ul>
            )}
          </div>
        </ScrollArea>
      )}
      <footer className="flex shrink-0 items-center gap-x-3 overflow-hidden border-t border-border/60 px-4 py-2 text-2xs whitespace-nowrap text-muted-foreground">
        <span className="flex items-center gap-1">
          <Kbd>Enter</Kbd>
          <T>peek</T>
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Shift+Enter</Kbd>
          <T>new thread</T>
        </span>
        <span className="flex items-center gap-1">
          <Kbd>Alt+Enter</Kbd>
          <T>insert pointer</T>
        </span>
        <span className="flex items-center gap-1">
          <Kbd>→</Kbd>
          <T>branches</T>
        </span>
      </footer>
    </div>
  );
}
