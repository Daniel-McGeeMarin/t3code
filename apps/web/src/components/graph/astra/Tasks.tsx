// oxlint-disable t3code/no-untranslated-copy -- Astra graph skin uses English copy.
import type { ComponentProps } from "react";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  clusterTone,
  landmark,
  linkedFactoryProgress,
  openBlockers,
  taskBand,
  taskPhase,
  teammate,
  type Task,
  type TaskNesting,
  type TaskPhase,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain } from "@t3tools/contracts";
import {
  ArrowUpRightIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CirclePauseIcon,
  CornerDownRightIcon,
  FlameIcon,
  HandIcon,
  LockKeyholeIcon,
  MessageSquareIcon,
  RadioIcon,
  TargetIcon,
  ZapIcon,
} from "lucide-react";
import { openTaskChat } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { taskState, type Group } from "./paths";
import s from "./board.module.css";

export function HintButton({ hint, ...props }: ComponentProps<"button"> & { hint: string }) {
  return (
    <SharedTooltipTrigger
      label={<span className="text-sm">{hint}</span>}
      render={<button type="button" {...props} />}
    />
  );
}

export function shortTitle(task: Task) {
  const title = landmark(task);
  if (task.landmark?.trim() || title.length < 100) return title;
  const end = title.indexOf(". ");
  return end >= 30 ? title.slice(0, end + 1) : title;
}

export type Board = GraphSkinProps & {
  nesting: TaskNesting;
  hover: (id: string | null) => void;
  highlighted: ReadonlySet<string>;
};

export const states = {
  needs: { label: "Needs you", icon: HandIcon },
  working: { label: "Working", icon: RadioIcon },
  ready: { label: "Ready", icon: CircleDashedIcon },
  blocked: { label: "Blocked", icon: LockKeyholeIcon },
  parked: { label: "Parked", icon: CirclePauseIcon },
  completed: { label: "Completed", icon: CircleCheckIcon },
} satisfies Record<Group, { label: string; icon: typeof HandIcon }>;

const phaseLabels: Partial<Record<TaskPhase, string>> = {
  failed: "Failed",
  starter: "Starter ready",
  starting: "Starting",
  proving: "Proving",
  review: "In review",
};

export function Status({ task, board }: { task: Task; board: Board }) {
  const group = taskState(task, board.index, board.nesting);
  const phase = taskPhase(task, openBlockers(task, board.index, board.nesting).length > 0);
  const { label, icon: Icon } = states[group];
  const detail =
    group === "needs" && phase !== "failed"
      ? label
      : task.threadStage === "waiting" && group === "blocked" && !task.blockedBy.length
        ? "Waiting"
        : (phaseLabels[phase] ?? label);
  return (
    <span className={s.status} data-task-status={group}>
      <Icon aria-hidden size={14} />
      {detail}
    </span>
  );
}

export function Cluster({ name }: { name: string }) {
  return (
    <span className={s.cluster} data-tone={clusterTone(name)}>
      <i aria-hidden />
      <bdi>{name}</bdi>
    </span>
  );
}

export function Chat({ task, board }: { task: Task; board: Board }) {
  if (!task.threadId || teammate(task, board.index)) return null;
  return (
    <HintButton
      type="button"
      className={s.chat}
      data-task-chat=""
      aria-label={`Open chat: ${task.title}`}
      hint={`Open chat for ${landmark(task)}`}
      disabled={board.commands.busy}
      onClick={() => void openTaskChat(task, board.commands, board.onOpenChat)}
    >
      <MessageSquareIcon aria-hidden size={14} />
      <span>Chat</span>
    </HintButton>
  );
}

export function Kind({ task }: { task: Task }) {
  if (task.kind === "lever")
    return (
      <ZapIcon
        role="img"
        aria-label="Core lever"
        size={14}
        fill="currentColor"
        className={s.lever}
      />
    );
  if (task.kind === "goal")
    return <TargetIcon role="img" aria-label="Goal" size={15} className={s.goal} />;
  if (task.kind === "incident")
    return <FlameIcon role="img" aria-label="Incident" size={15} className={s.incident} />;
  return null;
}

export function linkedRow(board: Board, task: Task) {
  return {
    "data-highlight": board.highlighted.has(task.id) || undefined,
    "data-selected": board.selected === task.id || undefined,
    onMouseEnter: () => board.hover(task.id),
    onMouseLeave: () => board.hover(null),
    onFocus: () => board.hover(task.id),
    onBlur: () => board.hover(null),
  };
}

export function GoalProgress({ task, board }: { task: Task; board: Board }) {
  const linked = linkedFactoryProgress(task, board.index);
  if (!linked) return null;
  return (
    <span className={s.progress} data-factory-progress="">
      <progress value={linked.done} max={linked.total} aria-label="Factory tasks complete" />
      Factory {linked.done}/{linked.total}
    </span>
  );
}

export function TaskRow({
  task,
  board,
  lock,
  nested,
}: {
  task: Task;
  board: Board;
  lock: ((key: string) => void) | null;
  nested: boolean;
}) {
  const { index, lineup, onPick } = board;
  const owner = teammate(task, index);
  const parent = nested && task.parentId ? index.tasks.get(task.parentId) : null;
  const factory = taskDomain(task) === "factory";
  const key = taskRosterKey(task.id);
  const slot = lineup.members.findIndex((m) => m.key === key);
  const title = shortTitle(task);
  return (
    <div
      className={s.row}
      data-task-card={task.id}
      data-nested={nested || undefined}
      {...linkedRow(board, task)}
    >
      <HintButton
        type="button"
        className={s.pick}
        data-task-node={task.id}
        aria-label={task.title}
        hint={parent ? `${landmark(parent)} / ${task.title}` : task.title}
        onClick={() => onPick(task.id)}
      >
        <Status task={task} board={board} />
        <span className={s.priority} data-task-priority={task.effectivePriority.toLowerCase()}>
          {task.effectivePriority.toUpperCase()}
        </span>
        <span className={s.name}>
          {nested && <CornerDownRightIcon aria-label="Subtask" size={14} />}
          <Kind task={task} />
          <bdi className={s.title}>{title}</bdi>
          {owner && <bdi className={s.owner}>{owner}</bdi>}
        </span>
        <span className={s.project}>
          {factory ? (
            task.project && <Cluster name={task.project} />
          ) : (
            <GoalProgress task={task} board={board} />
          )}
        </span>
        <span className={s.impact}>
          {task.unlocksCount > 0 && (
            <span>
              <ArrowUpRightIcon size={14} />
              {task.unlocksCount}
            </span>
          )}
        </span>
        <span className={s.place}>
          {factory && slot >= 0 ? (
            <span>{String(slot + 1).padStart(2, "0")}</span>
          ) : task.queueTopAt ? (
            "Next"
          ) : !factory && task.crammedAt ? (
            "Now"
          ) : null}
        </span>
      </HintButton>
      <span className={s.rowChat}>
        <Chat task={task} board={board} />
      </span>
      {lock &&
        !lineup.roster.keys.has(key) &&
        (lineup.roster.offKeys.has(key) ||
          (factory &&
            task.kind !== "errand" &&
            task.kind !== "incident" &&
            taskBand(task) === "parked")) &&
        !owner && (
          <button
            type="button"
            data-lineup-action="add"
            className={s.lock}
            onClick={() => lock(key)}
          >
            Lock in
          </button>
        )}
    </div>
  );
}
