// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  graphSubject,
  initialGraphFilter,
  matchTaskProject,
  revealFilter,
  taskBand,
  visibleTask,
  type GraphFilter,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGraphAction, ScopedThreadRef, TaskDomain } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { useProjects } from "../../../state/entities";
import { TaskDialog, type Creation, type GraphCommands } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { useClusterLink } from "../useClusterLink";
import { toggleTaskGraph } from "../navigation";
import { BoardView } from "./Board";
import type { CardContext } from "./Card";
import { ClusterStrip } from "./Clusters";
import css from "./fable.module.css";
import { Inspector } from "./Inspector";
import { LineupStrip } from "./Lineup";
import { graphModel, lineupSeats } from "./model";
import { TopBar } from "./TopBar";
import { paintTrace, tracedCard } from "./trace";

const noSlots: ReadonlyMap<string, number> = new Map();

const kept = new WeakMap<object, Map<string, object>>();
/**
 * Hands back the previous object while every field is identical. The compiler rebuilds these
 * literals whenever the selection changes, and a card that receives a new one renders again,
 * so the identity is held here, per view, instead of being left to inference.
 */
function keep<T extends object>(owner: object, slot: string, next: T): T {
  const slots = kept.get(owner) ?? new Map<string, object>();
  kept.set(owner, slots);
  const last = slots.get(slot) as T | undefined;
  const keys = Object.keys(next) as (keyof T)[];
  if (last && keys.every((key) => last[key] === next[key])) return last;
  slots.set(slot, next);
  return next;
}

/**
 * The Fable graph skin: the work top-down, the way time runs. Finished work sits above, then
 * Now in priority order with each cluster kept together, then the trees of what waits on it.
 * A strip of cluster pills under the toolbar narrows all of it to one cluster in a click.
 */
export function FableGraphView({
  data,
  index: latestIndex,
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
  // An empty lineup slot is waiting for a task. Tasks that can take it say "Lock in".
  const [picking, setPicking] = useState(false);
  // The tasks a jump from the inspector passed through, for its Back control.
  const [trail, setTrail] = useState<readonly string[]>([]);
  const main = useRef<HTMLDivElement>(null);
  const hovered = useRef<string | null>(null);
  const { index, nesting, board, counts, clusters } = graphModel(data, latestIndex, filter);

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

  const domain = filter.domainScope;
  const other: TaskDomain = domain === "factory" ? "personal" : "factory";
  const filtered =
    !!filter.query?.trim() ||
    filter.coreOnly ||
    !filter.includeParked ||
    (domain === "factory" && !!filter.cluster);

  const lineupOpen = rosterHasOpenSlot(lineup.roster);
  const seats = lineupSeats(index, [...lineup.roster.keys], [...lineup.roster.offKeys], readOnly);

  // Handlers that reach every card keep one identity, so a selection never re-renders the board.
  const pick = useStableCallback((id: string) => {
    setTrail([]);
    select(id);
  });
  const openChat = useStableCallback((ref: ScopedThreadRef, draft?: string) =>
    onOpenChat(ref, draft),
  );
  const submit = useStableCallback((input: FactoryGraphAction) => commands.submit(input));
  const join = useStableCallback((task: Task) => {
    lineup.add(taskRosterKey(task.id));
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
  const leave = useStableCallback((task: Task) => lineup.remove(taskRosterKey(task.id)));
  const projects = useProjects();
  const start = useStableCallback(async (task: Task) => {
    if (commands.busy || commands.readOnly) return;
    const { environmentId } = commands;
    const projectId = matchTaskProject(
      task.project,
      projects.filter((project) => project.environmentId === environmentId && !project.archivedAt),
    );
    const result = await commands.submit({
      ...graphSubject(environmentId, task),
      action: "start",
      ...(task.detailLoaded === false ? {} : { starterPrompt: task.starterPrompt?.trim() || null }),
      ...(projectId ? { projectId } : {}),
    });
    if (result?.threadId) onOpenChat({ environmentId, threadId: result.threadId }, result.draft);
  });
  const context = keep<CardContext>(pick, "context", {
    index,
    commands: keep<GraphCommands>(pick, "commands", {
      environmentId: commands.environmentId,
      readOnly: commands.readOnly,
      busy: commands.busy,
      submit,
    }),
    signals: board.signals,
    subtasks: nesting.subtasks,
    slots: domain === "factory" ? seats.slots : noSlots,
    joinable: seats.joinable,
    lineupOpen,
    picking,
    onPick: pick,
    onJoin: join,
    onLeave: readOnly ? null : leave,
    onStart: start,
    onOpenChat: openChat,
  });

  // A subtask traces the card that shows it.
  const selectedCard =
    selected && board.signals.has(selected) ? (nesting.host.get(selected) ?? selected) : null;
  const trace = (id: string | null) => paintTrace(main.current, nesting.graph, id ?? selectedCard);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The trace is painted on DOM attributes outside React, so every commit that may add or replace cards repaints it.
  useLayoutEffect(() => {
    paintTrace(main.current, nesting.graph, hovered.current ?? selectedCard);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bring a task selected from a link, the lineup or the inspector into view on the board.
  useLayoutEffect(() => {
    if (!selectedCard) return;
    main.current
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
  const nextAttention = () => {
    const ids = board.attention.map((task) => task.id);
    const next = ids[(ids.indexOf(selected ?? "") + 1) % ids.length];
    if (next) pick(next);
  };

  return (
    <div
      className={css.root}
      data-fable-graph=""
      data-picking={picking && lineupOpen ? "" : undefined}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (picking) setPicking(false);
        else if (selected) closeInspector("escape");
        else return;
        event.preventDefault();
      }}
    >
      <TopBar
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
        onCreate={() => setCreation({ kind: "create", domain })}
        onClose={onClose}
      />
      {domain === "factory" && clusters.length ? (
        <ClusterStrip
          clusters={clusters}
          total={counts.factory}
          filter={filter}
          onFilter={changeFilter}
        />
      ) : null}
      <div className={css.stage}>
        <div
          ref={main}
          className={css.main}
          onPointerOver={(event) => {
            if (event.pointerType === "touch") return;
            const id = tracedCard(event.target);
            if (id === hovered.current) return;
            hovered.current = id;
            trace(id);
          }}
          onPointerLeave={() => {
            if (hovered.current === null) return;
            hovered.current = null;
            trace(null);
          }}
        >
          <LineupStrip
            context={context}
            lineup={lineup}
            attention={board.attention.length}
            selected={selected}
            showLineup={domain === "factory"}
            readOnly={readOnly}
            onPicking={setPicking}
            onNextAttention={nextAttention}
          />
          <div className={css.scroll} data-fable-board="">
            <BoardView
              board={board}
              context={context}
              nesting={nesting}
              selected={selected}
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
