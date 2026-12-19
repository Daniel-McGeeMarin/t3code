import { secondTick } from "@t3tools/client-runtime/clock";
import { focusCountdown, focusTime } from "@t3tools/client-runtime/state/focus";
import {
  watchBottomLine,
  watchClock,
  watchFixStatusLabel,
  watchPhaseLabel,
  watchPhases,
  watchStartedAt,
  watchStatusLabel,
  type CustomerWatchItem,
  type WatchHealth,
} from "@t3tools/client-runtime/state/war-room";
import {
  AuthOrchestrationOperateScope,
  type FocusItem,
  type IncidentPhase,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  MessageSquareIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  TriangleAlertIcon,
  WorkflowIcon,
} from "lucide-react";
import { useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { useFocusAnswer } from "../../hooks/useFocusAnswer";
import { useWatchActions } from "../../hooks/useWatchActions";
import { cn } from "../../lib/utils";
import { useEnvironmentScope } from "../../state/session";
import { TaskMarkdown } from "../graph/TaskMarkdown";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";

/** What the rail lists: everything still open, or one phase. */
export type WarRoomFilter = "open" | IncidentPhase;

type Groups = Record<IncidentPhase, readonly CustomerWatchItem[]>;

const focusRing =
  "outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring";

/**
 * A running outage clock. It ticks every second, so only a live fire mounts
 * one: a finished outage shows its recorded duration instead.
 */
export function OutageClock({ since, className }: { since: string; className?: string }) {
  const m = useMessages();
  const now = useSyncExternalStore(
    secondTick.subscribe,
    secondTick.getSnapshot,
    secondTick.getSnapshot,
  );
  const start = Date.parse(since);
  if (!Number.isFinite(start)) return null;
  return (
    <time dateTime={since} className={cn("font-mono tabular-nums", className)}>
      {watchClock(now - start, m)}
    </time>
  );
}

/** Color is spent on state alone: a fire, a watch, a fix, and nothing for history. */
export function PhaseDot({ phase, className }: { phase: IncidentPhase; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        phase === "active_fire"
          ? "war-room-ember bg-status-critical"
          : phase === "on_guard"
            ? "bg-status-attention"
            : phase === "mitigated"
              ? "bg-success"
              : "border border-muted-foreground",
        className,
      )}
    />
  );
}

/** Only a decision owed by a person is filled. Every other status stays a quiet outline. */
export function StatusPill({ item }: { item: CustomerWatchItem }) {
  const m = useMessages();
  const urgent = item.verdict === "needs_human";
  return (
    <span
      data-war-room-status={urgent ? "needs_decision" : item.phase}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-sm px-1.5 text-2xs font-medium whitespace-nowrap",
        urgent
          ? "bg-status-critical/15 font-semibold text-status-critical"
          : "border border-border text-secondary-label",
      )}
    >
      {urgent ? null : <PhaseDot phase={item.phase} />}
      {watchStatusLabel(item, m)}
    </span>
  );
}

function monitoringState(coverage: WatchHealth | null, fresh: boolean) {
  if (!fresh) return "offline";
  if (!coverage) return "unknown";
  if (coverage.degraded.length >= coverage.total) return "blind";
  return coverage.degraded.length ? "degraded" : "clear";
}

/**
 * Detector coverage, not staleness: the incidents shown stay current while a
 * detector is blind. Healthy coverage is a quiet count. A blind detector is named.
 */
export function WarRoomCoveragePill({
  coverage,
  fresh,
  loading,
}: {
  coverage: WatchHealth | null;
  fresh: boolean;
  loading: boolean;
}) {
  const gt = useGT();
  const shell =
    "inline-flex h-5 min-w-0 items-center gap-1.5 rounded-sm border border-border px-1.5 text-2xs text-secondary-label";
  const state = monitoringState(coverage, fresh);
  if (state === "offline")
    return (
      <span role="status" data-war-room-health="offline" className={shell}>
        <span
          aria-hidden
          className="size-1.5 shrink-0 rounded-full border border-muted-foreground"
        />
        <span className="truncate">{loading ? gt`Connecting` : gt`Offline, last known`}</span>
      </span>
    );
  if (!coverage) return null;
  const { total, degraded } = coverage;
  const healthy = Math.max(0, total - degraded.length);
  if (state === "clear")
    return (
      <span
        role="status"
        data-war-room-health="healthy"
        aria-label={gt`${{ healthy }} of ${{ total }} detectors healthy`}
        className={shell}
      >
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-success" />
        <span className="font-mono tabular-nums">
          {healthy}/{total}
        </span>
        <T>healthy</T>
      </span>
    );
  const names = degraded.map((name) => name.replaceAll("_", " ")).join(", ");
  const blind = state === "blind";
  const label = blind ? gt`Monitoring is blind` : names;
  return (
    <SharedTooltipTrigger
      label={names || label}
      side="bottom"
      render={
        <span
          role="status"
          data-war-room-health={state}
          aria-label={
            blind ? label : gt`Incident status is still live. Degraded detectors: ${{ names }}`
          }
          className={cn(
            shell,
            blind
              ? "border-status-critical/45 text-status-critical"
              : "border-status-attention/45 text-status-attention",
          )}
        />
      }
    >
      <TriangleAlertIcon aria-hidden className="size-3 shrink-0" />
      <span className="shrink-0 font-mono tabular-nums">
        {healthy}/{total}
      </span>
      <span className="max-w-64 truncate">{label}</span>
    </SharedTooltipTrigger>
  );
}

export function WarRoomFilters({
  value,
  counts,
  onChange,
  className,
}: {
  value: WarRoomFilter;
  counts: Record<WarRoomFilter, number>;
  onChange: (value: WarRoomFilter) => void;
  className?: string;
}) {
  const gt = useGT();
  const filters: readonly (readonly [WarRoomFilter, string])[] = [
    ["open", gt`All open`],
    ["active_fire", gt`Active fire`],
    ["on_guard", gt`On guard`],
    ["mitigated", gt`Mitigated`],
    ["closed", gt`Closed 24h`],
  ];
  return (
    <div
      role="group"
      aria-label={gt`Filter incidents by phase`}
      className={cn("flex items-center gap-0.5", className)}
    >
      {filters.map(([id, label]) => {
        const pressed = value === id;
        const count = counts[id];
        return (
          <button
            key={id}
            type="button"
            aria-pressed={pressed}
            data-war-room-filter={id}
            className={cn(
              "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs whitespace-nowrap transition-colors duration-150",
              focusRing,
              pressed
                ? "border-border bg-accent font-medium text-foreground"
                : "border-transparent text-secondary-label hover:bg-accent/70 hover:text-foreground",
            )}
            onClick={() => onChange(id)}
          >
            {label}
            <span
              className={cn(
                "font-mono text-2xs tabular-nums",
                id === "active_fire" && count > 0
                  ? "text-status-critical"
                  : "text-muted-foreground",
              )}
            >
              {count}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Two lines and nothing else: what is burning, then for how long and how wide. */
function RailRow({
  item,
  now,
  selected,
  pinned,
  onSelect,
}: {
  item: CustomerWatchItem;
  now: string;
  selected: boolean;
  /** The reader chose this row. Otherwise it only leads the list beside an open workbench. */
  pinned: boolean;
  onSelect: (generation: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { incident, phase, verdict, stale } = item;
  const line = watchBottomLine(item, now, m);
  const merged = incident.mergedIncidents?.length ?? 0;
  const urgent = verdict === "needs_human";
  const status = watchStatusLabel(item, m);
  return (
    <li>
      <button
        type="button"
        data-war-room-row={incident.generation}
        data-war-room-phase={phase}
        data-watch={item.tone}
        aria-current={selected || undefined}
        aria-label={gt`${{ title: incident.title }} · ${{ status }}`}
        className={cn(
          "block w-full min-w-0 cursor-pointer rounded-md border px-2.5 py-2 text-start transition-colors duration-150",
          focusRing,
          selected && pinned
            ? "border-border bg-accent"
            : selected
              ? // Narrow, the rail stands alone and nothing is open yet, so nothing is marked.
                "border-transparent hover:bg-accent/60 @3xl/war:border-border @3xl/war:bg-accent"
              : "border-transparent hover:bg-accent/60",
          stale && "opacity-70",
        )}
        onClick={() => onSelect(incident.generation)}
      >
        <span className="flex min-w-0 items-center gap-2">
          <PhaseDot phase={phase} />
          <span className="min-w-0 flex-1 truncate text-sm/5 font-medium" dir="auto">
            {incident.title}
          </span>
          {urgent ? (
            <span className="shrink-0 rounded-sm bg-status-critical/15 px-1 text-2xs/4 font-semibold text-status-critical">
              <T>Decide</T>
            </span>
          ) : null}
        </span>
        <span
          className={cn(
            "mt-0.5 flex min-w-0 items-center gap-1.5 ps-3.5 font-mono text-2xs tabular-nums",
            selected ? "text-secondary-label" : "text-muted-foreground",
          )}
        >
          {line.ongoing ? (
            <OutageClock since={watchStartedAt(incident)} className="text-foreground" />
          ) : (
            <span className="truncate">{line.duration ?? line.window}</span>
          )}
          {line.jobs ? (
            <>
              <span aria-hidden>·</span>
              <span className="shrink-0">{line.jobs}</span>
            </>
          ) : null}
          {merged > 0 ? (
            <span className="shrink-0 rounded-sm border border-border px-1">
              {gt`+${{ count: merged }} merged`}
            </span>
          ) : null}
          {stale ? (
            <span className="ms-auto shrink-0 font-sans">
              <T>Last known</T>
            </span>
          ) : null}
        </span>
      </button>
    </li>
  );
}

export function WarRoomRail({
  groups,
  filter,
  selected,
  pinned,
  now,
  loading,
  closedExpanded,
  onToggleClosed,
  onSelect,
  className,
}: {
  groups: Groups;
  filter: WarRoomFilter;
  selected: string | undefined;
  pinned: boolean;
  now: string;
  loading: boolean;
  closedExpanded: boolean;
  onToggleClosed: () => void;
  onSelect: (generation: string) => void;
  className?: string;
}) {
  const gt = useGT();
  const m = useMessages();
  const phases: readonly IncidentPhase[] = filter === "open" ? watchPhases : [filter];
  const listed = phases.reduce((count, phase) => count + groups[phase].length, 0);
  const open = groups.active_fire.length + groups.on_guard.length + groups.mitigated.length;
  // Arrow keys walk the rows in view, so a responder can scan without the mouse.
  const walk = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-war-room-row]")];
    const at = rows.indexOf(document.activeElement as HTMLElement);
    const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
    if (at < 0 || !next) return;
    event.preventDefault();
    next.focus();
    next.click();
  };
  return (
    <nav
      aria-label={gt`Incidents`}
      className={cn("min-h-0 flex-col overflow-y-auto bg-card/40 px-1.5 py-2", className)}
      onKeyDown={walk}
    >
      {loading && !listed ? (
        <div aria-hidden className="space-y-3 px-2.5 py-2 motion-safe:animate-pulse">
          {[0, 1, 2].map((row) => (
            <div key={row} className="space-y-1.5">
              <div className="h-3 w-3/5 rounded-sm bg-muted" />
              <div className="h-2.5 w-2/5 rounded-sm bg-muted" />
            </div>
          ))}
        </div>
      ) : null}
      {!loading && (filter === "open" ? open === 0 : listed === 0) ? (
        <p role="status" className="px-2.5 py-2 text-xs text-muted-foreground">
          {filter === "open" ? gt`No open incidents.` : gt`Nothing in this phase.`}
        </p>
      ) : null}
      {phases.map((phase) => {
        const items = groups[phase];
        if (!items.length) return null;
        const collapsible = phase === "closed" && filter === "open";
        const collapsed = collapsible && !closedExpanded;
        const label =
          phase === "closed" ? (
            gt`Closed 24h`
          ) : (
            <span data-war-room-group-label="">{watchPhaseLabel(phase, m)}</span>
          );
        const heading = (
          <>
            <span className="truncate">{label}</span>
            <span className="font-mono tabular-nums">{items.length}</span>
          </>
        );
        return (
          <section key={phase} data-war-room-group={phase} className="mb-2 last:mb-0">
            <h2 className="text-2xs font-medium text-muted-foreground">
              {collapsible ? (
                <button
                  type="button"
                  aria-expanded={closedExpanded}
                  className={cn(
                    "flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2.5 hover:text-foreground",
                    focusRing,
                  )}
                  onClick={onToggleClosed}
                >
                  {heading}
                  <ChevronDownIcon
                    aria-hidden
                    className={cn(
                      "ms-auto size-3 transition-transform duration-150",
                      !closedExpanded && "-rotate-90",
                    )}
                  />
                </button>
              ) : (
                <span className="flex h-7 items-center gap-1.5 px-2.5">{heading}</span>
              )}
            </h2>
            {collapsed ? null : (
              <ul className="space-y-px">
                {items.map((item) => (
                  <RailRow
                    key={item.incident.generation}
                    item={item}
                    now={now}
                    selected={selected === item.incident.generation}
                    pinned={pinned}
                    onSelect={onSelect}
                  />
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </nav>
  );
}

/** One row of the workbench: a short label beside the evidence it names. */
function Section({ label, name, children }: { label: string; name: string; children: ReactNode }) {
  return (
    <section
      aria-label={label}
      data-war-room-section={name}
      className="grid gap-x-6 gap-y-1.5 border-t border-border py-4 @2xl/bench:grid-cols-[8.5rem_minmax(0,1fr)]"
    >
      <h3 className="text-xs/5 font-medium text-muted-foreground">{label}</h3>
      <div className="min-w-0 text-sm/5">{children}</div>
    </section>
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
    <div className="space-y-2">
      <label className="grid gap-1 text-xs text-secondary-label">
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

/**
 * The one loud block in the room, and only when a responder asked something
 * real: the question, then one click per answer. A raised hand with no
 * choices shows what was said and sends the reader to the chat.
 */
function DecisionCard({ item, onOpenChat }: { item: FocusItem; onOpenChat: () => void }) {
  const gt = useGT();
  const canOperate = useEnvironmentScope(item.environmentId, AuthOrchestrationOperateScope);
  const answer = useFocusAnswer(item, canOperate);
  const raisedHand = item.kind === "needs_human" || !item.options.length;
  const recommended = item.options.find((option) => option.recommended);
  const detail = raisedHand ? item.recommendation || item.title : item.recommendation;
  if (answer.state === "saved")
    return (
      <p
        role="status"
        className="flex items-center gap-2 rounded-lg border border-border bg-card px-4 py-3 text-sm text-secondary-label"
      >
        <CheckIcon aria-hidden className="size-3.5 text-success-foreground" />
        <T>Answer sent. The responder is continuing.</T>
      </p>
    );
  return (
    <section
      aria-label={gt`Decision needed`}
      data-war-room-decision=""
      className="space-y-3 rounded-lg border border-status-critical/50 bg-card px-4 py-3.5"
    >
      <header className="space-y-1">
        <p className="flex items-center gap-2 text-2xs font-semibold text-status-critical">
          <span aria-hidden className="size-1.5 rounded-full bg-status-critical" />
          {raisedHand ? <T>The responder is asking for you</T> : <T>Decision needed</T>}
        </p>
        {raisedHand ? null : (
          <h3 className="text-sm/5 font-semibold wrap-anywhere" dir="auto">
            {item.title}
          </h3>
        )}
        {detail && detail !== recommended?.label ? (
          <p
            className="max-w-[72ch] text-sm/5 whitespace-pre-line text-secondary-label wrap-anywhere"
            dir="auto"
          >
            {detail}
          </p>
        ) : null}
        {item.consequenceOfDelay && !raisedHand ? (
          <p className="max-w-[72ch] text-xs/5 text-muted-foreground wrap-anywhere">
            <span className="me-1.5 font-medium text-secondary-label">
              <T>If this waits</T>
            </span>
            <bdi>{item.consequenceOfDelay}</bdi>
          </p>
        ) : null}
      </header>
      {raisedHand ? (
        <Button size="sm" onClick={onOpenChat}>
          <MessageSquareIcon />
          <T>Answer in chat</T>
        </Button>
      ) : answer.choice ? (
        <ReasonForm
          label={gt`Reason for choosing ${{ choice: answer.choice.label }}`}
          confirmLabel={gt`Confirm`}
          answer={answer}
        />
      ) : (
        <ol className="space-y-1.5">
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
                  "flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-md border px-3 py-2 text-start text-sm/5 transition-colors duration-150 disabled:cursor-default disabled:opacity-60",
                  focusRing,
                  option.recommended
                    ? "border-primary bg-primary font-medium text-primary-foreground hover:bg-primary/90"
                    : "border-border hover:bg-accent",
                )}
                onClick={() => answer.choose(option)}
              >
                <span aria-hidden className="shrink-0 font-mono tabular-nums opacity-70">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere" dir="auto">
                  {option.label}
                </span>
                {option.recommended ? (
                  <span aria-hidden className="shrink-0 text-2xs/5 font-semibold">
                    <T>Recommended</T>
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ol>
      )}
      {!canOperate && !raisedHand ? (
        <p className="text-xs text-muted-foreground">
          <T>You have read-only access</T>
        </p>
      ) : null}
      {answer.error ? (
        <p role="alert" className="text-xs text-status-critical">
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
      <span role="status" className="text-xs text-muted-foreground">
        <T>Undo sent</T>
      </span>
    );
  return (
    <>
      {answer.choice ? (
        <div className="basis-full pt-1">
          <ReasonForm
            label={gt`Why is it safe to undo ${{ change: item.title }}?`}
            confirmLabel={gt`Confirm undo`}
            answer={answer}
          />
        </div>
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
        <p role="alert" className="basis-full text-xs text-status-critical">
          {answer.error}
        </p>
      ) : null}
    </>
  );
}

type Lever = CustomerWatchItem["incident"]["mitigations"][number];
const leverHolding = (lever: Lever) => lever.status === "applied" || lever.status === "verified";

function Levers({ item, now }: { item: CustomerWatchItem; now: string }) {
  const gt = useGT();
  const m = useMessages();
  const open = item.phase !== "closed";
  const labels: Record<Lever["status"], string> = {
    intent: gt`Applying`,
    applied: gt`Applied`,
    verified: gt`Verified`,
    unknown: gt`Undo pending`,
    reverted: gt`Reverted`,
    expired: gt`Expired`,
    failed: gt`Failed`,
  };
  // Levers still holding lead. What was tried and let go follows, dimmed.
  const levers = item.incident.mitigations.toSorted(
    (a, b) => Number(leverHolding(b)) - Number(leverHolding(a)),
  );
  return (
    <ul className="space-y-2">
      {levers.map((lever) => {
        const holding = open && leverHolding(lever);
        const expiry = holding ? focusCountdown(lever.expiresAt, now, m) : null;
        const undo = item.undos.find((action) => action.id === "mitigation:" + lever.id);
        return (
          <li
            key={lever.id}
            data-war-room-lever={lever.status}
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1",
              !holding && "text-muted-foreground",
            )}
          >
            <span className="min-w-0 font-mono text-xs wrap-anywhere">{lever.summary}</span>
            <span
              className={cn(
                "inline-flex h-5 shrink-0 items-center gap-1.5 rounded-sm border border-border px-1.5 text-2xs font-medium",
                holding ? "text-secondary-label" : "text-muted-foreground",
              )}
            >
              {holding ? <span aria-hidden className="size-1.5 rounded-full bg-success" /> : null}
              {holding || open ? labels[lever.status] : gt`No longer active`}
            </span>
            {expiry ? (
              <span
                className={cn(
                  "shrink-0 font-mono text-xs tabular-nums",
                  expiry.late ? "text-status-critical" : "text-muted-foreground",
                )}
              >
                {expiry.late ? gt`Expiry passed` : gt`Expires ${{ duration: expiry.text }}`}
              </span>
            ) : null}
            {undo ? <UndoControl key={undo.revision} item={undo} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

function Fix({ item, onOpenFix }: { item: CustomerWatchItem; onOpenFix: () => void }) {
  const m = useMessages();
  const { fix, hotpatch } = item.incident;
  const status = fix?.status ? watchFixStatusLabel(fix.status, m) : null;
  const pill =
    "inline-flex h-6 min-w-0 items-center gap-1.5 rounded-md border border-border px-2 text-xs font-medium";
  const label = fix ? (
    <>
      <PullRequestGlyph.pullRequest
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
      <span className="truncate">{fix.label}</span>
      {status ? (
        <span className="shrink-0 border-s border-border ps-1.5 text-success-foreground">
          {status}
        </span>
      ) : null}
    </>
  ) : null;
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-2">
      {fix?.url ? (
        <a
          href={fix.url}
          target="_blank"
          rel="noopener noreferrer"
          data-war-room-fix=""
          className={cn(pill, focusRing, "transition-colors duration-150 hover:bg-accent")}
        >
          {label}
          <ExternalLinkIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
        </a>
      ) : fix ? (
        <span data-war-room-fix="" className={pill}>
          {label}
        </span>
      ) : null}
      {hotpatch?.wave2TodoId ? (
        <Button variant="ghost-muted" size="xs" onClick={onOpenFix}>
          <WorkflowIcon />
          <T>Open fix in Factory</T>
        </Button>
      ) : null}
    </span>
  );
}

/**
 * One incident, in the order a responder needs it: what it is and how long
 * it has run, the decision owed if there is one, the impact, what holds it,
 * and what fixes it. A section with nothing to say is not drawn.
 */
export function WarRoomWorkbench({
  item,
  now,
  onBack,
}: {
  item: CustomerWatchItem;
  now: string;
  onBack: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const actions = useWatchActions(item);
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const { incident, phase, stale, decision, environmentId } = item;
  const line = watchBottomLine(item, now, m);
  const customers = incident.bottomLine?.customers.length || (incident.customerName ? 1 : 0);
  const jobs = incident.bottomLine?.affectedJobs ?? null;
  const merged = incident.mergedIncidents ?? [];
  const hasFix = !!incident.fix || !!incident.hotpatch?.wave2TodoId;
  const silencing = actions.busy === "silence_incident";
  const opening = actions.busy === "incident_chat";
  const kpis: (readonly [string, number, string | null])[] = [];
  if (customers > 0) kpis.push([gt`Affected customers`, customers, line.who]);
  if (jobs !== null) kpis.push([gt`Affected jobs`, jobs, null]);
  if (merged.length) kpis.push([gt`Merged duplicates`, merged.length, null]);
  return (
    <article
      aria-label={incident.title}
      data-war-room-workbench={incident.generation}
      data-war-room-phase={phase}
      data-watch={item.tone}
      className="@container/bench flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto max-w-3xl px-5 pt-5 pb-8 @2xl/bench:px-8 @2xl/bench:pt-7">
          <button
            type="button"
            className={cn(
              "mb-4 inline-flex h-6 cursor-pointer items-center gap-1.5 rounded-md text-xs text-secondary-label hover:text-foreground @3xl/war:hidden",
              focusRing,
            )}
            onClick={onBack}
          >
            <ArrowLeftIcon aria-hidden className="size-3.5" />
            <T>All incidents</T>
          </button>
          <header className="space-y-2.5 pb-5">
            <h2
              className="text-xl/7 font-semibold tracking-tight text-balance wrap-anywhere"
              dir="auto"
            >
              {incident.title}
            </h2>
            <p className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
              <StatusPill item={item} />
              <span className="font-mono text-xs text-secondary-label tabular-nums">
                {line.window}
                {line.ongoing ? (
                  <>
                    {" · "}
                    <OutageClock
                      since={watchStartedAt(incident)}
                      className="font-semibold text-status-critical"
                    />
                  </>
                ) : line.duration ? (
                  <span className="font-semibold text-foreground">
                    {" · "}
                    {line.duration}
                  </span>
                ) : null}
              </span>
              {phase === "active_fire" && !incident.mitigations.some(leverHolding) ? (
                <span className="text-xs text-muted-foreground">
                  <T>No lever applied yet</T>
                </span>
              ) : null}
              {stale ? (
                <span className="text-xs text-muted-foreground">
                  <T>Last known</T>
                </span>
              ) : null}
            </p>
          </header>
          {kpis.length ? (
            <dl className="flex border-t border-border">
              {kpis.map(([label, value, detail]) => (
                <div
                  key={label}
                  className="min-w-0 flex-1 border-s border-border px-4 py-3 first:border-s-0 first:ps-0"
                >
                  <dt className="text-2xs/4 text-muted-foreground">{label}</dt>
                  <dd className="mt-0.5 flex min-w-0 items-baseline gap-2">
                    <span className="font-mono text-lg/6 font-medium tabular-nums">{value}</span>
                    {detail ? (
                      <span className="line-clamp-2 text-xs/4 text-secondary-label wrap-anywhere">
                        {detail}
                      </span>
                    ) : null}
                  </dd>
                </div>
              ))}
            </dl>
          ) : null}
          {incident.decision ? (
            <Section label={gt`Decision needed`} name="decision">
              <div className="max-w-[72ch] space-y-2 wrap-anywhere" dir="auto">
                <p>{incident.decision.note}</p>
                {incident.decision.options.length ? (
                  <ol className="list-decimal space-y-1 ps-5">
                    {incident.decision.options.map((option) => (
                      <li key={option}>{option}</li>
                    ))}
                  </ol>
                ) : null}
              </div>
            </Section>
          ) : null}
          {decision ? (
            <div className="border-t border-border py-4">
              <DecisionCard key={decision.revision} item={decision} onOpenChat={actions.chat} />
            </div>
          ) : null}
          {incident.impact ? (
            <Section label={gt`Impact`} name="impact">
              <div className="max-w-[72ch]">
                <TaskMarkdown compact environmentId={environmentId} text={incident.impact} />
              </div>
            </Section>
          ) : null}
          {incident.mitigations.length ? (
            <Section label={gt`Containment`} name="containment">
              <Levers item={item} now={now} />
            </Section>
          ) : null}
          {incident.rootCause || hasFix ? (
            <Section label={gt`Root cause and fix`} name="root-cause">
              <div className="space-y-2.5">
                {incident.rootCause ? (
                  <p className="max-w-[72ch] wrap-anywhere" dir="auto">
                    {incident.rootCause}
                  </p>
                ) : null}
                {hasFix ? <Fix item={item} onOpenFix={actions.fix} /> : null}
              </div>
            </Section>
          ) : null}
          {merged.length ? (
            <Section label={gt`Merged duplicates`} name="merged">
              <ul className="space-y-1">
                {merged.map((child) => (
                  <li key={child.generation} className="flex min-w-0 items-baseline gap-3">
                    <span className="min-w-0 truncate" dir="auto">
                      {child.title}
                    </span>
                    <time
                      dateTime={child.startedAt}
                      className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums"
                    >
                      {focusTime(child.startedAt, true)}
                    </time>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
      </div>
      <footer
        data-war-room-actions=""
        className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-card px-5 py-2.5 @2xl/bench:px-8"
      >
        {/* A linked chat opens at once. Starting one is a remote call, so the button says so. */}
        <Button
          size="sm"
          disabled={actions.busy !== null || !actions.canChat}
          aria-busy={opening || undefined}
          onClick={actions.chat}
        >
          {opening ? <Spinner /> : <MessageSquareIcon />}
          {opening ? <T>Opening…</T> : <T>Open War Room chat</T>}
        </Button>
        {actions.silenced ? (
          <span
            role="status"
            className="inline-flex h-7 items-center gap-1.5 px-2 text-xs font-medium text-secondary-label"
          >
            <CheckIcon aria-hidden className="size-3.5 text-success-foreground" />
            <T>Alarm silenced</T>
          </span>
        ) : actions.canSilence ? (
          <Button
            variant="outline"
            size="sm"
            disabled={actions.busy !== null}
            aria-busy={silencing || undefined}
            onClick={actions.silence}
          >
            {silencing ? <Spinner /> : <BellOffIcon />}
            {silencing ? <T>Silencing…</T> : <T>Silence alarm</T>}
          </Button>
        ) : null}
        {actions.canDismiss ? (
          <div className="ms-auto flex flex-wrap items-center gap-2">
            {confirmDismiss ? (
              <>
                <Button variant="ghost-muted" size="sm" onClick={() => setConfirmDismiss(false)}>
                  <T>Cancel</T>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={actions.busy !== null}
                  onClick={actions.dismiss}
                >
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
    </article>
  );
}

/**
 * The quiet state. It only says "all clear" when a live pager vouches for it,
 * and it says how much of the detector fleet was watching.
 */
export function WarRoomAllClear({
  coverage,
  fresh,
  loading,
  closed,
  onInspectClosed,
}: {
  coverage: WatchHealth | null;
  fresh: boolean;
  loading: boolean;
  closed: number;
  onInspectClosed: () => void;
}) {
  const gt = useGT();
  const degraded = coverage?.degraded ?? [];
  const total = coverage?.total ?? 0;
  const healthy = Math.max(0, total - degraded.length);
  const names = degraded.map((name) => name.replaceAll("_", " ")).join(", ");
  const state = monitoringState(coverage, fresh);
  const Icon = state === "clear" ? ShieldCheckIcon : ShieldOffIcon;
  return (
    <div
      role="status"
      data-war-room-empty={state}
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 py-10 text-center"
    >
      <span
        className={cn(
          "flex size-11 items-center justify-center rounded-lg border bg-card",
          state === "clear"
            ? "border-success-foreground/35 text-success-foreground"
            : state === "blind"
              ? "border-status-critical/40 text-status-critical"
              : fresh
                ? "border-status-attention/40 text-status-attention"
                : "border-border text-muted-foreground",
        )}
      >
        <Icon aria-hidden className="size-5" />
      </span>
      <div className="space-y-1.5">
        <h2 className="text-base/6 font-semibold tracking-tight">
          {state === "clear" ? (
            <T>All clear. Zero active fires.</T>
          ) : state === "blind" ? (
            <T>Monitoring is blind</T>
          ) : state === "degraded" ? (
            <T>Monitoring is limited</T>
          ) : state === "offline" && loading ? (
            <T>Loading incidents</T>
          ) : (
            <T>Incident status is not verified</T>
          )}
        </h2>
        <p className="mx-auto max-w-[52ch] text-sm/5 text-secondary-label">
          {!fresh ? (
            loading ? (
              <T>Reading the pager.</T>
            ) : (
              <T>Connect to a live server to verify incident status.</T>
            )
          ) : degraded.length ? (
            gt`${{ healthy }} of ${{ total }} detectors are watching. Blind: ${{ names }}.`
          ) : total > 0 ? (
            gt`All ${{ total }} detectors are healthy and watching production.`
          ) : (
            <T>No open incidents reported by the pager.</T>
          )}
        </p>
      </div>
      {closed > 0 ? (
        <Button variant="outline" size="sm" onClick={onInspectClosed}>
          {gt`Inspect ${{ count: closed }} closed in the last 24h`}
        </Button>
      ) : null}
    </div>
  );
}
