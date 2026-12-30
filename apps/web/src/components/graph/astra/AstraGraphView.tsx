// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useRouter } from "@tanstack/react-router";
import { overrideTouches, pendingOverrides } from "@t3tools/client-runtime/state/factory-board";
import { taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  graphSubject,
  initialGraphFilter,
  revealFilter,
  taskBand,
  type GraphIndex,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGraphResponse } from "@t3tools/contracts/factory";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { useFactoryLineup } from "../../../hooks/useFactoryRoster";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useFactoryUiVariant } from "../../../hooks/useFactoryUiVariant";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { Button } from "../../ui/button";
import { cn } from "../../../lib/utils";
import { incidentTheme } from "../../watch/incidentLook";
import { TaskDialog, type Creation, type GraphCommands } from "../GraphControls";
import { TaskInspector } from "../TaskInspector";
import { useClusterLink } from "../useClusterLink";
import { FilterBar, GraphHeader } from "./Controls";
import { DailyDigestPanel, type ReportWindow } from "./DailyDigestPanel";
import { matchesBoard, type Ownership } from "./factory";
import { FactoryOverview } from "./FactoryOverview";
import { FleetBanner } from "./FleetBanner";
import { openFactorySearchResult, useSearchCursor } from "./FactorySearchMatch";
import { FounderOverrideList } from "./FounderOverrides";
import {
  buildFlow,
  deadlineEpoch,
  deadlineKind,
  isNarrowed,
  lineupState,
  listTask,
  searchMatchesFor,
  unnarrowed,
  type AstraFilter,
  type FactorySearchState,
} from "./flow";
import { FactoryList } from "./FactoryList";
import { AstraFactoryNav } from "./variants/AstraFactoryNav";
import { AstraFactoryOverview } from "./variants/AstraFactoryOverview";
import { HybridFactoryOverview } from "./variants/HybridFactoryOverview";

export interface AstraGraphViewProps {
  readonly data: FactoryGraphResponse;
  readonly index: GraphIndex;
  readonly selected: string | null;
  readonly readOnly: boolean;
  readonly commands: GraphCommands;
  readonly lineup: ReturnType<typeof useFactoryLineup>;
  readonly onPick: (node?: string) => void;
  readonly onOpenChat: (ref: ScopedThreadRef, draft?: string) => void;
  readonly onOpenManager: () => void;
  /** Leaves a draft in the Factory Manager's chat and opens it. The person sends it. */
  readonly onAskManager: (draft: string) => void;
  readonly askManagerDisabled?: boolean;
  readonly onClose: () => void;
  /** The server's answer to the search box: chat and ledger hits beside the tasks themselves. */
  readonly searchState?: FactorySearchState;
  /** Paging for the task list, under it and nowhere else. */
  readonly pages?: ReactNode;
}

/** The ways to read the Factory. The Opus design has no page of its own for `live` or `lineup`. */
export type FactoryView = "overview" | "live" | "lineup" | "board" | "digest";

export function AstraGraphView(props: AstraGraphViewProps) {
  const { data, index, selected, commands, lineup, onOpenChat, onPick, onClose, readOnly } = props;
  const router = useRouter();
  const task = selected ? index.tasks.get(selected) : undefined;
  const [now, setNow] = useState(() => new Date().toISOString());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep deadline labels current while the graph is open.
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date().toISOString()), 60_000);
    return () => clearInterval(timer);
  }, []);
  const [filter, setFilter] = useState<AstraFilter>(() =>
    task ? revealFilter(listTask(task), index, initialGraphFilter) : initialGraphFilter,
  );
  // The overview and the report cover the whole Factory, so anything that narrows them opens the list.
  const [view, setView] = useState<FactoryView>(selected ? "board" : "overview");
  const [windowHours, setWindowHours] = useState<ReportWindow>(24);
  useClusterLink(filter, (next) => {
    setFilter(next);
    setView("board");
  });
  const [revealed, setRevealed] = useState(selected);
  const [creation, create] = useState<Creation | null>(null);
  const [trail, setTrail] = useState<{ id: string; filter: AstraFilter }[]>([]);
  const epoch = deadlineEpoch(index, Date.parse(now));
  const query = filter.query?.trim() ?? "";
  const searchMatches = searchMatchesFor(query, props.searchState);
  // oxlint-disable-next-line t3code/no-manual-memo -- Keep layout independent of selection and countdown ticks even without React Compiler.
  const flow = useMemo(
    () => buildFlow(data, index, filter, epoch, lineup.roster.keys, searchMatches),
    [data, index, filter, epoch, lineup.roster.keys, searchMatches],
  );
  if (revealed !== selected) {
    setRevealed(selected);
    // The overview keeps its place beside the inspector. The report gives way to the task.
    if (selected && view === "digest") setView("board");
    // A task the list already shows needs nothing revealed, such as one found by its chat alone.
    if (task && !flow.entries.has(task.id)) {
      // A picked task always shows. Drop whichever narrowing filter would hide it.
      const wide: AstraFilter = revealFilter(listTask(task), index, filter);
      const late = filter.deadline && deadlineKind(task, Date.parse(now)) !== filter.deadline;
      const hidden = wide.domainScope !== "factory" || !matchesBoard(task, wide);
      const next =
        hidden && (wide.owner || wide.lane) ? { ...wide, owner: null, lane: null } : wide;
      if (late) setFilter({ ...next, deadline: null });
      else if (next !== filter) setFilter(next);
    }
  }

  const pick = useStableCallback((id?: string) => {
    if (id === selected) return;
    if (!id) setTrail([]);
    else if (selected) setTrail([...trail, { id: selected, filter }]);
    onPick(id);
  });
  const dismiss = (reason: "button" | "escape") => {
    const last = trail.at(-1);
    if (reason === "escape" && last) {
      setTrail(trail.slice(0, -1));
      setFilter(last.filter);
      onPick(last.id);
    } else if (reason === "escape" && router.state.location.state.graphReturnOnEscape) onClose();
    else pick();
  };
  const change = (next: AstraFilter) => {
    if (selected) pick();
    setFilter(next);
    setView("board");
  };
  const variant = useFactoryUiVariant();
  // Personal work has neither a report nor agents to watch. The Opus overview holds both extra pages.
  const shown =
    filter.domainScope !== "factory"
      ? "board"
      : variant === "opus" && (view === "live" || view === "lineup")
        ? "overview"
        : view;
  const show = (next: FactoryView) => {
    if (selected) pick();
    if (next !== "board") setFilter(initialGraphFilter);
    setView(next);
  };
  const reset = () => change(unnarrowed(filter));
  // The search box drives the ranked list: Enter opens the result the arrow keys rest on.
  const cursor = useSearchCursor(flow.searchResults, query);
  const openResult = () => {
    if (cursor.active)
      openFactorySearchResult(cursor.active, query, data.environmentId, { pick, onOpenChat });
  };
  const toggleLineup = useStableCallback((node: Task) => {
    if (readOnly || commands.busy) return;
    const state = lineupState(node, lineup.roster);
    const key = taskRosterKey(node.id);
    if (state === "in") return lineup.remove(key);
    if (state !== "add") return;
    lineup.add(key);
    if (taskBand(node) === "parked") {
      void commands.submit({ ...graphSubject(data.environmentId, node), action: "unpark" });
    }
  });
  const graph = { ...props, onPick: pick };
  const onBoard = (owner: Ownership) => change({ ...initialGraphFilter, owner });
  const overrides = pendingOverrides(data.board?.founderOverrides);
  const resolveOverride = (overrideId: string, decision: "approve" | "reject") =>
    void commands.submit({
      environmentId: data.environmentId,
      action: "resolve_override",
      overrideId,
      decision,
    });
  return (
    <div
      className={cn(
        incidentTheme,
        "flex min-h-0 min-w-0 flex-1 flex-col bg-(--incident-ground) text-foreground",
      )}
      data-graph-view={shown}
      data-factory-ui={variant}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          creation ||
          !(event.target instanceof Node) ||
          !event.currentTarget.contains(event.target)
        )
          return;
        if (
          event.target instanceof HTMLInputElement &&
          event.target.type === "search" &&
          event.target.value
        )
          return;
        event.stopPropagation();
        if (selected) dismiss("escape");
        else if (isNarrowed(filter)) reset();
        else if (shown !== "overview" && filter.domainScope === "factory") setView("overview");
        else onClose();
      }}
    >
      <GraphHeader
        variant={variant}
        graph={graph}
        filter={filter}
        flow={flow}
        change={change}
        create={() => create({ kind: "create", domain: filter.domainScope })}
        view={shown}
        show={show}
        addToLineup={toggleLineup}
        onSearchMove={cursor.move}
        onSearchOpen={openResult}
      />
      {variant === "astra" && filter.domainScope === "factory" ? (
        <AstraFactoryNav environmentId={data.environmentId} view={shown} show={show} />
      ) : null}
      {shown === "board" && <FilterBar flow={flow} filter={filter} change={change} />}
      {filter.domainScope === "factory" && (
        <>
          <FleetBanner
            providers={data.board?.providers}
            busy={commands.busy}
            readOnly={readOnly}
            onCommand={(providerId, providerAction) =>
              void commands.submit({
                environmentId: data.environmentId,
                action: "provider_action",
                providerId,
                providerAction,
              })
            }
          />
          <FounderOverrideList
            overrides={overrides}
            busy={commands.busy}
            readOnly={readOnly}
            onResolve={resolveOverride}
            className="max-h-[40%] shrink-0 overflow-y-auto border-b border-(--incident-line) px-4 py-2 [&>li]:max-w-2xl"
          />
        </>
      )}
      <div className="@container/graph relative flex min-h-0 flex-1">
        {shown === "digest" ? (
          <DailyDigestPanel
            windowHours={windowHours}
            setWindowHours={setWindowHours}
            graph={graph}
          />
        ) : shown === "board" ? (
          <FactoryList
            flow={flow}
            selected={selected}
            pick={pick}
            commands={commands}
            onOpenChat={onOpenChat}
            roster={lineup.roster}
            toggleLineup={toggleLineup}
            reset={reset}
            change={change}
            filter={filter}
            now={now}
            activeResult={cursor.active?.entry.task.id ?? null}
            searching={!!props.searchState?.loading}
          />
        ) : variant === "astra" ? (
          <AstraFactoryOverview
            graph={graph}
            flow={flow}
            view={shown}
            show={show}
            toggleLineup={toggleLineup}
            filterByOwner={onBoard}
          />
        ) : variant === "opus" ? (
          <FactoryOverview
            graph={graph}
            flow={flow}
            addToLineup={toggleLineup}
            windowHours={windowHours}
            setWindowHours={setWindowHours}
            onFullReport={() => show("digest")}
            onBoard={onBoard}
          />
        ) : (
          <HybridFactoryOverview
            graph={graph}
            flow={flow}
            view={shown}
            toggleLineup={toggleLineup}
            windowHours={windowHours}
            setWindowHours={setWindowHours}
            onFullReport={() => show("digest")}
            onBoard={onBoard}
          />
        )}
        {task && (
          <TaskInspector
            key={task.id}
            node={task}
            commands={commands}
            lineup={lineup}
            humanSeats={!!data.factoryHealth}
            overrides={overrides.filter((override) => overrideTouches(override, task.id))}
            onResolveOverride={resolveOverride}
            index={index}
            nesting={flow.nesting}
            onPick={pick}
            onClose={dismiss}
            onCreate={create}
            onOpen={onOpenChat}
          />
        )}
        {selected && !task && (
          <div
            role="status"
            className="absolute top-3 right-3 flex items-center gap-3 rounded-lg border border-border bg-card p-3 text-sm"
          >
            Task unavailable in Factory.
            <Button size="sm" onClick={() => pick()}>
              Dismiss
            </Button>
          </div>
        )}
      </div>
      {shown === "board" ? props.pages : null}
      {creation && (
        <TaskDialog
          creation={creation}
          index={index}
          commands={commands}
          onClose={() => create(null)}
          onCreated={(id, domainScope) => {
            create(null);
            setFilter({ ...initialGraphFilter, domainScope });
            pick(id);
          }}
        />
      )}
    </div>
  );
}
