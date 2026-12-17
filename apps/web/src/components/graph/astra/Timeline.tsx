// oxlint-disable t3code/no-untranslated-copy -- Astra graph skin uses English copy.
import { focusCountdown, focusTime, type FocusRoster } from "@t3tools/client-runtime/state/focus";
import {
  landmark,
  phaseLabel,
  taskBand,
  type GraphFilter,
  type Task,
  type TaskPhase,
} from "@t3tools/client-runtime/state/task-graph";
import { taskDomain } from "@t3tools/contracts";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleDashedIcon,
  CircleDotIcon,
  CirclePauseIcon,
  CornerDownRightIcon,
  FlameIcon,
  GitForkIcon,
  LockKeyholeIcon,
  MessageSquareIcon,
  PlayIcon,
  PlusIcon,
  ScanEyeIcon,
  TargetIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { createContext, memo, useContext, useId, useLayoutEffect, useRef } from "react";
import { observeResize } from "../../../lib/observeResize";
import { SharedTooltipTrigger } from "../../ui/shared-tooltip";
import { ClusterDot } from "../GraphCanvas";
import { PipelineBlockingPill } from "../PipelineBlockingPill";
import { Button } from "../../ui/button";
import { lineupState, type Branch, type Card, type Entry, type Flow } from "./flow";
import s from "./timeline.module.css";

const symbols = {
  completed: CircleCheckIcon,
  blocked: LockKeyholeIcon,
  failed: CircleAlertIcon,
  review: ScanEyeIcon,
  starter: CircleDashedIcon,
  ready: CircleDashedIcon,
  intake: CircleDashedIcon,
  parked: CirclePauseIcon,
  working: CircleDotIcon,
  starting: PlayIcon,
  proving: CircleDotIcon,
} satisfies Record<TaskPhase, typeof CircleDotIcon>;

function Status({ entry, compact = false }: { entry: Entry; compact?: boolean }) {
  const { phase, task } = entry;
  const Icon = symbols[phase];
  const text =
    phase === "blocked" && entry.blockers.length > 0
      ? `Blocked by ${entry.blockers.length}`
      : phase === "completed"
        ? "Done"
        : phase === "review"
          ? "Review"
          : phase === "starter"
            ? "Ready"
            : task.threadStage === "plan"
              ? "Plan"
              : task.threadStage === "shipping"
                ? "Shipping"
                : task.threadStage === "waiting"
                  ? "Waiting"
                  : task.threadStatus === "needs_human"
                    ? "Needs you"
                    : phaseLabel(phase);
  return (
    <span className={s.status} data-task-status={phase}>
      <Icon aria-hidden size={13} />
      {compact ? <span className="sr-only">{text}</span> : text}
    </span>
  );
}

function Priority({ task }: { task: Task }) {
  return (
    <span className={s.priority} data-task-priority={task.effectivePriority.toLowerCase()}>
      {task.effectivePriority.toUpperCase()}
    </span>
  );
}

interface Actions {
  pick: (id: string) => void;
  chat: (task: Task) => void;
  busy: boolean;
}

export const DeadlineClock = createContext("");

const dueDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "America/Los_Angeles",
});

function deadlineLabel(at: string, now: string, kind: NonNullable<Entry["deadline"]>) {
  const countdown = focusCountdown(at, now);
  if (!countdown) return null;
  const { text, title } = countdown;
  if (kind === "overdue") {
    const hoursLate = Math.floor((Date.parse(now) - Date.parse(at)) / 3_600_000);
    const late = hoursLate >= 24 && hoursLate < 48 ? `${hoursLate}h late` : text;
    return { text: `Overdue · ${late}`, title };
  }
  const when = kind === "due_soon" ? `${focusTime(at)} PT` : dueDate.format(Date.parse(at));
  return { text: `Due ${text} · ${when}`, title };
}

function Deadline({ entry, pick }: { entry: Entry; pick?: Actions["pick"] }) {
  const now = useContext(DeadlineClock);
  const { task, deadline } = entry;
  if (!task.deadlineAt || !deadline) return null;
  const label = deadlineLabel(task.deadlineAt, now, deadline);
  if (!label) return null;
  const badge = (
    <time
      className={s.deadline}
      dateTime={task.deadlineAt}
      data-deadline={deadline}
      // oxlint-disable-next-line t3code/no-native-title-tooltip -- Exact PT timestamp without a per-card hover subscription.
      title={label.title}
    >
      {label.text}
    </time>
  );
  if (!pick) return badge;
  return (
    <button
      type="button"
      className="@container/deadline pointer-events-auto relative flex items-center gap-1.5 rounded-full leading-none"
      tabIndex={-1}
      aria-label={`${landmark(task)} · ${label.text} · ${label.title}`}
      onClick={() => pick(task.id)}
    >
      {badge}
      {deadline === "overdue" && (
        <span className="text-2xs whitespace-nowrap text-(--faint) tabular-nums @max-[260px]/deadline:hidden">
          {label.title}
        </span>
      )}
    </button>
  );
}

function Chat({
  entry,
  busy,
  chat,
  readOnly,
}: Pick<Actions, "busy" | "chat"> & { entry: Entry; readOnly: boolean }) {
  const { task, owner } = entry;
  if (owner) return null;
  const start = !task.threadId;
  if (start && (readOnly || entry.phase === "completed")) return null;
  const Icon = start ? PlayIcon : MessageSquareIcon;
  return (
    <Button
      size="xs"
      variant="outline"
      data-task-chat={start ? undefined : ""}
      data-task-start={start ? "" : undefined}
      aria-label={`${start ? "Start" : "Open chat for"} ${landmark(task)}`}
      onClick={() => chat(task)}
      disabled={busy || (start && taskBand(task) !== "frontier")}
    >
      <Icon aria-hidden />
      {start ? "Start" : "Chat"}
    </Button>
  );
}

const Child = memo(function Child({
  entry,
  selected,
  pick,
  chat,
  busy,
}: Actions & { entry: Entry; selected: boolean }) {
  const { task } = entry;
  return (
    <li
      data-subtask={task.id}
      className={s.child}
      data-selected={selected || undefined}
      data-deadline={entry.deadline}
    >
      <SharedTooltipTrigger
        label={task.title}
        render={
          <button
            type="button"
            onClick={() => pick(task.id)}
            aria-pressed={selected}
            style={{ paddingInlineStart: 10 * Math.min(4, entry.level) }}
          >
            <CornerDownRightIcon size={12} aria-hidden />
            <Status entry={entry} compact />
            <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
              <bdi className="w-full truncate">{landmark(task)}</bdi>
              {entry.deadline && <Deadline entry={entry} />}
            </span>
            <PipelineBlockingPill task={task} />
            <Priority task={task} />
          </button>
        }
      />
      <Chat entry={entry} busy={busy} chat={chat} readOnly />
    </li>
  );
});

function jump(origin: HTMLElement, selector: string) {
  const target = origin.closest("[data-task-viewport]")?.querySelector<HTMLElement>(selector);
  target?.scrollIntoView({ block: "center" });
  target?.focus({ preventScroll: true });
}

interface CardProps extends Actions {
  card: Card;
  scope: string;
  selected: string | null;
  slot: ReturnType<typeof lineupState> | null;
  toggleLineup: (task: Task) => void;
  readOnly: boolean;
  cards: Flow["cards"];
}

const TaskCard = memo(function TaskCard({
  card,
  scope,
  selected,
  slot,
  toggleLineup,
  readOnly,
  cards,
  chat,
  pick,
  busy,
}: CardProps) {
  const { task, phase, children, owner, factory, downstream } = card;
  const next = downstream[0];
  const done = phase === "completed";
  const title = landmark(task);
  const focus = selected === task.id;
  const Kind =
    task.kind === "lever"
      ? ZapIcon
      : task.kind === "goal"
        ? TargetIcon
        : task.kind === "incident"
          ? FlameIcon
          : null;
  const project = task.project?.trim();
  const cluster = taskDomain(task) === "factory" ? project : null;
  const label =
    [owner, project].filter(Boolean).join(" · ") ||
    (task.kind === "goal" ? "Goal" : task.kind === "lever" ? "Core lever" : "");
  const inLineup = slot === "in";
  const due = card.deadline && task.deadlineAt ? focusTime(task.deadlineAt, true) : null;
  const opens = Math.max(task.unlocksCount, downstream.length);
  const trace = (document: Document, active: boolean) => {
    for (const direction of ["upstream", "downstream"] as const) {
      if (!card[direction].length) continue;
      const path = new Set([task.id]);
      for (const id of path) {
        if (id !== task.id)
          document.getElementById(scope + id)?.toggleAttribute(`data-${direction}`, active);
        for (const nextId of cards.get(id)?.[direction] ?? []) path.add(nextId);
      }
    }
  };
  return (
    <article
      id={scope + task.id}
      className={s.node}
      onMouseEnter={(e) => trace(e.currentTarget.ownerDocument, true)}
      onMouseLeave={(e) => trace(e.currentTarget.ownerDocument, false)}
      data-task-card={task.id}
      data-phase={phase}
      data-selected={selected !== null || undefined}
      data-task-kind={task.kind}
      data-deadline={card.deadline}
    >
      <div className={s.face}>
        <SharedTooltipTrigger
          label={task.title}
          render={
            <button
              type="button"
              className={s.open}
              data-task-node={task.id}
              aria-pressed={focus}
              aria-label={task.title}
              aria-description={[
                task.effectivePriority.toUpperCase(),
                phaseLabel(phase),
                label,
                due && `Due ${due}`,
              ]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => pick(task.id)}
            />
          }
        />
        {done ? (
          <div className={s.done}>
            <CheckIcon size={15} className="shrink-0 text-success-foreground" aria-hidden />
            <bdi className="min-w-0 flex-1 truncate">{title}</bdi>
            <span>{focusTime(task.doneAt ?? task.updatedAt)}</span>
            <Chat entry={card} busy={busy} chat={chat} readOnly={readOnly} />
          </div>
        ) : (
          <>
            <div className={s.meta}>
              <Priority task={task} />
              <PipelineBlockingPill task={task} />
              {Kind && (
                <Kind
                  size={13}
                  aria-label={task.kind}
                  className={
                    task.kind === "goal" ? "text-personal-foreground" : "text-warning-foreground"
                  }
                />
              )}
              {cluster && <ClusterDot name={cluster} className="size-2" />}
              <bdi
                data-task-cluster=""
                className="min-w-0 flex-1 truncate font-medium text-foreground/80"
              >
                {label}
              </bdi>
              <Status entry={card} />
            </div>
            {card.deadline && <Deadline entry={card} pick={pick} />}
            <div>
              <h3
                dir="auto"
                className="line-clamp-2 text-sm/4.5 font-semibold tracking-tight wrap-anywhere"
              >
                {title}
              </h3>
              {task.threadTitle && task.threadTitle !== task.title && task.threadTitle !== title ? (
                <p dir="auto" className={s.preview}>
                  {task.threadTitle}
                </p>
              ) : (
                card.preview && (
                  <p dir="auto" className={s.preview}>
                    {card.preview}
                  </p>
                )
              )}
            </div>
            <div className={s.caption}>
              {factory && (
                <span data-factory-progress="" className="shrink-0 text-personal-foreground">
                  Factory {factory.done}/{factory.total}
                </span>
              )}
              {next ? (
                <button
                  type="button"
                  className={s.unlocks}
                  aria-label={`Show tasks unlocked by ${title}`}
                  onClick={(event) =>
                    jump(event.currentTarget, `[data-task-node="${CSS.escape(next)}"]`)
                  }
                >
                  <GitForkIcon aria-hidden size={13} />
                  Unlocks {opens}
                  <ArrowDownIcon size={12} aria-hidden />
                </button>
              ) : (
                opens > 0 && <span className="shrink-0 text-info-foreground">Unlocks {opens}</span>
              )}
              <div className={s.actions}>
                {slot && !readOnly ? (
                  <Button
                    size="xs"
                    variant={inLineup ? "secondary" : "outline"}
                    data-in-lineup={inLineup ? "" : undefined}
                    data-lineup-toggle={inLineup ? "remove" : "add"}
                    aria-label={
                      inLineup
                        ? `Remove ${title} from the lineup`
                        : slot === "full"
                          ? "Lineup full"
                          : `Add ${title} to the lineup`
                    }
                    disabled={busy || slot === "full"}
                    onClick={() => toggleLineup(task)}
                  >
                    {inLineup ? (
                      <>
                        In lineup <XIcon aria-hidden />
                      </>
                    ) : (
                      <>
                        <PlusIcon aria-hidden /> Lineup
                      </>
                    )}
                  </Button>
                ) : inLineup ? (
                  <span data-in-lineup="">In lineup</span>
                ) : null}
                <Chat entry={card} busy={busy} chat={chat} readOnly={readOnly} />
              </div>
            </div>
          </>
        )}
      </div>
      {children.length > 0 && (
        <ul data-task-subtasks={task.id} className={s.children}>
          {children.map((entry) => (
            <Child
              key={entry.task.id}
              entry={entry}
              selected={selected === entry.task.id}
              pick={pick}
              chat={chat}
              busy={busy}
            />
          ))}
        </ul>
      )}
    </article>
  );
});

const Sources = memo(function Sources({ branch, pick }: { branch: Branch; pick: Actions["pick"] }) {
  return (
    <div className={s.sources} role="group" aria-label="Waiting on">
      <div className={s.join}>
        {branch.sources.map((source) => (
          <SharedTooltipTrigger
            key={source.id}
            label={source.title}
            render={
              <button
                type="button"
                data-graph-source={source.id}
                aria-label={`Waiting on ${landmark(source)}`}
                onClick={() => pick(source.id)}
              >
                <ArrowUpIcon aria-hidden size={13} />
                <bdi className="truncate">{landmark(source)}</bdi>
              </button>
            }
          />
        ))}
        {branch.unknown > 0 && <span>{branch.unknown} unavailable</span>}
      </div>
    </div>
  );
});

const names = {
  completed: "Completed",
  frontier: "Now",
  blocked: "Downstream",
  parked: "Parked",
};

interface TimelineProps extends Actions {
  flow: Flow;
  selected: string | null;
  roster: FocusRoster;
  toggleLineup: CardProps["toggleLineup"];
  readOnly: boolean;
  reset: () => void;
  filter: GraphFilter;
}

export function Timeline({
  flow,
  selected,
  roster,
  toggleLineup,
  readOnly,
  reset,
  pick,
  busy,
  chat,
  filter,
}: TimelineProps) {
  const scope = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const { sections, nesting } = flow;
  const active = sections.find((section) => section.band !== "completed")?.band;
  const selectedCard = selected ? (nesting.host.get(selected) ?? selected) : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Place the scrollable timeline at the current work only on entry or a filter change.
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    if (filter.query?.trim()) {
      el.scrollTop = 0;
      return;
    }
    const place = () => {
      const start = el.querySelector<HTMLElement>("[data-current]");
      el.scrollTop = start ? start.offsetTop - 50 : el.scrollHeight;
      return el.scrollTop;
    };
    let anchor = place();
    return observeResize(el, () => {
      if (Math.abs(el.scrollTop - anchor) <= 1) anchor = place();
    });
  }, [filter]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Deep links and inspector navigation can select a task outside the scrollport.
  useLayoutEffect(() => {
    if (selected)
      viewport.current
        ?.querySelector<HTMLElement>(
          `[data-task-node="${CSS.escape(selected)}"],[data-subtask="${CSS.escape(selected)}"]`,
        )
        ?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  const leaf = (card: Card) => (
    <div className={s.leaf} key={card.task.id}>
      <TaskCard
        scope={scope}
        card={card}
        selected={selectedCard === card.task.id ? selected : null}
        slot={card.eligible ? lineupState(card.task, roster) : null}
        toggleLineup={toggleLineup}
        readOnly={readOnly}
        cards={flow.cards}
        pick={pick}
        chat={chat}
        busy={busy}
      />
    </div>
  );
  return (
    <div
      className={s.viewport}
      ref={viewport}
      data-task-viewport=""
      tabIndex={0}
      role="region"
      aria-label="Task timeline"
    >
      <div className={s.flow}>
        {sections.map(({ band, count, rows }) => (
          <section data-task-band={band} data-current={band === active || undefined} key={band}>
            <div className={s.horizon}>
              <h2 tabIndex={-1}>
                {names[band]} <span>{count}</span>
              </h2>
              <div aria-hidden className={s.rule} />
              {sections.map((other) => {
                if (other.band === band || (band !== active && other.band !== active)) return null;
                const up =
                  other.band === "completed" || (other.band === active && band !== "completed");
                const Arrow = up ? ArrowUpIcon : ArrowDownIcon;
                return (
                  <button
                    type="button"
                    key={other.band}
                    data-jump={other.band}
                    onClick={(e) => jump(e.currentTarget, `[data-task-band="${other.band}"] h2`)}
                  >
                    <Arrow aria-hidden size={13} />
                    {other.band === "frontier"
                      ? "Back to now"
                      : `${other.count} ${names[other.band].toLowerCase()}`}
                  </button>
                );
              })}
            </div>
            {rows.map(({ priority, cards, branches }) => (
              <div
                className={s.layer}
                key={priority ?? cards[0]!.task.id}
                data-priority-tier={priority}
              >
                {priority && (
                  <h3 className={s.tier}>
                    <strong>{priority.toUpperCase()}</strong>
                    <span>
                      {cards.length} {cards.length === 1 ? "task" : "tasks"}
                    </span>
                  </h3>
                )}
                <div className={s.row}>
                  {branches
                    ? branches.map((branch) => {
                        const linked = branch.sources.length > 0 || branch.unknown > 0;
                        return (
                          <div
                            className={s.branch}
                            key={branch.cards[0]!.task.id}
                            data-size={branch.cards.length}
                            data-linked={linked || undefined}
                          >
                            {linked && <Sources branch={branch} pick={pick} />}
                            <div className={s.leaves}>{branch.cards.map(leaf)}</div>
                          </div>
                        );
                      })
                    : cards.map(leaf)}
                </div>
              </div>
            ))}
          </section>
        ))}
        {sections.length === 0 && (
          <div className="flex flex-col items-center gap-3 py-16 text-sm text-muted-foreground">
            <p>No tasks match this view.</p>
            <Button size="sm" variant="outline" onClick={reset}>
              Reset filters
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
