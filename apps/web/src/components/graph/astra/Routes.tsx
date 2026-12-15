// oxlint-disable t3code/no-untranslated-copy -- Astra graph skin uses English copy.
import {
  openBlockers,
  linkedFactoryProgress,
  clusterTone,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ChevronDownIcon,
  ArrowDownIcon,
  ExpandIcon,
  RouteIcon,
  ShrinkIcon,
  TargetIcon,
} from "lucide-react";
import {
  shortTitle,
  HintButton,
  Chat,
  Cluster,
  GoalProgress,
  Kind,
  linkedRow,
  Status,
  type Board,
} from "./Tasks";
import { Popover, PopoverTrigger, PopoverPopup } from "../../ui/popover";
import s from "./board.module.css";

function Stop({ board, task }: { board: Board; task: Task }) {
  return (
    <li {...linkedRow(board, task)}>
      <span aria-hidden className={s.track}>
        <ArrowDownIcon className={s.down} size={16} strokeWidth={2.6} />
        <ArrowRightIcon className={s.right} size={21} strokeWidth={2.5} />
        <i />
      </span>
      <HintButton
        type="button"
        className={s.stop}
        hint={task.title}
        aria-label={task.title}
        onClick={() => board.onPick(task.id)}
      >
        <span className={s.stopName}>
          <Kind task={task} />
          <bdi>{shortTitle(task)}</bdi>
        </span>
        <Status task={task} board={board} />
      </HintButton>
      <Chat task={task} board={board} />
    </li>
  );
}

function Path({ path, board }: { path: Task[]; board: Board }) {
  const root = path[0]!;
  const count = root.unlocksIds.filter(
    (id) => board.index.tasks.get(id)?.priority.toLowerCase() === "p0",
  ).length;
  return (
    <section
      className={s.path}
      data-tone={clusterTone(root.project)}
      data-long={path.length > 4 || undefined}
    >
      <div className={s.pathHeading}>
        {root.project ? <Cluster name={root.project} /> : <span>Dependency</span>}
        <span>
          Unlocks {root.unlocksCount || path.length - 1}
          {count > 0 && <strong> · {count} P0</strong>}
        </span>
      </div>
      <ol className={s.stops} aria-label="Prerequisite to dependent">
        {path.map((task, i) => (
          <Stop key={JSON.stringify([task.id, path[i - 1]?.id])} board={board} task={task} />
        ))}
      </ol>
    </section>
  );
}

function FactoryLinks({ goal, board }: { goal: Task; board: Board }) {
  const linked = linkedFactoryProgress(goal, board.index);
  if (!linked) return null;
  return (
    <section className={s.goalLinks} data-linked-factory="">
      <div className={s.goalTop}>
        <HintButton
          type="button"
          className={s.goalHeading}
          hint={goal.title}
          onClick={() => board.onPick(goal.id)}
        >
          <TargetIcon size={16} />
          <bdi>{shortTitle(goal)}</bdi>
          <GoalProgress task={goal} board={board} />
        </HintButton>
        <Chat task={goal} board={board} />
      </div>
      {linked.nodes.map((task) => (
        <div key={task.id} className={s.link} {...linkedRow(board, task)}>
          <HintButton
            type="button"
            aria-label={`Open ${task.title} in Factory`}
            hint={task.title}
            onClick={() => board.onPick(task.id)}
          >
            <ArrowRightIcon size={15} />
            <bdi>{shortTitle(task)}</bdi>
            <Status task={task} board={board} />
          </HintButton>
          <Chat board={board} task={task} />
        </div>
      ))}
    </section>
  );
}

export function Routes({
  board,
  paths,
  goals,
  expanded,
  toggle,
}: {
  board: Board;
  paths: Task[][];
  goals: Task[];
  expanded: boolean;
  toggle: () => void;
}) {
  return (
    <section
      className={s.routes}
      data-expanded={expanded || undefined}
      aria-label="Dependency paths"
    >
      <div className={s.routesHeader}>
        <h2>
          <RouteIcon aria-hidden size={19} />{" "}
          {goals.length && !paths.length ? "Factory prerequisites" : "Dependency paths"}
        </h2>
        <button className={s.expand} type="button" onClick={toggle} aria-expanded={expanded}>
          {expanded ? (
            <>
              <ShrinkIcon size={14} />
              List
            </>
          ) : (
            <>
              <ExpandIcon size={14} />
              Expand
            </>
          )}
        </button>
      </div>
      <div className={s.map}>
        {paths.map((path) => (
          <Path key={JSON.stringify([path[0]!.id, path[1]!.id])} board={board} path={path} />
        ))}
        {goals.map((goal) => (
          <FactoryLinks key={goal.id} board={board} goal={goal} />
        ))}
      </div>
    </section>
  );
}

function Neighbor({ label, tasks, board }: { label: string; tasks: Task[]; board: Board }) {
  const [first] = tasks;
  if (!first) return null;
  if (tasks.length === 1)
    return (
      <HintButton className={s.neighbor} hint={first.title} onClick={() => board.onPick(first.id)}>
        {label} <bdi>{shortTitle(first)}</bdi>
        <ArrowRightIcon size={14} />
      </HintButton>
    );
  return (
    <Popover>
      <PopoverTrigger render={<button type="button" className={s.neighbor} />}>
        {label} {tasks.length}
        <ChevronDownIcon size={14} />
      </PopoverTrigger>
      <PopoverPopup width="md" align="end" aria-label={label}>
        {tasks.map((t) => (
          <button type="button" className={s.choice} key={t.id} onClick={() => board.onPick(t.id)}>
            <bdi className="wrap-anywhere">{shortTitle(t)}</bdi>
            <ArrowRightIcon size={15} />
          </button>
        ))}
      </PopoverPopup>
    </Popover>
  );
}

export function RouteNav({
  board,
  task,
  back,
}: {
  board: Board;
  task: Task;
  back: (() => void) | null;
}) {
  const { index, nesting } = board;
  const targets = (ids: readonly string[]) => ids.flatMap((id) => index.tasks.get(id) ?? []);
  const before = targets(openBlockers(task, index, nesting));
  const after = targets(
    (index.outgoing.get(task.id) ?? []).filter((e) => e.kind === "blocks").map((e) => e.to),
  );
  if (!back && !before.length && !after.length) return null;
  return (
    <nav className={s.routeNav} aria-label="Related tasks">
      {back && (
        <button type="button" className={s.back} onClick={back}>
          <ArrowLeftIcon size={15} />
          Back
        </button>
      )}
      <Neighbor label="Blocked by" tasks={before} board={board} />
      <Neighbor label="Unlocks" tasks={after} board={board} />
    </nav>
  );
}
