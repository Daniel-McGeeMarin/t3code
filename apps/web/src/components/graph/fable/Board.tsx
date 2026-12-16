// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { clusterTone, type Task, type TaskNesting } from "@t3tools/client-runtime/state/task-graph";
import type { TaskDomain } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, LockIcon } from "lucide-react";
import { memo, useState, type ReactNode } from "react";
import { ClusterDot } from "../GraphCanvas";
import {
  DoneChip,
  DoneRow,
  FlowCard,
  TaskRow,
  TreeAnchor,
  TreeCardView,
  type CardContext,
} from "./Card";
import css from "./fable.module.css";
import type { Board as BoardModel, PriorityBand, Tree } from "./model";

/** The selected task as one surface sees it: itself, a row inside it, or nothing. */
const within = (id: string, selected: string | null, nesting: TaskNesting) =>
  selected !== null && (selected === id || nesting.host.get(selected) === id) ? selected : null;

/** The connectors of a tree. They never change with the selection, so they render once. */
const TreeLinks = memo(function TreeLinks({ tree }: { tree: Tree }) {
  return (
    <svg aria-hidden className={css.links} width={tree.width} height={tree.height}>
      {tree.links.map((link) => (
        <g
          key={link.from + "\n" + link.to}
          className={css.link}
          data-link-from={link.from}
          data-link-to={link.to}
        >
          <path d={link.path} />
          <path d={link.tip} />
        </g>
      ))}
    </svg>
  );
});

function TreeView({
  tree,
  context,
  nesting,
  selected,
}: {
  tree: Tree;
  context: CardContext;
  nesting: TaskNesting;
  selected: string | null;
}) {
  return (
    <li className={css.tree} data-fable-tree={tree.id} data-priority={tree.priority}>
      <div className={css.treeInner} style={{ width: tree.width, height: tree.height }}>
        <TreeLinks tree={tree} />
        {tree.cards.map((card) =>
          card.anchor ? (
            <TreeAnchor key={card.task.id} card={card} context={context} />
          ) : (
            <TreeCardView
              key={card.task.id}
              card={card}
              context={context}
              selected={within(card.task.id, selected, nesting)}
            />
          ),
        )}
      </div>
    </li>
  );
}

function Section({
  name,
  label,
  count,
  hint,
  action,
  children,
}: {
  name: string;
  label: string;
  count: number;
  hint?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={css.zone} data-fable-section={name}>
      <div className={css.zoneHead}>
        <h2>{label}</h2>
        <span>{count}</span>
        {hint ? <span className={css.zoneHint}>{hint}</span> : null}
        <i aria-hidden />
        {action}
      </div>
      {children}
    </section>
  );
}

function Opener({ open, count, onToggle }: { open: boolean; count: number; onToggle: () => void }) {
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <button
      type="button"
      className={css.act}
      data-tone="quiet"
      aria-expanded={open}
      onClick={onToggle}
    >
      <Chevron aria-hidden />
      {open ? "Show fewer" : `Show all ${count}`}
    </button>
  );
}

/**
 * Finished work, above everything it led to. Closed, it is one line of the newest, so Now
 * stays near the top. Open, it lists every finished task with its cluster, date and chat.
 */
function Completed({
  tasks,
  context,
  nesting,
  selected,
}: {
  tasks: readonly Task[];
  context: CardContext;
  nesting: TaskNesting;
  selected: string | null;
}) {
  const [open, setOpen] = useState(false);
  if (!tasks.length) return null;
  return (
    <section className={css.done} data-fable-section="completed">
      <div className={css.doneLine}>
        <h2>
          <CheckIcon aria-hidden />
          Completed
          <span>{tasks.length}</span>
        </h2>
        {open ? (
          <i aria-hidden />
        ) : (
          <div className={css.doneChips}>
            {tasks.slice(0, 8).map((task) => (
              <DoneChip key={task.id} task={task} context={context} />
            ))}
          </div>
        )}
        <Opener open={open} count={tasks.length} onToggle={() => setOpen(!open)} />
      </div>
      {open ? (
        <div className={css.rows}>
          {tasks.map((task) => (
            <DoneRow
              key={task.id}
              task={task}
              context={context}
              selected={within(task.id, selected, nesting)}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

/**
 * One priority of Now. The rail names it once, and inside it every cluster keeps its tasks
 * side by side under one header, so both questions read at a glance: how urgent, and which area.
 */
function Band({
  band,
  context,
  nesting,
  selected,
}: {
  band: PriorityBand;
  context: CardContext;
  nesting: TaskNesting;
  selected: string | null;
}) {
  return (
    <section
      className={css.band}
      data-fable-band={band.priority}
      data-priority={band.priority}
      aria-label={`${band.priority.toUpperCase()}, ${band.count} in Now`}
    >
      <div className={css.bandRail}>
        <b>{band.priority.toUpperCase()}</b>
        <span>{band.count}</span>
        <i aria-hidden />
      </div>
      <div className={css.bandGrid}>
        {band.runs.map((run) =>
          run.tasks.map((task, at) => (
            <div
              key={task.id}
              className={css.cell}
              data-fable-run={at === 0 ? run.key : undefined}
              data-tone={clusterTone(run.cluster) ?? undefined}
              data-run-end={at === run.tasks.length - 1 ? "" : undefined}
            >
              <div className={css.run}>
                {at === 0 ? (
                  <h3>
                    {run.cluster ? <ClusterDot name={run.cluster} className="size-2" /> : null}
                    <bdi>{run.name}</bdi>
                    <span>{run.tasks.length}</span>
                  </h3>
                ) : null}
                <i aria-hidden />
              </div>
              <FlowCard
                task={task}
                context={context}
                selected={within(task.id, selected, nesting)}
              />
            </div>
          )),
        )}
      </div>
    </section>
  );
}

/**
 * The board reads top-down like time does: finished work above, Now in the middle ordered
 * P0 to P2 and grouped by cluster, what waits on it beneath, parked work at the bottom.
 */
export function BoardView({
  board,
  context,
  nesting,
  selected,
  domain,
  filtered,
  otherCount,
  onReset,
  onShowDomain,
}: {
  board: BoardModel;
  context: CardContext;
  nesting: TaskNesting;
  selected: string | null;
  domain: TaskDomain;
  /** A search or filter is narrowing the board. */
  filtered: boolean;
  otherCount: number;
  onReset: () => void;
  onShowDomain: (domain: TaskDomain) => void;
}) {
  const [allParked, setAllParked] = useState(false);
  const other: TaskDomain = domain === "factory" ? "personal" : "factory";
  if (!board.count)
    return (
      <div className={css.empty} role="status">
        {filtered ? (
          <>
            <p>No tasks match these filters.</p>
            <button type="button" className={css.act} onClick={onReset}>
              Clear filters
            </button>
          </>
        ) : (
          <>
            <p>
              {domain === "factory"
                ? "The Factory is clear. New work arrives through Intake, or add a task yourself."
                : "Nothing personal is open. Goals and errands you add will show up here."}
            </p>
            {otherCount ? (
              <button type="button" className={css.act} onClick={() => onShowDomain(other)}>
                {other === "factory"
                  ? `Show ${otherCount} Factory tasks`
                  : `Show ${otherCount} Personal tasks`}
              </button>
            ) : null}
          </>
        )}
      </div>
    );
  const parkedLimit = 6;
  const parked = allParked ? board.parked : board.parked.slice(0, parkedLimit);
  return (
    <>
      <Completed tasks={board.completed} context={context} nesting={nesting} selected={selected} />
      <Section
        name="now"
        label="Now"
        count={board.nowCount}
        hint={
          domain === "factory"
            ? "nothing in the way · by priority, then cluster"
            : "nothing in the way · by priority"
        }
      >
        {board.now.length ? (
          board.now.map((band) => (
            <Band
              key={band.priority}
              band={band}
              context={context}
              nesting={nesting}
              selected={selected}
            />
          ))
        ) : (
          <p className={css.quiet} role="status">
            Nothing can start yet. Everything open waits on the work below.
          </p>
        )}
      </Section>
      {board.waitingCount ? (
        <Section
          name="downstream"
          label="Downstream"
          count={board.waitingCount}
          hint="unlocks when the task above it lands"
        >
          {/* The rail of Now runs on: after P0, P1 and P2 comes what is still locked. */}
          <div className={css.band} data-later="">
            <div className={css.bandRail}>
              <b>
                <LockIcon aria-hidden />
              </b>
              <i aria-hidden />
            </div>
            <div className={css.later}>
              {board.trees.length ? (
                <ol className={css.trees}>
                  {board.trees.map((tree) => (
                    <TreeView
                      key={tree.id}
                      tree={tree}
                      context={context}
                      nesting={nesting}
                      selected={selected}
                    />
                  ))}
                </ol>
              ) : null}
              {board.stranded.length ? (
                <div className={css.stranded} data-fable-stranded="">
                  <h3>
                    Waits on work outside this view
                    <span>{board.stranded.length}</span>
                  </h3>
                  <div className={css.strandedGrid}>
                    {board.stranded.map((task) => (
                      <FlowCard
                        key={task.id}
                        task={task}
                        context={context}
                        selected={within(task.id, selected, nesting)}
                      />
                    ))}
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        </Section>
      ) : null}
      {board.parked.length ? (
        <Section
          name="parked"
          label="Parked"
          count={board.parked.length}
          hint="shelved until you bring it back"
          action={
            board.parked.length > parkedLimit ? (
              <Opener
                open={allParked}
                count={board.parked.length}
                onToggle={() => setAllParked(!allParked)}
              />
            ) : null
          }
        >
          <div className={`${css.rows} ${css.inset}`}>
            {parked.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                context={context}
                selected={within(task.id, selected, nesting)}
              />
            ))}
          </div>
        </Section>
      ) : null}
    </>
  );
}
