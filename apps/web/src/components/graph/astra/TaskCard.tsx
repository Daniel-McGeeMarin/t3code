// oxlint-disable t3code/no-untranslated-copy -- The Astra skin intentionally ships English copy outside the shared translation catalogs.
import { rosterHasOpenSlot, taskRosterKey } from "@t3tools/client-runtime/state/focus";
import {
  clusterTone,
  clusterToneColors,
  landmark,
  linkedFactoryProgress,
  openBlockers,
  parentChat,
  taskBand,
  taskPhase,
  taskStarted,
  taskStatusLabel,
  teammate,
  type Task,
  type TaskNesting,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain } from "@t3tools/contracts";
import {
  ActivityIcon,
  CheckCheckIcon,
  CheckIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CirclePauseIcon,
  CornerDownRightIcon,
  FlameIcon,
  GitBranchIcon,
  ListTodoIcon,
  LockKeyholeIcon,
  MessageSquareIcon,
  PlusIcon,
  ScanEyeIcon,
  TargetIcon,
  TriangleAlertIcon,
  ZapIcon,
} from "lucide-react";
import { useState, type CSSProperties } from "react";
import { Tooltip, TooltipTrigger, TooltipPopup } from "../../ui/tooltip";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { openTaskChat, ParentChatChoices } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { CHILD, FACE } from "./tree";
import s from "./astra.module.css";

export type Board = GraphSkinProps & { nesting: TaskNesting };
type ItemProps = { view: Board; node: Task };

export function clusterStyle(project: Task["project"]): CSSProperties {
  const tone = clusterTone(project);
  if (!tone) return {};
  const colors = clusterToneColors[tone];
  return { "--cluster": `light-dark(${colors.light}, ${colors.dark})` } as CSSProperties;
}

export function Cluster({ name }: { name: string }) {
  return (
    <span className={s.cluster} style={clusterStyle(name)}>
      <i aria-hidden data-cluster-tone={clusterTone(name)} />
      <bdi>{name}</bdi>
    </span>
  );
}

export function Kind({ node }: { node: Task }) {
  const labels = {
    lever: "Core Lever",
    goal: "Goal",
    task: "Task",
    incident: "Incident",
    errand: "Errand",
  };
  const Icon = {
    lever: ZapIcon,
    goal: TargetIcon,
    task: ListTodoIcon,
    incident: FlameIcon,
    errand: CircleCheckIcon,
  }[node.kind];
  return (
    <span className={s.kind} data-kind={node.kind}>
      <Icon aria-hidden />
      {labels[node.kind]}
    </span>
  );
}

export function Phase({ view, node }: ItemProps) {
  const blockers = openBlockers(node, view.index, view.nesting).length;
  const phase = taskPhase(node, blockers > 0);
  const unstarted =
    (phase === "starter" || phase === "ready" || phase === "intake") && !taskStarted(node, phase);
  const Icon = unstarted
    ? CircleDashedIcon
    : {
        working: ActivityIcon,
        proving: CheckCheckIcon,
        review: ScanEyeIcon,
        blocked: LockKeyholeIcon,
        parked: CirclePauseIcon,
        completed: CircleCheckIcon,
        failed: TriangleAlertIcon,
        starter: CircleDotIcon,
        ready: CircleDotIcon,
        intake: CircleDotIcon,
        starting: ActivityIcon,
      }[phase];
  return (
    <span className={s.phase} data-task-status={unstarted ? "unstarted" : phase}>
      <Icon aria-hidden />
      {unstarted ? "Not started" : taskStatusLabel(node, { phase, blockers })}
    </span>
  );
}

export function Chat({ view, node, pinned = false }: ItemProps & { pinned?: boolean }) {
  const { threadId } = node;
  if (!threadId) return null;
  return (
    <button
      type="button"
      className={pinned ? s.primary : s.chat}
      data-task-chat=""
      aria-label="Open chat"
      aria-description={landmark(node)}
      onClick={() =>
        void openTaskChat(
          node,
          teammate(node, view.index) ? { ...view.commands, readOnly: true } : view.commands,
          view.onOpenChat,
        )
      }
    >
      <MessageSquareIcon aria-hidden /> Open chat
    </button>
  );
}

export function lineupAction(node: Task, view: Board) {
  const band = taskBand(node);
  if (
    taskDomain(node) !== "factory" ||
    node.kind === "incident" ||
    node.kind === "errand" ||
    band === "parked" ||
    band === "completed" ||
    teammate(node, view.index)
  )
    return null;
  const key = taskRosterKey(node.id);
  const { roster } = view.lineup;
  if (roster.keys.has(key)) return "remove";
  return roster.offKeys.has(key) ? "add" : null;
}

export function LineupAction({ node, view, full = false }: ItemProps & { full?: boolean }) {
  const action = lineupAction(node, view);
  if (!action || view.readOnly) return null;
  const member = action === "remove";
  const available = member || rosterHasOpenSlot(view.lineup.roster);
  const title = member ? "Remove from lineup" : available ? "Lock in" : "Lineup full";
  const button = (
    <button
      type="button"
      className={full ? s.button : s.slotAction}
      aria-label={`${title} · ${landmark(node)}`}
      data-lineup-action={action}
      disabled={!available}
      onClick={() => view.lineup[action](taskRosterKey(node.id))}
    >
      {member ? <CheckIcon aria-hidden /> : <PlusIcon aria-hidden />}
      {full ? title : null}
    </button>
  );
  return full ? (
    button
  ) : (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipPopup>{title}</TooltipPopup>
    </Tooltip>
  );
}

function Child({ node, view }: ItemProps) {
  const [open, setOpen] = useState(false);
  const parent = view.readOnly ? null : parentChat(node, view.index);
  const inspect = () => {
    setOpen(false);
    view.onPick(node.id);
  };
  const label = (
    <>
      <CornerDownRightIcon aria-hidden />
      <span className={s.childText}>
        <bdi>{landmark(node)}</bdi>
        <Phase view={view} node={node} />
      </span>
    </>
  );
  const trigger = (
    <button
      type="button"
      data-subtask={node.id}
      aria-label={node.title}
      className={s.childPick}
      onClick={parent ? undefined : inspect}
    >
      {label}
    </button>
  );
  return (
    <div className={s.child} style={{ height: CHILD }} data-picked={view.selected === node.id}>
      {parent ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger render={trigger} />
          <PopoverPopup
            align="start"
            width="md"
            padding="compact"
            aria-label={`Start ${node.title}`}
          >
            <p className="truncate px-2 py-1 text-xs font-medium">{landmark(node)}</p>
            <ParentChatChoices
              subtask={node}
              parent={parent}
              commands={view.commands}
              onOpen={view.onOpenChat}
              onDone={() => setOpen(false)}
            />
            <button type="button" className={s.button} onClick={inspect}>
              Open details
            </button>
          </PopoverPopup>
        </Popover>
      ) : (
        trigger
      )}
      <Chat view={view} node={node} />
      <LineupAction view={view} node={node} />
    </div>
  );
}

export function TaskCard({
  node,
  view,
  style,
  spotlight,
  onHover,
}: ItemProps & {
  style?: CSSProperties | undefined;
  spotlight: string | undefined;
  onHover: (id: string | null) => void;
}) {
  const children = view.nesting.subtasks.get(node.id);
  const owner = teammate(node, view.index);
  const progress = linkedFactoryProgress(node, view.index);
  const done = taskBand(node) === "completed";
  const name = node.project?.trim();
  return (
    <article
      className={s.card}
      style={{ ...style, ...clusterStyle(name ?? null) }}
      data-task-card={node.id}
      data-task-kind={node.kind}
      data-spotlight={spotlight}
      data-picked={
        view.selected === node.id ||
        (!!view.selected && view.nesting.host.get(view.selected) === node.id)
      }
      onPointerEnter={(event) => {
        if (event.pointerType !== "touch") onHover(node.id);
      }}
      onPointerLeave={() => onHover(null)}
      onFocus={(event) => {
        if (event.target.matches(":focus-visible")) onHover(node.id);
      }}
      onBlur={() => onHover(null)}
    >
      <div className={s.face} style={{ height: FACE - 2 }}>
        <button
          type="button"
          data-task-node={node.id}
          aria-label={node.title}
          aria-pressed={node.id === view.selected}
          className={s.hit}
          onClick={() => view.onPick(node.id)}
        />
        <div className={s.meta}>
          <Kind node={node} />
          {name ? <Cluster name={name} /> : null}
          <span className={s.priority} data-task-priority="">
            {node.effectivePriority.toUpperCase()}
          </span>
        </div>
        <h3 dir="auto">{landmark(node)}</h3>
        <div className={s.foot}>
          <Phase view={view} node={node} />
          <span className={s.detail}>
            {owner ??
              (progress ? (
                <span data-factory-progress="">
                  Factory {progress.done}/{progress.total}
                </span>
              ) : node.unlocksCount && !done && !node.threadId ? (
                <>
                  <GitBranchIcon aria-hidden />
                  {node.unlocksCount}
                </>
              ) : null)}
          </span>
          <Chat view={view} node={node} />
          <LineupAction view={view} node={node} />
        </div>
      </div>
      {children ? (
        <div data-task-subtasks={node.id}>
          {children.map((child) => (
            <Child key={child.id} node={child} view={view} />
          ))}
        </div>
      ) : null}
    </article>
  );
}
