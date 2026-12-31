// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { lineupHistoryStatus } from "@t3tools/client-runtime/state/factory-board";
import { focusRowKey, focusTime, rosterHasOpenSlot } from "@t3tools/client-runtime/state/focus";
import { landmark, type Task } from "@t3tools/client-runtime/state/task-graph";
import { ArrowUpRightIcon, HistoryIcon, PinIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { ToneDot } from "../../watch/incidentLook";
import { LineupSlots } from "../LineupTray";
import type { AstraGraphViewProps } from "./AstraGraphView";
import { NewTurnButton } from "./FactoryControls";
import type { Flow } from "./flow";

type Graph = AstraGraphViewProps;
const heading = "flex items-center gap-2 text-base font-semibold tracking-tight";
const count = "font-mono text-xs font-normal text-secondary-label tabular-nums";
const row =
  "flex min-w-0 w-full cursor-pointer items-center gap-2.5 rounded-md py-2 text-start text-sm outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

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

function History({ graph }: { graph: Graph }) {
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
      <h2 className={heading}>
        <HistoryIcon className="size-4 text-secondary-label" />
        Lineup history <span className={count}>{history.length}</span>
      </h2>
      {history.length > 4 && (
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
        {rows.map((item) => {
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
export function FactoryLineupView({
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
