// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import { landmark, type Task, type TaskNesting } from "@t3tools/client-runtime/state/task-graph";
import type { TaskDomain } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { memo, useState, type ReactNode } from "react";
import { ClusterDot } from "../GraphCanvas";
import { DoneRow, TaskRow, TreeCardView, type CardContext } from "./Card";
import css from "./fable.module.css";
import { pastHeight, type Board as BoardModel, type Tree } from "./model";

/** The selected task as one surface sees it: itself, a row inside it, or nothing. */
const within = (id: string, selected: string | null, nesting: TaskNesting) =>
  selected !== null && (selected === id || nesting.host.get(selected) === id) ? selected : null;

/** The connectors of a tree. They never change with the selection, so they render once. */
const TreeLinks = memo(function TreeLinks({ tree }: { tree: Tree }) {
  return (
    <svg aria-hidden className={css.links} width={tree.width} height={tree.height}>
      {tree.past.map((past) => (
        <g
          key={past.to}
          className={css.link}
          data-cleared=""
          data-link-from={past.tasks[0]!.id}
          data-link-to={past.to}
        >
          <path d={past.path} />
          <path d={past.tip} />
        </g>
      ))}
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
        {tree.past.map((past) => (
          <button
            key={past.to}
            type="button"
            className={css.past}
            data-fable-past={past.to}
            data-trace-node={past.tasks[0]!.id}
            style={{ left: past.x, width: past.width, height: pastHeight }}
            aria-label={`Finished first: ${past.tasks.map((task) => landmark(task)).join(", ")}. Open it.`}
            onClick={() => context.onPick(past.tasks[0]!.id)}
          >
            <CheckIcon aria-hidden />
            <span dir="auto">{landmark(past.tasks[0]!)}</span>
            {past.tasks.length > 1 ? <b>{`+${past.tasks.length - 1}`}</b> : null}
          </button>
        ))}
        {tree.cards.map((card) => (
          <TreeCardView
            key={card.task.id}
            card={card}
            context={context}
            selected={within(card.task.id, selected, nesting)}
          />
        ))}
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

/** A list that shows its nearest rows and opens to the rest. */
function Shelf({
  name,
  label,
  hint,
  tasks,
  limit,
  from,
  render,
}: {
  name: string;
  label: string;
  hint: string;
  tasks: readonly Task[];
  /** Rows shown before the shelf is opened. */
  limit: number;
  /** Which end stays in view while closed: the newest of the past, or the first of the rest. */
  from: "end" | "start";
  render: (task: Task) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!tasks.length) return null;
  const shown = open ? tasks : from === "end" ? tasks.slice(-limit) : tasks.slice(0, limit);
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <Section
      name={name}
      label={label}
      count={tasks.length}
      hint={hint}
      action={
        tasks.length > limit ? (
          <button
            type="button"
            className={css.act}
            data-tone="quiet"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
          >
            <Chevron aria-hidden />
            {open ? "Show fewer" : `Show all ${tasks.length}`}
          </button>
        ) : null
      }
    >
      <div className={css.rows}>{shown.map(render)}</div>
    </Section>
  );
}

/**
 * The board reads top-down like time does: finished work above, the dependency trees and
 * the independent work in the middle, parked work at the bottom.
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
  const loose = board.groups.reduce((sum, group) => sum + group.tasks.length, 0);
  const row = (task: Task) => (
    <TaskRow
      key={task.id}
      task={task}
      context={context}
      selected={within(task.id, selected, nesting)}
    />
  );
  return (
    <>
      <Shelf
        name="completed"
        label="Completed"
        hint="newest last"
        tasks={board.completed}
        limit={6}
        from="end"
        render={(task) => (
          <DoneRow
            key={task.id}
            task={task}
            context={context}
            selected={within(task.id, selected, nesting)}
          />
        )}
      />
      {board.trees.length ? (
        <Section
          name="trees"
          label="Dependency trees"
          count={board.trees.length}
          hint="top unlocks bottom · highest priority first"
        >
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
        </Section>
      ) : null}
      {board.groups.length ? (
        <Section
          name="independent"
          label={board.trees.length ? "Independent" : "Open work"}
          count={loose}
          hint="nothing in the way"
        >
          <div className={css.groups}>
            {board.groups.map((group) => (
              <section key={group.key} className={css.group} data-fable-group={group.key}>
                <h3 className={css.groupHead}>
                  {group.cluster ? <ClusterDot name={group.cluster} className="size-2" /> : null}
                  <bdi>{group.name}</bdi>
                  <span>{group.tasks.length}</span>
                </h3>
                {group.tasks.map(row)}
              </section>
            ))}
          </div>
        </Section>
      ) : null}
      <Shelf
        name="parked"
        label="Parked"
        hint="shelved until you bring it back"
        tasks={board.parked}
        limit={6}
        from="start"
        render={row}
      />
    </>
  );
}
