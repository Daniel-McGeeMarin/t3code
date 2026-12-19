// oxlint-disable t3code/no-untranslated-copy -- Astra graph uses English copy.
import { useRouter } from "@tanstack/react-router";
import {
  overrideTouches,
  pendingOverrides,
  turnThread,
} from "@t3tools/client-runtime/state/factory-board";
import { taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  graphSubject,
  initialGraphFilter,
  matchTaskProject,
  revealFilter,
  taskBand,
  type GraphIndex,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGraphResponse, ScopedThreadRef } from "@t3tools/contracts";
import type { useFactoryLineup } from "../../../hooks/useFactoryRoster";
import { useEffect, useMemo, useState } from "react";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { useProjects } from "../../../state/entities";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";
import { Button } from "../../ui/button";
import {
  openTurnChat,
  workerThread,
  TaskDialog,
  type Creation,
  type GraphCommands,
} from "../GraphControls";
import { TaskInspector } from "../TaskInspector";
import { useClusterLink } from "../useClusterLink";
import { FilterBar, GraphHeader } from "./Controls";
import { matchesBoard } from "./factory";
import { FleetBanner } from "./FleetBanner";
import { FounderOverrideList } from "./FounderOverrides";
import {
  buildFlow,
  deadlineEpoch,
  deadlineKind,
  isNarrowed,
  lineupState,
  unnarrowed,
  type AstraFilter,
} from "./flow";
import { DeadlineClock, Timeline } from "./Timeline";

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
  readonly onClose: () => void;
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
    task ? revealFilter(task, index, initialGraphFilter) : initialGraphFilter,
  );
  useClusterLink(filter, setFilter);
  const [revealed, setRevealed] = useState(selected);
  const [creation, create] = useState<Creation | null>(null);
  const [trail, setTrail] = useState<{ id: string; filter: AstraFilter }[]>([]);
  if (revealed !== selected) {
    setRevealed(selected);
    if (task) {
      // A picked task always shows. Drop whichever narrowing filter would hide it.
      const shown: AstraFilter = revealFilter(task, index, filter);
      const late = filter.deadline && deadlineKind(task, Date.parse(now)) !== filter.deadline;
      const hidden = shown.domainScope !== "factory" || !matchesBoard(task, shown);
      const next =
        hidden && (shown.owner || shown.lane) ? { ...shown, owner: null, lane: null } : shown;
      if (late) setFilter({ ...next, deadline: null });
      else if (next !== filter) setFilter(next);
    }
  }

  const epoch = deadlineEpoch(index, Date.parse(now));
  // oxlint-disable-next-line t3code/no-manual-memo -- Keep layout independent of selection and countdown ticks even without React Compiler.
  const flow = useMemo(() => buildFlow(data, index, filter, epoch), [data, index, filter, epoch]);
  const pick = useStableCallback((id?: string) => {
    if (id === selected) return;
    if (!id) setTrail([]);
    else if (selected) setTrail([...trail, { id: selected, filter }]);
    onPick(id);
  });
  const projects = useProjects();
  const chat = useStableCallback(async (node: Task) => {
    if (commands.busy) return;
    if (turnThread(node, commands.environmentId) ?? workerThread(node))
      return openTurnChat(node, commands, onOpenChat);
    if (readOnly || taskBand(node) !== "frontier") return;
    const { environmentId } = commands;
    const projectId = matchTaskProject(
      node.project,
      projects.filter((p) => p.environmentId === environmentId && !p.archivedAt),
    );
    const result = await commands.submit({
      ...graphSubject(environmentId, node),
      action: "start",
      ...(node.detailLoaded === false ? {} : { starterPrompt: node.starterPrompt?.trim() || null }),
      ...(projectId ? { projectId } : {}),
    });
    if (result?.threadId)
      onOpenChat({ environmentId: result.environmentId, threadId: result.threadId }, result.draft);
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
  };
  const reset = () => change(unnarrowed(filter));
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
        addToLineup={toggleLineup}
      />
      <FilterBar flow={flow} filter={filter} change={change} />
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
      <div className="relative flex min-h-0 flex-1">
        <SharedTooltipProvider>
          <DeadlineClock value={now}>
            <Timeline
              flow={flow}
              selected={selected}
              pick={pick}
              chat={chat}
              roster={lineup.roster}
              toggleLineup={toggleLineup}
              readOnly={readOnly}
              busy={commands.busy}
              reset={reset}
              filter={filter}
            />
          </DeadlineClock>
        </SharedTooltipProvider>
        {task && (
          <div className="absolute inset-y-0 right-0 z-10 w-full max-w-[440px] bg-background/85">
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
          </div>
        )}
        {selected && !task && (
          <div
            role="status"
            className="absolute top-3 right-3 flex items-center gap-3 rounded-lg border border-border bg-card p-3 text-sm"
          >
            Task unavailable in this graph.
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
