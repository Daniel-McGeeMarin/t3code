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
import { useEffect, useMemo, useState } from "react";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { Button } from "../../ui/button";
import { TaskDialog, type Creation, type GraphCommands } from "../GraphControls";
import { TaskInspector } from "../TaskInspector";
import { useClusterLink } from "../useClusterLink";
import { FilterBar, GraphHeader } from "./Controls";
import { DailyDigestPanel } from "./DailyDigestPanel";
import { matchesBoard } from "./factory";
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
}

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
  // The digest covers the whole Factory, so anything that narrows or picks a task leaves it.
  const [view, setView] = useState<"board" | "digest">("board");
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
    if (selected) setView("board");
    // A task the list already shows needs nothing revealed, such as one found by its chat alone.
    if (task && !flow.entries.has(task.id)) {
      // A picked task always shows. Drop whichever narrowing filter would hide it.
      const shown: AstraFilter = revealFilter(listTask(task), index, filter);
      const late = filter.deadline && deadlineKind(task, Date.parse(now)) !== filter.deadline;
      const hidden = shown.domainScope !== "factory" || !matchesBoard(task, shown);
      const next =
        hidden && (shown.owner || shown.lane) ? { ...shown, owner: null, lane: null } : shown;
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
  const digestOpen = view === "digest" && filter.domainScope === "factory";
  const toggleDigest = () => {
    if (selected) pick();
    setView(digestOpen ? "board" : "digest");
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
      className="flex min-h-0 min-w-0 flex-1 flex-col text-foreground"
      data-graph-view=""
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
        else if (digestOpen) setView("board");
        else if (isNarrowed(filter)) reset();
        else onClose();
      }}
    >
      <GraphHeader
        graph={graph}
        filter={filter}
        flow={flow}
        change={change}
        create={() => create({ kind: "create", domain: filter.domainScope })}
        digestOpen={digestOpen}
        toggleDigest={toggleDigest}
        addToLineup={toggleLineup}
        onSearchMove={cursor.move}
        onSearchOpen={openResult}
      />
      {!digestOpen && <FilterBar flow={flow} filter={filter} change={change} />}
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
            className="max-h-[40%] shrink-0 overflow-y-auto border-b border-warning/30 px-4 py-2 [&>li]:max-w-2xl"
          />
        </>
      )}
      <div className="@container/graph relative flex min-h-0 flex-1">
        {digestOpen ? (
          <DailyDigestPanel
            environmentId={data.environmentId}
            onOpenChat={onOpenChat}
            onAskManager={props.onAskManager}
            askManagerDisabled={props.askManagerDisabled}
          />
        ) : (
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
