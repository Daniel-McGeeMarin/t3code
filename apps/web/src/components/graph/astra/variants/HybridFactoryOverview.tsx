// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import type { Task } from "@t3tools/client-runtime/state/task-graph";
import { useState } from "react";

import { focusEnvironment } from "../../../../state/focus";
import { useEnvironmentQuery } from "../../../../state/query";
import type { AstraGraphViewProps, FactoryView } from "../AstraGraphView";
import type { ReportWindow } from "../DailyDigestPanel";
import type { Ownership } from "../factory";
import {
  byGroup,
  DailyReport,
  liveRank,
  LiveTask,
  LiveWork,
  NeedsYou,
  Pulse,
} from "../FactoryOverview";
import type { Flow } from "../flow";
import { FactoryColumns, LineupHistoryView, RunningRail } from "./AstraFactoryOverview";

/** Fewer than the Opus overview shows, so the live graph starts on the first screen. */
const RECEIPTS = 4;

interface HybridProps {
  graph: AstraGraphViewProps;
  flow: Flow;
  windowHours: ReportWindow;
  setWindowHours: (hours: ReportWindow) => void;
  onFullReport: () => void;
  onBoard: (owner: Ownership) => void;
}

const liveEntries = (flow: Flow) =>
  byGroup(flow, "active").sort((a, b) => liveRank(a.task) - liveRank(b.task));

function Overview({
  graph,
  flow,
  windowHours,
  setWindowHours,
  onFullReport,
  onBoard,
}: HybridProps) {
  const { environmentId } = graph.commands;
  const report = useEnvironmentQuery(
    focusEnvironment.digest({ environmentId, input: { windowHours } }),
  );
  const needs = byGroup(flow, "needs_you");
  const live = liveEntries(flow);
  return (
    <div
      role="region"
      aria-label="Factory overview"
      data-factory-overview="hybrid"
      tabIndex={0}
      className="@container/overview scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain outline-none"
    >
      <div className="mx-auto max-w-[84rem] space-y-4 px-4 pt-3 pb-12 @3xl/overview:px-6">
        <Pulse
          compact
          flow={flow}
          digest={report.data}
          windowHours={windowHours}
          live={live}
          onBoard={onBoard}
        />
        <div className="grid gap-x-6 gap-y-5 @4xl/overview:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
          <DailyReport
            room={RECEIPTS}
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
      </div>
    </div>
  );
}

function LiveAgents({ graph, flow }: Pick<HybridProps, "graph" | "flow">) {
  const [chosen, setChosen] = useState<string | null>(null);
  const live = liveEntries(flow);
  const current = live.find(({ task }) => task.id === chosen) ?? live[0];
  if (!current)
    return (
      <p role="status" className="flex-1 px-4 py-16 text-center text-sm text-secondary-label">
        No agent is running. Queued work starts by itself as slots open.
      </p>
    );
  return (
    <FactoryColumns slimRail page="live">
      <RunningRail entries={live} selected={current.task.id} onSelect={setChosen} />
      <div className="min-w-0 self-start rounded-lg border border-(--incident-line) bg-(--incident-panel)/40">
        <LiveTask full entry={current} graph={graph} flow={flow} />
      </div>
    </FactoryColumns>
  );
}

/**
 * The Hybrid design: the Opus vitals and agent graph on an overview that fits one screen, with
 * Astra's own pages for live agents and for the lineup and its history.
 */
export function HybridFactoryOverview({
  view,
  toggleLineup,
  ...props
}: HybridProps & {
  view: Exclude<FactoryView, "board" | "digest">;
  toggleLineup: (task: Task) => void;
}) {
  return view === "live" ? (
    <LiveAgents graph={props.graph} flow={props.flow} />
  ) : view === "lineup" ? (
    <FactoryColumns page="lineup">
      <LineupHistoryView graph={props.graph} flow={props.flow} toggleLineup={toggleLineup} />
    </FactoryColumns>
  ) : (
    <Overview {...props} />
  );
}
