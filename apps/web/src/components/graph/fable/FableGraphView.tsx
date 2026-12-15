// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  directionalTaskChain,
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
import { taskDomain, type TaskDomain } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { observeResize } from "../../../lib/observeResize";
import { TaskDialog, type Creation } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { toggleTaskGraph } from "../navigation";
import { BoardView, Tally, type Trace } from "./Board";
import { Deck } from "./Deck";
import css from "./fable.module.css";
import { Inspector } from "./Inspector";
import { buildBoard, tallyKey, type TallyKey } from "./model";
import type { Spot, TileContext, TileLineup } from "./Tile";
import { TopBar } from "./TopBar";

/**
 * The Fable graph skin: a transit map of the work.
 * What needs you and the lineup sit on a deck above the board. Dependency chains are drawn
 * as left-to-right tracks, and work with nothing in its way is a ledger grouped by cluster.
 */
export function FableGraphView({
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
  const [creation, setCreation] = useState<Creation | null>(null);
  // An empty lineup slot is waiting for a task. Tasks that can take it say "Lock in".
  const [picking, setPicking] = useState(false);
  const [hover, setHover] = useState<string | null>(null);
  const [focus, setFocus] = useState<TallyKey | null>(null);
  // The tasks a jump from the inspector passed through, for its Back control.
  const [trail, setTrail] = useState<readonly string[]>([]);
  const [width, setWidth] = useState(1200);
  const scroller = useRef<HTMLDivElement>(null);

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
  const select = (id: string) => {
    const task = index.tasks.get(id);
    if (task) reveal(task);
    onPick(id);
  };
  const pick = (id: string) => {
    setTrail([]);
    select(id);
  };
  const jump = (id: string) => {
    if (selected && id !== selected) setTrail([...trail, selected]);
    select(id);
  };
  const changeFilter = (next: GraphFilter) => {
    setFilter(next);
    if (node && !visibleTask(node, index, next)) {
      setTrail([]);
      onPick();
    }
  };

  const nesting = nestedSubtasks(index, filter);
  const board = buildBoard(data, index, nesting, filter, width);
  const counts = domainCounts(index, filter);
  const domain = filter.domainScope;
  const other: TaskDomain = domain === "factory" ? "personal" : "factory";
  const clusters = domain === "factory" ? factoryClusters(index, filter) : [];
  const filtered =
    !!filter.query?.trim() ||
    filter.coreOnly ||
    !filter.includeParked ||
    (domain === "factory" && !!filter.cluster);

  const lineupOpen = rosterHasOpenSlot(lineup.roster);
  const slots = [...lineup.roster.keys];
  const slotOf = (id: string) => slots.indexOf(taskRosterKey(id)) + 1 || null;
  const lineupOf = (task: Task): TileLineup | null => {
    const band = taskBand(task);
    if (
      taskDomain(task) !== "factory" ||
      band === "completed" ||
      task.kind === "errand" ||
      task.kind === "incident" ||
      task.owner !== data.primaryOwner
    )
      return null;
    const key = taskRosterKey(task.id);
    const state = lineup.roster.keys.has(key)
      ? "in"
      : lineup.roster.offKeys.has(key) || band === "parked"
        ? "off"
        : null;
    if (!state) return null;
    return {
      state,
      open: lineupOpen,
      picking: picking && lineupOpen,
      ...(readOnly
        ? {}
        : {
            toggle: () => {
              if (state === "in") lineup.remove(key);
              else {
                lineup.add(key);
                if (band === "parked") {
                  void commands.submit({
                    environmentId: data.environmentId,
                    nodeId: task.id,
                    ...(typeof task.revision === "number"
                      ? { expectedRevision: task.revision }
                      : {}),
                    action: "unpark",
                  });
                }
                setPicking(false);
              }
            },
          }),
    };
  };

  // Tracing follows the pointer, and falls back to the selected task. A subtask traces its card.
  const card = (id: string | null) => (id ? (nesting.host.get(id) ?? id) : null);
  const selectedCard = card(board.signals.has(selected ?? "") ? selected : null);
  const target = card(hover) ?? selectedCard;
  const chain = directionalTaskChain(nesting.graph, target);
  const traced = chain.upstreamNodes.size + chain.downstreamNodes.size > 0;
  const traceTask = target ? index.tasks.get(target) : undefined;
  const live = (ids: ReadonlySet<string>) =>
    [...ids].filter((id) => {
      const task = index.tasks.get(id);
      return task && taskBand(task) !== "completed";
    }).length;
  const trace: Trace | null = traceTask
    ? {
        task: traceTask,
        upstream: live(chain.upstreamNodes),
        downstream: live(chain.downstreamNodes),
        edges: new Set([...chain.upstreamEdges, ...chain.downstreamEdges]),
      }
    : null;
  const spot = (raw: string): Spot => {
    const id = nesting.host.get(raw) ?? raw;
    if (target && traced) {
      if (id === target) return "focus";
      if (chain.upstreamNodes.has(id)) return "up";
      if (chain.downstreamNodes.has(id)) return "down";
      return "dim";
    }
    if (focus && !hover) {
      const signal = board.signals.get(id);
      return signal && tallyKey(signal.signal) === focus ? null : "dim";
    }
    return null;
  };

  const context: TileContext = {
    index,
    commands,
    signals: board.signals,
    subtasks: nesting.subtasks,
    selected,
    spot,
    slotOf: (id) => (domain === "factory" ? slotOf(id) : null),
    lineupOf,
    onPick: pick,
    onHover: setHover,
    onOpenChat,
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the board, including the room given back by closing the inspector, so chain tiles fit it.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth - 40);
    update();
    return observeResize(el, update);
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bring a task selected from a link, the deck or the inspector into view on the board.
  useLayoutEffect(() => {
    if (!selectedCard) return;
    scroller.current
      ?.querySelector(`[data-task-card="${CSS.escape(selectedCard)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selectedCard]);

  const closeInspector = (reason: "button" | "escape") => {
    setTrail([]);
    if (reason === "escape" && router.state.location.state.graphReturnOnEscape) {
      void toggleTaskGraph(router);
    } else onPick();
  };
  const backTask = trail.length ? (index.tasks.get(trail[trail.length - 1]!) ?? null) : null;

  return (
    <div
      className={css.root}
      data-fable-graph=""
      data-trace={traced ? (hover ? "hover" : "pinned") : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (picking) setPicking(false);
        else if (focus) setFocus(null);
        else if (selected) closeInspector("escape");
        else return;
        event.preventDefault();
      }}
    >
      <TopBar
        data={data}
        filter={filter}
        counts={counts}
        clusters={clusters}
        commands={commands}
        readOnly={readOnly}
        skin={skin}
        onSelectSkin={onSelectSkin}
        onFilter={changeFilter}
        onPick={pick}
        onOpenManager={onOpenManager}
        onCreate={() => setCreation({ kind: "create", domain })}
        onClose={onClose}
      />
      <div className={css.stage}>
        <div className={css.main}>
          <Deck
            board={board}
            nesting={nesting}
            context={context}
            lineup={lineup}
            showLineup={domain === "factory"}
            readOnly={readOnly}
            picking={picking && lineupOpen}
            onPicking={setPicking}
          />
          {picking && lineupOpen ? (
            <div className={css.pickBanner} role="status">
              <span>
                Pick a task for the open slot. Every task that can take it now says <b>Lock in</b>.
              </span>
              <button
                type="button"
                className={css.act}
                data-tone="quiet"
                style={{ marginLeft: "auto" }}
                onClick={() => setPicking(false)}
              >
                Cancel
              </button>
            </div>
          ) : null}
          <Tally board={board} focus={focus} onFocus={setFocus} trace={trace} />
          <div ref={scroller} className={css.scroll} data-fable-board="">
            <BoardView
              board={board}
              context={context}
              trace={traced ? trace : null}
              domain={domain}
              filtered={filtered}
              otherCount={counts[other]}
              onReset={() => setFilter({ ...initialGraphFilter, domainScope: domain })}
              onShowDomain={(domainScope) =>
                changeFilter({ ...filter, domainScope, cluster: null })
              }
            />
          </div>
        </div>
        {node ? (
          <Inspector
            key={node.id}
            node={node}
            index={index}
            nesting={nesting}
            commands={commands}
            lineup={lineup}
            back={backTask}
            onBack={() => {
              const previous = trail[trail.length - 1];
              setTrail(trail.slice(0, -1));
              if (previous) select(previous);
            }}
            onPick={jump}
            onClose={closeInspector}
            onOpen={onOpenChat}
            onCreate={setCreation}
          />
        ) : null}
        {selected && !node ? (
          <div className={css.toast} role="status">
            Task unavailable in this graph.
            <button
              type="button"
              className={css.act}
              data-tone="quiet"
              aria-label="Dismiss"
              onClick={() => onPick()}
            >
              <XIcon aria-hidden />
            </button>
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
            setTrail([]);
            onPick(id);
          }}
        />
      ) : null}
    </div>
  );
}
