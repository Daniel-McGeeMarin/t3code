// oxlint-disable t3code/no-untranslated-copy -- Astra graph skin uses English copy.
import { rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  directionalTaskChain,
  initialGraphFilter,
  linkedFactoryProgress,
  nestedSubtasks,
  revealFilter,
  taskBand,
  teammate,
  visibleTask,
  type GraphFilter,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain } from "@t3tools/contracts";
import { ListIcon, RouteIcon, TargetIcon, ZapIcon } from "lucide-react";
import { useState } from "react";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";
import { Button } from "../../ui/button";
import { Choice, TaskDialog, type Creation } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { TaskInspector } from "../TaskInspector";
import { byImpact, dependencyPaths, groups, taskState, type Group } from "./paths";
import { Routes, RouteNav } from "./Routes";
import { Slots } from "./Slots";
import { states, TaskRow, type Board } from "./Tasks";
import { Toolbar } from "./Toolbar";
import s from "./board.module.css";

type View = Group | "open";
type Location = { filter: GraphFilter; view: View; expanded: boolean };
const initial: Location = { filter: initialGraphFilter, view: "open", expanded: false };

function rowsFor(board: Board, tasks: Task[], view: View) {
  const { data, index, nesting } = board;
  const compare = byImpact(data.leverageRanking);
  const bucket = (t: Task) => taskState(t, index, nesting);
  const visible = tasks.filter((t) =>
    view === "open" ? bucket(t) !== "completed" : bucket(t) === view,
  );
  const available = new Set(visible.map((t) => t.id));
  const rows: { task: Task; nested: boolean }[] = [];
  const sorted = visible
    .filter((t) => !available.has(nesting.host.get(t.id) ?? ""))
    .sort((a, b) =>
      view === "completed"
        ? (b.doneAt ?? b.updatedAt).localeCompare(a.doneAt ?? a.updatedAt)
        : groups.indexOf(bucket(a)) - groups.indexOf(bucket(b)) || compare(a, b),
    );
  for (const task of sorted) {
    rows.push({ task, nested: false });
    for (const child of nesting.subtasks.get(task.id) ?? []) {
      if (available.has(child.id)) rows.push({ task: child, nested: true });
    }
  }
  return rows;
}

function Worklist({
  board,
  rows,
  factory,
  lock,
  reset,
}: {
  board: Board;
  rows: ReturnType<typeof rowsFor>;
  factory: boolean;
  lock: ((key: string) => void) | null;
  reset: () => void;
}) {
  return (
    <section
      className={s.worklist}
      aria-label="Task list"
      data-task-viewport=""
      data-locking={!!lock || undefined}
      data-dense={rows.length > 21 || undefined}
    >
      <div className={s.columnBar}>
        <div className={s.columns}>
          <span>Status</span>
          <span>Priority</span>
          <span>Task</span>
          <span className={s.project}>{factory ? "Cluster" : "Prerequisites"}</span>
          <span className={s.impact}>Unlocks</span>
          <span className={s.place}>{factory ? "Slot" : "Focus"}</span>
        </div>
      </div>
      {rows.map(({ task, nested }) => (
        <TaskRow key={task.id} task={task} nested={nested} board={board} lock={lock} />
      ))}
      {!rows.length && (
        <div className={s.empty}>
          <p>{lock ? "No tasks are available to add." : "No tasks match this view."}</p>
          <Button size="sm" variant="outline" onClick={reset}>
            Show all open tasks
          </Button>
        </div>
      )}
    </section>
  );
}

export function AstraGraphView(props: GraphSkinProps) {
  const { data, index, commands, selected, onPick, onClose, lineup, readOnly } = props;
  const [location, setLocation] = useState(initial);
  const [history, setHistory] = useState<(Location & { id: string })[]>([]);
  const [creation, create] = useState<Creation | null>(null);
  const [choosing, choose] = useState(false);
  const [hovered, hover] = useState<string | null>(null);
  const [revealed, reveal] = useState<string | null>(null);
  const { filter, expanded, view } = location;
  const factory = filter.domainScope === "factory";
  const node = selected ? index.tasks.get(selected) : undefined;
  const nesting = nestedSubtasks(index, filter);
  if (revealed !== selected) {
    reveal(selected);
    if (node) {
      const next = revealFilter(node, index, filter);
      const status = taskState(node, index, nesting);
      const completed = status === "completed";
      if (next !== filter || (view === "open" ? completed : status !== view)) {
        setLocation({ ...location, filter: next, view: completed ? "completed" : "open" });
      }
    }
  }
  const dismiss = () => {
    hover(null);
    setHistory([]);
    onPick();
  };
  const pick = (id?: string) => {
    if (!id) return dismiss();
    if (selected === id) return;
    hover(null);
    if (node) setHistory([...history, { id: node.id, ...location }]);
    choose(false);
    onPick(id);
  };
  const back = (escape: boolean) => {
    const previous = history.at(-1);
    if (previous) {
      setHistory(history.slice(0, -1));
      setLocation({ filter: previous.filter, view: previous.view, expanded: previous.expanded });
      onPick(previous.id);
    } else if (escape && window.history.state?.graphReturnOnEscape) onClose();
    else dismiss();
  };
  const navigate = (next: Location) => {
    if (selected) dismiss();
    setLocation(next);
    choose(false);
    hover(null);
  };
  const change = (next: GraphFilter) => {
    const switching = next.domainScope !== filter.domainScope;
    navigate({
      ...initial,
      filter: switching ? { ...next, coreOnly: false } : next,
      view: switching ? "open" : view,
    });
  };
  const reset = () =>
    navigate({ ...initial, filter: { ...initialGraphFilter, domainScope: filter.domainScope } });
  const picking = factory && !readOnly && choosing && rosterHasOpenSlot(lineup.roster);
  const chain = directionalTaskChain(index, hovered ?? selected);
  const highlighted = new Set([...chain.upstreamNodes, ...chain.downstreamNodes]);
  if (hovered) highlighted.add(hovered);
  const board: Board = { ...props, onPick: pick, nesting, hover, highlighted };
  const tasks = [...index.tasks.values()].filter((t) => visibleTask(t, index, filter));
  const views = ["open", ...groups] as const;
  const counts = { open: 0, needs: 0, working: 0, ready: 0, blocked: 0, parked: 0, completed: 0 };
  for (const task of tasks) {
    const group = taskState(task, index, nesting);
    counts[group]++;
    if (group !== "completed") counts.open++;
  }
  const rows = rowsFor(board, tasks, view).filter(
    ({ task }) =>
      !picking ||
      (!teammate(task, index) &&
        !lineup.roster.keys.has(taskRosterKey(task.id)) &&
        (lineup.roster.offKeys.has(taskRosterKey(task.id)) ||
          (taskDomain(task) === "factory" &&
            task.kind !== "errand" &&
            task.kind !== "incident" &&
            taskBand(task) === "parked"))),
  );
  const visible = new Set(rows.map((r) => r.task.id));
  const scope = {
    ...initialGraphFilter,
    domainScope: filter.domainScope,
    includeParked: filter.includeParked,
    allOwners: filter.allOwners,
  };
  const context = [...index.tasks.values()].filter((t) => visibleTask(t, index, scope));
  const paths = dependencyPaths(index, context, data.leverageRanking).filter((path) =>
    path.some((t) => visible.has(t.id)),
  );
  const goals = factory
    ? []
    : rows.map((r) => r.task).filter((t) => linkedFactoryProgress(t, index));
  const map = (paths.length > 0 || goals.length > 0) && !picking;
  const focused = expanded && map;
  const toggle = () => navigate({ ...location, expanded: !focused });
  const lock = (key: string) => {
    lineup.add(key);
    const nodeId = key.startsWith("node:") ? key.slice(5) : null;
    const task = nodeId ? index.tasks.get(nodeId) : undefined;
    if (task && taskBand(task) === "parked" && !readOnly) {
      void commands.submit({
        environmentId: data.environmentId,
        nodeId: task.id,
        ...(typeof task.revision === "number" ? { expectedRevision: task.revision } : {}),
        action: "unpark",
      });
    }
    choose(false);
  };
  return (
    <SharedTooltipProvider>
      <div
        className={s.board}
        onKeyDown={(e) => {
          if (
            e.key !== "Escape" ||
            e.defaultPrevented ||
            creation ||
            !(e.target instanceof Node) ||
            !e.currentTarget.contains(e.target)
          )
            return;
          if (e.target instanceof HTMLInputElement && e.target.type === "search" && e.target.value)
            return;
          if (selected) back(true);
          else if (picking) choose(false);
          else if (focused) toggle();
          else if (filter.query || filter.cluster || filter.coreOnly || view !== "open") reset();
          else onClose();
          e.stopPropagation();
        }}
      >
        <Toolbar
          board={board}
          filter={filter}
          change={change}
          create={() => create({ kind: "create", domain: filter.domainScope })}
        />
        {factory && (
          <Slots
            board={board}
            picking={picking}
            toggle={() => {
              if (!picking) reset();
              choose(!picking);
            }}
          />
        )}
        <div className={s.switches}>
          {!picking && (
            <div className={s.compactViews}>
              <Choice
                label="Filter by status"
                value={view}
                options={views.map((group) => ({
                  value: group,
                  label:
                    (group === "open" ? "Open" : states[group].label) + " (" + counts[group] + ")",
                }))}
                onChange={(value) => navigate({ ...location, view: value, expanded: false })}
              />
            </div>
          )}
          {picking ? (
            <p>Choose a task to lock into the lineup.</p>
          ) : (
            <div className={s.views} role="group" aria-label="Filter by status">
              {views.map((group) => {
                const Icon = group === "open" ? ListIcon : states[group].icon;
                return (
                  <button
                    key={group}
                    type="button"
                    data-task-status={group}
                    aria-pressed={group === view}
                    onClick={() => navigate({ ...location, view: group, expanded: false })}
                  >
                    <Icon aria-hidden size={15} />
                    {group === "open" ? "Open" : states[group].label}
                    <span>{counts[group]}</span>
                  </button>
                );
              })}
            </div>
          )}
          {!picking && (
            <button
              type="button"
              className={s.core}
              aria-pressed={filter.coreOnly}
              onClick={() => change({ ...filter, coreOnly: !filter.coreOnly })}
            >
              {factory ? <ZapIcon size={15} /> : <TargetIcon size={15} />}
              {factory ? "Core levers" : "Goals"}
            </button>
          )}
          {map && (
            <button type="button" className={s.mapToggle} aria-pressed={focused} onClick={toggle}>
              {focused ? <ListIcon size={16} /> : <RouteIcon size={16} />}
              {focused ? "List" : "Paths"}
            </button>
          )}
        </div>
        <div className={s.content} data-inspecting={!!node || undefined}>
          {!focused && (
            <Worklist
              key={JSON.stringify([filter, view, picking])}
              board={board}
              rows={rows}
              factory={factory}
              lock={picking ? lock : null}
              reset={reset}
            />
          )}
          {map && (!node || focused) && (
            <Routes board={board} paths={paths} goals={goals} expanded={focused} toggle={toggle} />
          )}
          {node && (
            <div className={s.detail}>
              <RouteNav
                key={"nav" + node.id}
                board={board}
                task={node}
                back={history.length ? () => back(false) : null}
              />
              <TaskInspector
                key={node.id}
                node={node}
                commands={commands}
                lineup={lineup}
                index={index}
                nesting={nesting}
                onPick={pick}
                onClose={(reason) => (reason === "escape" ? back(true) : dismiss())}
                onCreate={create}
                onOpen={props.onOpenChat}
              />
            </div>
          )}
          {selected && !node && (
            <div className={s.unavailable} role="status">
              Task unavailable in this graph.
              <Button size="sm" onClick={dismiss}>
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
              setLocation({ ...initial, filter: { ...initialGraphFilter, domainScope } });
              pick(id);
            }}
          />
        )}
      </div>
    </SharedTooltipProvider>
  );
}
