// oxlint-disable t3code/no-untranslated-copy -- Original+ graph skin uses English copy.
import { rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  domainCounts,
  factoryClusters,
  initialGraphFilter,
  nestedSubtasks,
  revealFilter,
  taskBand,
  visibleTask,
  type GraphFilter,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { TaskDialog, type Creation } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { LineupTray } from "../LineupTray";
import { toggleTaskGraph } from "../navigation";
import { TaskInspector } from "../TaskInspector";
import { useClusterLink } from "../useClusterLink";
import { PlusBoard } from "./PlusBoard";
import { ClusterChips, PlusToolbar } from "./PlusToolbar";

/**
 * The Original+ graph skin: Original's cards, bands and theme, with the dependency lines untangled.
 * Every chain of dependent tasks gets its own lane that reads top to bottom, and the tasks that
 * depend on nothing sit beside the lanes, gathered by cluster.
 */
export function OriginalPlusGraphView({
  data,
  index,
  selected,
  readOnly,
  commands,
  lineup,
  onPick,
  onOpenChat,
  onOpenManager,
  onClose,
  skin,
  onSelectSkin,
}: GraphSkinProps) {
  const router = useRouter();
  const [filter, setFilter] = useState<GraphFilter>(initialGraphFilter);
  useClusterLink(filter, setFilter);
  const [creation, setCreation] = useState<Creation | null>(null);
  // An empty lineup slot is waiting for a card. Cards that can take it say "Lock in".
  const [picking, setPicking] = useState(false);
  // Everything derived from the whole graph is computed once per graph and filter.
  // Hovering, tracing and selecting a card never run these again.
  // oxlint-disable-next-line t3code/no-manual-memo -- the nesting keys the board layout, so it must keep one identity per graph and filter
  const nesting = useMemo(() => nestedSubtasks(index, filter), [index, filter]);
  // oxlint-disable-next-line t3code/no-manual-memo -- a full pass over every task, kept off the hover and selection path
  const counts = useMemo(() => domainCounts(index, filter), [index, filter]);
  // oxlint-disable-next-line t3code/no-manual-memo -- a full pass over every task, kept off the hover and selection path
  const clusters = useMemo(
    () => (filter.domainScope === "factory" ? factoryClusters(index, filter) : []),
    [index, filter],
  );
  const node = selected ? index.tasks.get(selected) : undefined;
  // Selecting a task from the other world, such as a linked Factory prerequisite, switches tabs.
  const reveal = (task: Task) => {
    const next = revealFilter(task, index, filter);
    if (next !== filter) setFilter(next);
  };
  // A link from Chats or a thread selects a task without going through `pick`.
  const [revealed, setRevealed] = useState<string | null>(null);
  if (revealed !== selected) {
    setRevealed(selected);
    if (node) reveal(node);
  }
  // Cards are memoized, so the handlers they receive keep one identity for the life of the board.
  const pick = useStableCallback((id: string) => {
    const task = index.tasks.get(id);
    if (task) reveal(task);
    onPick(id);
  });
  const openChat = useStableCallback((ref: ScopedThreadRef, draft?: string) =>
    onOpenChat(ref, draft),
  );
  const toggleLineup = useStableCallback((id: string) => {
    const task = index.tasks.get(id);
    if (!task) return;
    const key = taskRosterKey(id);
    if (lineup.roster.keys.has(key)) {
      lineup.remove(key);
      return;
    }
    lineup.add(key);
    // Locking a parked task into the lineup also brings it back to the graph.
    if (taskBand(task) === "parked") {
      void commands.submit({
        environmentId: data.environmentId,
        nodeId: task.id,
        ...(typeof task.revision === "number" ? { expectedRevision: task.revision } : {}),
        action: "unpark",
      });
    }
    setPicking(false);
  });
  const changeFilter = (next: GraphFilter) => {
    setFilter(next);
    if (node && !visibleTask(node, index, next)) onPick();
  };
  const lineupOpen = rosterHasOpenSlot(lineup.roster);
  const factory = filter.domainScope === "factory";
  return (
    <div
      data-graph-skin="original-plus"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || !picking) return;
        event.preventDefault();
        setPicking(false);
      }}
    >
      <PlusToolbar
        data={data}
        filter={filter}
        counts={counts}
        commands={commands}
        readOnly={readOnly}
        skin={skin}
        onSelectSkin={onSelectSkin}
        onFilter={changeFilter}
        onPick={pick}
        onOpenManager={onOpenManager}
        onCreate={() => setCreation({ kind: "create", domain: filter.domainScope })}
        onClose={onClose}
      />
      <div className="@container/graph relative flex min-h-0 flex-1">
        <div className={cn("flex min-w-0 flex-1 flex-col", node && "invisible @3xl/graph:visible")}>
          {clusters.length ? (
            <ClusterChips clusters={clusters} filter={filter} onFilter={changeFilter} />
          ) : null}
          {factory ? (
            <LineupTray
              lineup={lineup}
              index={index}
              nesting={nesting}
              readOnly={readOnly}
              picking={picking && lineupOpen}
              onPicking={setPicking}
              onPick={pick}
            />
          ) : null}
          <PlusBoard
            data={data}
            index={index}
            nesting={nesting}
            filter={filter}
            selected={selected}
            commands={commands}
            roster={lineup.roster}
            picking={picking}
            counts={counts}
            onPick={pick}
            onOpen={openChat}
            onToggleLineup={readOnly ? null : toggleLineup}
            onReset={() => setFilter({ ...initialGraphFilter, domainScope: filter.domainScope })}
            onShowDomain={(domainScope) => changeFilter({ ...filter, domainScope, cluster: null })}
          />
        </div>
        {node ? (
          <TaskInspector
            key={node.id}
            node={node}
            commands={commands}
            index={index}
            nesting={nesting}
            lineup={lineup}
            onPick={pick}
            onClose={(reason) => {
              if (reason === "escape" && router.state.location.state.graphReturnOnEscape) {
                void toggleTaskGraph(router);
              } else onPick();
            }}
            onCreate={setCreation}
            onOpen={openChat}
          />
        ) : null}
        {selected && !node ? (
          <div
            className="surface-glass absolute right-3 bottom-4 flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs"
            role="status"
          >
            Task unavailable in this graph.
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label="Dismiss"
              onClick={() => onPick()}
            >
              <XIcon />
            </Button>
          </div>
        ) : null}
      </div>
      {creation ? (
        <TaskDialog
          creation={creation}
          index={index}
          commands={commands}
          onClose={() => setCreation(null)}
          onCreated={(id, domainScope) => {
            setCreation(null);
            // Stay in the world of the new task.
            setFilter({ ...initialGraphFilter, domainScope });
            onPick(id);
          }}
        />
      ) : null}
    </div>
  );
}
