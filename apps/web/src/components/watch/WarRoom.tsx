import {
  focusCountdown,
  focusTime,
  watchBottomLine,
  watchFixStatusLabel,
  watchHealthLabel,
  watchPhaseLabel,
  watchStatusLabel,
  type CustomerWatchItem,
  type WatchHealth,
} from "@t3tools/client-runtime/state/focus";
import {
  AuthOrchestrationOperateScope,
  type FocusItem,
  type IncidentPhase,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ArchiveIcon,
  ExternalLinkIcon,
  EyeIcon,
  FlameIcon,
  MessageSquareIcon,
  SearchIcon,
  ShieldCheckIcon,
  ShieldIcon,
  TimerIcon,
  TriangleAlertIcon,
  UsersIcon,
  WorkflowIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFocusAnswer } from "../../hooks/useFocusAnswer";
import { useWatchActions } from "../../hooks/useWatchActions";
import { cn } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { TaskMarkdown } from "../graph/TaskMarkdown";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

/** The sidebar is a narrow column. The page has room for labels and actions. */
type Density = "sidebar" | "page";

const phaseIcons = {
  active_fire: FlameIcon,
  on_guard: EyeIcon,
  mitigated: ShieldCheckIcon,
  closed: ArchiveIcon,
} as const;

const phaseTones: Record<IncidentPhase, string> = {
  active_fire: "text-status-critical",
  on_guard: "text-info-foreground",
  mitigated: "text-success-foreground",
  closed: "text-muted-foreground",
};

export function WarRoomGroupLabel({
  phase,
  count,
  className,
}: {
  phase: IncidentPhase;
  count: number;
  className?: string;
}) {
  const m = useMessages();
  const Icon = phaseIcons[phase];
  return (
    <span
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-2xs font-semibold tracking-wide uppercase",
        phaseTones[phase],
        className,
      )}
    >
      <Icon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">{watchPhaseLabel(phase, m)}</span>
      <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
    </span>
  );
}

/** Only a pending decision is loud. Every other status is a tinted pill. */
export function WarRoomStatusPill({ item }: { item: CustomerWatchItem }) {
  const m = useMessages();
  const { phase, verdict } = item;
  const urgent = verdict === "needs_human";
  return (
    <span
      data-war-room-status={urgent ? "needs_decision" : phase}
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 text-2xs/4 font-semibold tracking-wide whitespace-nowrap uppercase",
        urgent
          ? "bg-destructive text-white"
          : phase === "active_fire"
            ? "bg-status-critical/12 text-status-critical"
            : phase === "on_guard"
              ? "bg-info/12 text-info-foreground"
              : phase === "mitigated"
                ? "bg-success/15 text-success-foreground"
                : "bg-muted text-muted-foreground",
      )}
    >
      {phase === "active_fire" && !urgent ? (
        <span
          aria-hidden
          className="size-1.5 rounded-full bg-current motion-safe:animate-status-pulse"
        />
      ) : null}
      {watchStatusLabel(item, m)}
    </span>
  );
}

/**
 * Coverage, not staleness: the incidents shown are current while a detector
 * is blind. `detail` names the detectors where there is room for it.
 */
export function WarRoomHealthPill({
  health,
  detail = false,
}: {
  health: WatchHealth;
  detail?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const blind = health.total > 0 && health.degraded.length >= health.total;
  const names = health.degraded.map((name) => name.replaceAll("_", " ")).join(", ");
  return (
    <span
      role="status"
      data-war-room-health=""
      aria-label={gt`Incident status is still live. Degraded detectors: ${{ names }}`}
      className={cn(
        "inline-flex min-w-0 items-center gap-1 rounded-full px-1.5 text-2xs/4 font-medium tabular-nums",
        blind
          ? "bg-status-critical/12 text-status-critical"
          : "bg-status-attention/15 text-status-attention",
      )}
    >
      <TriangleAlertIcon aria-hidden className="size-3 shrink-0" />
      <span className="truncate">
        {watchHealthLabel(health, m)}
        {detail ? ` · ${names}` : null}
      </span>
    </span>
  );
}

function Fact({
  icon: Icon,
  label,
  density,
  children,
}: {
  icon: typeof UsersIcon;
  label: string;
  density: Density;
  children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 items-start gap-1.5">
      <dt
        className={cn(
          "flex shrink-0 items-center gap-1.5 text-muted-foreground",
          density === "page" && "w-28",
        )}
      >
        <Icon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
        <span className={density === "sidebar" ? "sr-only" : undefined}>{label}</span>
      </dt>
      <dd className="min-w-0 flex-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

function ReasonForm({
  label,
  confirmLabel,
  answer,
}: {
  label: string;
  confirmLabel: string;
  answer: ReturnType<typeof useFocusAnswer>;
}) {
  return (
    <div className="basis-full space-y-1.5 pt-1">
      <label className="grid gap-1 text-2xs text-muted-foreground">
        <span>{label}</span>
        <Textarea
          size="sm"
          rows={2}
          maxLength={2000}
          value={answer.reason}
          disabled={answer.disabled}
          onChange={(event) => answer.setReason(event.currentTarget.value)}
          onKeyDown={(event) => event.stopPropagation()}
        />
      </label>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="xs"
          disabled={answer.disabled || !answer.reason.trim()}
          onClick={answer.confirm}
        >
          {confirmLabel}
        </Button>
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={answer.state === "saving"}
          onClick={answer.cancel}
        >
          <T>Cancel</T>
        </Button>
      </div>
    </div>
  );
}

/** The request pinned to the top of a card: the question, then one tap per answer. */
function DecisionCard({
  item,
  density,
  onOpenChat,
}: {
  item: FocusItem;
  density: Density;
  onOpenChat: () => void;
}) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const answer = useFocusAnswer(item, canOperate);
  // A raised hand carries a reason and no choices. Its answer is a conversation.
  const alert = item.kind === "needs_human";
  const recommended = item.options.find((option) => option.recommended);
  const detail = alert ? item.recommendation || item.title : item.recommendation;
  if (answer.state === "saved")
    return (
      <p role="status" className="text-xs text-muted-foreground">
        <T>Answer sent. The responder is continuing.</T>
      </p>
    );
  return (
    <section
      aria-label={gt`Decision needed`}
      data-war-room-decision=""
      className="space-y-1.5 rounded-md border border-status-critical/30 bg-background/70 p-2"
    >
      {alert ? null : (
        <p className="text-xs font-semibold wrap-anywhere" dir="auto">
          {item.title}
        </p>
      )}
      {detail && detail !== recommended?.label ? (
        <p className="text-xs whitespace-pre-line text-foreground/90 wrap-anywhere" dir="auto">
          {detail}
        </p>
      ) : null}
      {density === "page" && item.consequenceOfDelay && !alert ? (
        <p className="text-xs text-muted-foreground wrap-anywhere">
          <span className="me-1.5 font-medium">
            <T>If this waits</T>
          </span>
          <bdi>{item.consequenceOfDelay}</bdi>
        </p>
      ) : null}
      {alert ? (
        <Button size="xs" onClick={onOpenChat}>
          <MessageSquareIcon />
          <T>Open chat</T>
        </Button>
      ) : answer.choice ? (
        <ReasonForm
          label={gt`Reason for choosing ${{ choice: answer.choice.label }}`}
          confirmLabel={gt`Confirm`}
          answer={answer}
        />
      ) : (
        <ol className="space-y-1">
          {item.options.map((option, index) => (
            <li key={option.id}>
              <button
                type="button"
                disabled={answer.disabled}
                aria-label={
                  option.recommended
                    ? gt`Option ${{ number: index + 1 }}: ${{ label: option.label }} (recommended)`
                    : gt`Option ${{ number: index + 1 }}: ${{ label: option.label }}`
                }
                className={cn(
                  "flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md border px-2 py-1.5 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset disabled:cursor-default disabled:opacity-60",
                  option.recommended
                    ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90"
                    : "border-border bg-background/60 hover:bg-accent",
                )}
                onClick={() => answer.choose(option)}
              >
                <span aria-hidden className="shrink-0 font-semibold tabular-nums opacity-70">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere" dir="auto">
                  {option.label}
                </span>
                {option.recommended ? (
                  <span aria-hidden className="shrink-0 text-2xs font-semibold uppercase">
                    <T>Pick</T>
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ol>
      )}
      {!canOperate && !alert ? (
        <p className="text-2xs text-muted-foreground">
          <T>You have read-only access</T>
        </p>
      ) : null}
      {answer.error ? (
        <p role="alert" className="text-2xs text-status-critical">
          {answer.error}
        </p>
      ) : null}
    </section>
  );
}

function UndoControl({ item }: { item: FocusItem }) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const answer = useFocusAnswer(item, canOperate);
  const option = item.options[0];
  if (!option) return null;
  if (answer.state === "saved")
    return (
      <span role="status" className="text-2xs text-muted-foreground">
        <T>Undo sent</T>
      </span>
    );
  return (
    <>
      {answer.choice ? (
        <ReasonForm
          label={gt`Why is it safe to undo ${{ change: item.title }}?`}
          confirmLabel={gt`Confirm undo`}
          answer={answer}
        />
      ) : (
        <Button
          size="micro"
          variant="outline"
          disabled={answer.disabled}
          aria-label={gt`Undo ${{ change: item.title }}`}
          onClick={() => answer.choose(option)}
        >
          <T>Undo</T>
        </Button>
      )}
      {answer.error ? (
        <p role="alert" className="basis-full text-2xs text-status-critical">
          {answer.error}
        </p>
      ) : null}
    </>
  );
}

function Containment({ item, now }: { item: CustomerWatchItem; now: string }) {
  const gt = useGT();
  const m = useMessages();
  const patch = item.incident.hotpatch;
  if (!patch)
    return (
      <span className="text-muted-foreground">
        <T>No containment in place</T>
      </span>
    );
  const expiry = patch.active ? focusCountdown(patch.expiresAt ?? null, now, m) : null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className={cn("min-w-0 wrap-anywhere", !patch.active && "text-muted-foreground")}>
        {patch.summary}
      </span>
      {!patch.active ? (
        <span className="text-muted-foreground">
          <T>No longer active</T>
        </span>
      ) : expiry ? (
        <span
          className={cn(
            "tabular-nums",
            expiry.late ? "text-status-critical" : "text-muted-foreground",
          )}
        >
          {expiry.late ? gt`Expiry passed` : gt`Expires ${{ duration: expiry.text }}`}
        </span>
      ) : (
        <span className="text-muted-foreground">
          <T>No expiry set</T>
        </span>
      )}
      {item.undo ? <UndoControl key={item.undo.revision} item={item.undo} /> : null}
    </span>
  );
}

function FixStatus({ item }: { item: CustomerWatchItem }) {
  const m = useMessages();
  const fix = item.incident.fix;
  if (!fix) return null;
  const status = fix.status ? watchFixStatusLabel(fix.status, m) : null;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {fix.url ? (
        <a
          href={fix.url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-w-0 items-center gap-1 font-medium text-foreground underline-offset-4 hover:underline focus-visible:underline"
        >
          <PullRequestGlyph.pullRequest aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{fix.label}</span>
          <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        </a>
      ) : (
        <span className="inline-flex min-w-0 items-center gap-1 font-medium">
          <PullRequestGlyph.pullRequest aria-hidden className="size-3 shrink-0" />
          <span className="truncate">{fix.label}</span>
        </span>
      )}
      {status ? (
        <span className="shrink-0 rounded-full bg-success/15 px-1.5 text-2xs/4 font-medium text-success-foreground">
          {status}
        </span>
      ) : null}
    </span>
  );
}

function MergedIncidents({ item }: { item: CustomerWatchItem }) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const merged = item.incident.mergedIncidents ?? [];
  if (!merged.length) return null;
  const count = merged.length;
  return (
    <div className="min-w-0">
      <button
        type="button"
        aria-expanded={open}
        className="cursor-pointer rounded-full bg-muted px-1.5 text-2xs/4 font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        onClick={() => setOpen(!open)}
      >
        {count === 1 ? gt`+1 merged incident` : gt`+${{ count }} merged incidents`}
      </button>
      {open ? (
        <ul className="mt-1 space-y-0.5 text-2xs text-muted-foreground">
          {merged.map((child) => (
            <li key={child.generation} className="flex min-w-0 gap-1.5">
              <span className="min-w-0 truncate" dir="auto">
                {child.title}
              </span>
              <time dateTime={child.startedAt} className="shrink-0 tabular-nums">
                {focusTime(child.startedAt, true)}
              </time>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * One incident, in the order a reader needs it: whether it needs them, who
 * was affected and for how long, what is holding it, and what fixes it.
 */
export function WarRoomCard({
  item,
  now,
  density,
  selected = false,
  onOpen,
}: {
  item: CustomerWatchItem;
  now: string;
  density: Density;
  selected?: boolean;
  onOpen?: (ref: ScopedThreadRef) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const actions = useWatchActions(item, onOpen);
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const article = useRef<HTMLElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveal a notification target after its server snapshot arrives
  useEffect(() => {
    if (selected) article.current?.scrollIntoView({ block: "center" });
  }, [selected]);
  const { incident, verdict, phase, stale, decision, environmentId } = item;
  const urgent = verdict === "needs_human";
  const sidebar = density === "sidebar";
  const line = watchBottomLine(item, now, m);
  const status = watchStatusLabel(item, m);
  const time = incident.closedAt ?? incident.updatedAt ?? incident.startedAt;
  const heading = (
    <>
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <WarRoomStatusPill item={item} />
        {stale ? (
          <span className="text-2xs text-muted-foreground">
            <T>Last known</T>
          </span>
        ) : null}
        {sidebar ? null : (
          <time
            dateTime={time}
            className="ms-auto shrink-0 text-2xs text-muted-foreground tabular-nums"
          >
            {focusTime(time, true)}
          </time>
        )}
      </span>
      <span
        className={cn(
          "mt-1 block min-w-0 font-semibold wrap-anywhere",
          sidebar ? "text-xs" : "text-sm",
        )}
        dir="auto"
      >
        {incident.title}
      </span>
    </>
  );
  return (
    <article
      ref={article}
      aria-label={incident.title}
      aria-current={selected || undefined}
      data-watch={item.tone}
      data-war-room-phase={phase}
      className={cn(
        "min-w-0 rounded-lg border text-xs",
        sidebar ? "space-y-2 p-2" : "space-y-3 bg-card/50 px-4 py-3.5",
        urgent
          ? "border-status-critical/60 bg-status-critical/5 shadow-md shadow-destructive/20"
          : selected
            ? "border-ring/65 ring-2 ring-ring/10"
            : sidebar
              ? "border-sidebar-border/80"
              : "border-border/75",
        stale && "opacity-75",
      )}
    >
      {sidebar ? (
        <button
          type="button"
          disabled={actions.busy}
          aria-label={gt`${{ title: incident.title }} · ${{ status }}`}
          className="block w-full min-w-0 cursor-pointer rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          onClick={actions.chat}
        >
          {heading}
        </button>
      ) : (
        <header>{heading}</header>
      )}
      {decision ? (
        <DecisionCard
          key={decision.revision}
          item={decision}
          density={density}
          onOpenChat={actions.chat}
        />
      ) : urgent ? (
        <p className="rounded-md border border-status-critical/30 bg-background/70 p-2 text-xs wrap-anywhere">
          <T>
            Confirm whether the impact is ongoing, then continue the mitigation or request a change
            in chat.
          </T>
        </p>
      ) : null}
      <dl className={cn("min-w-0", sidebar ? "space-y-1" : "space-y-2")}>
        <Fact icon={UsersIcon} label={gt`Affected`} density={density}>
          <span className="font-medium">{line.who}</span>
          {line.jobs ? <span className="text-muted-foreground"> · {line.jobs}</span> : null}
        </Fact>
        <Fact icon={TimerIcon} label={gt`Outage`} density={density}>
          <span className="tabular-nums">{line.window}</span>
          {line.duration ? (
            <span
              className={cn("font-semibold tabular-nums", line.ongoing && "text-status-critical")}
            >
              {" · "}
              {line.duration}
            </span>
          ) : null}
        </Fact>
        {!sidebar ? (
          <Fact icon={MessageSquareIcon} label={gt`Impact`} density={density}>
            <TaskMarkdown
              compact
              environmentId={environmentId}
              text={incident.impact || incident.whatBroke || gt`Impact not yet reported.`}
            />
          </Fact>
        ) : null}
        <Fact icon={ShieldIcon} label={gt`Containment`} density={density}>
          <Containment item={item} now={now} />
        </Fact>
        <Fact icon={SearchIcon} label={gt`Root cause`} density={density}>
          <span className="flex min-w-0 flex-col gap-1">
            <span
              className={cn("wrap-anywhere", !incident.rootCause && "text-muted-foreground")}
              dir="auto"
            >
              {incident.rootCause ??
                (phase === "active_fire" ? gt`Investigating` : gt`Not recorded yet`)}
            </span>
            <FixStatus item={item} />
            <MergedIncidents item={item} />
          </span>
        </Fact>
      </dl>
      {sidebar ? null : (
        <footer className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
          <Button
            variant="outline"
            size="sm"
            disabled={actions.busy || !actions.canChat}
            onClick={actions.chat}
          >
            <MessageSquareIcon />
            <T>Open chat</T>
          </Button>
          {incident.hotpatch?.wave2TodoId ? (
            <Button variant="ghost-muted" size="sm" onClick={actions.fix}>
              <WorkflowIcon />
              <T>Open fix in Graph</T>
            </Button>
          ) : null}
          {urgent && actions.canDismiss ? (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {confirmDismiss ? (
                <>
                  <Button variant="ghost-muted" size="sm" onClick={() => setConfirmDismiss(false)}>
                    <T>Cancel</T>
                  </Button>
                  <Button size="sm" disabled={actions.busy} onClick={actions.dismiss}>
                    <T>Confirm false alarm</T>
                  </Button>
                </>
              ) : (
                <Button variant="ghost-muted" size="sm" onClick={() => setConfirmDismiss(true)}>
                  <T>Dismiss (false alarm)</T>
                </Button>
              )}
            </div>
          ) : null}
        </footer>
      )}
    </article>
  );
}

/** A watched or mitigated incident in the sidebar: three quiet lines, one tap for the card. */
export function WarRoomRow({ item, now }: { item: CustomerWatchItem; now: string }) {
  const gt = useGT();
  const m = useMessages();
  const actions = useWatchActions(item);
  const { incident, phase, stale } = item;
  const line = watchBottomLine(item, now, m);
  const status = watchStatusLabel(item, m);
  const patch = incident.hotpatch;
  const expiry = patch?.active ? focusCountdown(patch.expiresAt ?? null, now, m) : null;
  const fix = incident.fix;
  return (
    <button
      type="button"
      data-watch={item.tone}
      data-war-room-phase={phase}
      aria-label={gt`${{ title: incident.title }} · ${{ status }}`}
      className={cn(
        "block w-full min-w-0 cursor-pointer rounded-md px-1.5 py-1.5 text-left text-xs outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        stale && "opacity-75",
      )}
      onClick={actions.history}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate font-medium" dir="auto">
          {incident.title}
        </span>
        <WarRoomStatusPill item={item} />
      </span>
      <span className="mt-0.5 block truncate text-2xs text-sidebar-muted-foreground tabular-nums">
        {line.duration ? `${line.who} · ${line.duration}` : `${line.who} · ${line.window}`}
      </span>
      <span className="mt-0.5 flex min-w-0 items-center gap-1 text-2xs text-sidebar-muted-foreground">
        {phase === "mitigated" && fix ? (
          <>
            <PullRequestGlyph.pullRequest aria-hidden className="size-3 shrink-0" />
            <span className="truncate">
              {fix.status ? `${fix.label} · ${watchFixStatusLabel(fix.status, m)}` : fix.label}
            </span>
          </>
        ) : patch?.active ? (
          <>
            <ShieldIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">
              {expiry && !expiry.late
                ? gt`${{ summary: patch.summary }} · expires ${{ duration: expiry.text }}`
                : patch.summary}
            </span>
          </>
        ) : (
          <>
            <SearchIcon aria-hidden className="size-3 shrink-0" />
            <span className="truncate">
              {incident.rootCause ?? gt`Root cause not recorded yet`}
            </span>
          </>
        )}
        {stale ? (
          <span className="shrink-0">
            <T>Last known</T>
          </span>
        ) : null}
      </span>
    </button>
  );
}
