// oxlint-disable t3code/no-untranslated-copy -- Astra graph skin uses English copy.
import { rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  initialGraphFilter,
  revealFilter,
  taskBand,
  type GraphFilter,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { useMemo, useState } from "react";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";
import { Button } from "../../ui/button";
import { openTaskChat, TaskDialog, type Creation } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { TaskInspector } from "../TaskInspector";
import { GraphHeader, Lineup } from "./Controls";
import { buildFlow } from "./flow";
import { Timeline } from "./Timeline";

export function AstraGraphView(props: GraphSkinProps) {
  const { data, index, selected, commands, lineup, onOpenChat, onPick, onClose, readOnly } = props;
  const task = selected ? index.tasks.get(selected) : undefined;
  const [filter, setFilter] = useState<GraphFilter>(() =>
    task ? revealFilter(task, index, initialGraphFilter) : initialGraphFilter,
  );
  const [revealed, setRevealed] = useState(selected);
  const [creation, create] = useState<Creation | null>(null);
  const [trail, setTrail] = useState<{ id: string; filter: GraphFilter }[]>([]);
  if (revealed !== selected) {
    setRevealed(selected);
    if (task) {
      const next = revealFilter(task, index, filter);
      if (next !== filter) setFilter(next);
    }
  }

  // oxlint-disable-next-line t3code/no-manual-memo -- Keep all indexing and layout independent of selection even without React Compiler.
  const flow = useMemo(() => buildFlow(data, index, filter), [data, index, filter]);
  const pick = useStableCallback((id?: string) => {
    if (id === selected) return;
    if (!id) setTrail([]);
    else if (selected) setTrail([...trail, { id: selected, filter }]);
    onPick(id);
  });
  const chat = useStableCallback((node: Task) => {
    void openTaskChat(node, commands, onOpenChat);
  });
  const dismiss = (reason: "button" | "escape") => {
    const last = trail.at(-1);
    if (reason === "escape" && last) {
      setTrail(trail.slice(0, -1));
      setFilter(last.filter);
      onPick(last.id);
    } else if (reason === "escape" && window.history.state?.graphReturnOnEscape) onClose();
    else pick();
  };
  const change = (next: GraphFilter) => {
    if (selected) pick();
    setFilter(next);
  };
  const reset = () => change({ ...initialGraphFilter, domainScope: filter.domainScope });
  const add = (node: Task) => {
    if (readOnly || commands.busy || !rosterHasOpenSlot(lineup.roster)) return;
    lineup.add(taskRosterKey(node.id));
    if (taskBand(node) === "parked") {
      void commands.submit({
        environmentId: data.environmentId,
        nodeId: node.id,
        ...(typeof node.revision === "number" ? { expectedRevision: node.revision } : {}),
        action: "unpark",
      });
    }
  };
  const graph = { ...props, onPick: pick };
  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col text-foreground"
      data-graph-skin-view="astra"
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
        else if (
          filter.query ||
          filter.cluster ||
          filter.coreOnly ||
          filter.allOwners ||
          !filter.includeParked
        )
          reset();
        else onClose();
      }}
    >
      <GraphHeader
        graph={graph}
        filter={filter}
        flow={flow}
        change={change}
        create={() => create({ kind: "create", domain: filter.domainScope })}
      />
      {filter.domainScope === "factory" && <Lineup graph={graph} flow={flow} add={add} />}
      <div className="relative flex min-h-0 flex-1">
        <SharedTooltipProvider>
          <Timeline
            flow={flow}
            selected={selected}
            pick={pick}
            chat={chat}
            lineup={lineup.roster.keys}
            busy={commands.busy}
            reset={reset}
            filter={filter}
          />
        </SharedTooltipProvider>
        {task && (
          <div className="absolute inset-y-0 right-0 z-10 w-full max-w-[440px] bg-background/85">
            <TaskInspector
              key={task.id}
              node={task}
              commands={commands}
              lineup={lineup}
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
