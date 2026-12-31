// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { secondTick } from "@t3tools/client-runtime/clock";
import {
  alarmLabel,
  cleanEmergencyTitle,
  findIncidentByRef,
  fleetAllIncidents,
  fleetEmergencies,
  fleetIncidents,
  hasFactoryIncidentFeed,
  incidentAlarmTarget,
  incidentFixStageLabel,
  incidentIsCalm,
  incidentRoom,
  incidentStatusLabel,
  orderedTurns,
  latestWorkChat,
  type FleetIncident,
} from "@t3tools/client-runtime/state/factory-board";
import {
  focusCountdown,
  focusPriority,
  focusTime,
  taskPriorityTag,
} from "@t3tools/client-runtime/state/focus";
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
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type FactoryIncident,
  type FactoryIncidentFix,
  type FactoryTaskSnapshot,
  type FocusItem,
  type IncidentPhase,
} from "@t3tools/contracts/factory";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  CheckIcon,
  ChevronDownIcon,
  ExternalLinkIcon,
  HistoryIcon,
  MessageSquareIcon,
  PinIcon,
  PinOffIcon,
  RadarIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
  SirenIcon,
  TriangleAlertIcon,
  WorkflowIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { factoryTasksAtom } from "../../hooks/useFactoryRoster";
import { useFocusAnswer } from "../../hooks/useFocusAnswer";
import { useNowSecond } from "../../hooks/useNowSecond";
import { useWatchActions } from "../../hooks/useWatchActions";
import { cn } from "../../lib/utils";
import { focusEnvironment } from "../../state/focus";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { RunStateBadge, TurnProgressBar, TurnTimeline, TurnsBadge } from "../graph/astra/TaskRun";
import { TaskMarkdown } from "../graph/TaskMarkdown";
import { TaskPriorityPill } from "../graph/TaskPriorityPill";
import { useGraphCommands } from "../graph/useGraphCommands";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { IncidentFacts, useIncidentLinks } from "./IncidentParts";
import { factoryTaskSearch } from "./TurnPillBar";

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
  const title = cleanEmergencyTitle(incident.title);
  return (
    <li>
      <button
        type="button"
        data-war-room-row={incident.generation}
        data-war-room-phase={phase}
        data-watch={item.tone}
        aria-current={selected || undefined}
        aria-label={gt`${{ title }} · ${{ status }}`}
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
            {title}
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
  const title = cleanEmergencyTitle(incident.title);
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
      aria-label={title}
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
              {title}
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
                      {cleanEmergencyTitle(child.title)}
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

/**
 * A Factory emergency as the room lists it. A board snapshot carries every field and a
 * graph node any of them, so finished emergencies read from the graph fit here too.
 */
export type EmergencyTask = Pick<FactoryTaskSnapshot, "id" | "title"> &
  Partial<Omit<FactoryTaskSnapshot, "id" | "title" | "priority" | "revision">> & {
    readonly priority?: string | undefined;
  };
export interface EmergencyEntry {
  readonly environmentId: EnvironmentId;
  readonly task: EmergencyTask;
}
export type EmergencySection = "pinned" | "monitoring" | "resolved";

const alarmRank = { firing: 0, armed: 1, none: 2, acked: 2, cancelled: 2 };
const stateRank: Partial<Record<FactoryTaskSnapshot["state"], number>> = {
  waiting_human: 0,
  running: 1,
  waiting_release: 2,
  sleeping: 3,
};
const alarmAt = ({ alarmFireAt }: EmergencyTask) =>
  (alarmFireAt && Date.parse(alarmFireAt)) || Infinity;
const calmPhase = ({ emergencyPhase }: EmergencyTask) =>
  emergencyPhase === "contained" || emergencyPhase === "non_fire";

/** When an emergency last moved: its latest turn, or the moment it left the HUD. */
export function emergencySettledAt(task: EmergencyTask) {
  const last = orderedTurns(task).findLast((turn) => turn.endedAt ?? turn.startedAt);
  return last?.endedAt ?? last?.startedAt ?? task.emergencyDismissedAt ?? null;
}

/**
 * Every Factory emergency, sorted into where a person finds it: still on the HUD,
 * dismissed from it but not finished, or finished. `hud` is what the HUD shows, so the
 * first section always matches it. The loudest row leads each section.
 */
export function emergencyRoom(hud: readonly EmergencyEntry[], tasks: Iterable<EmergencyEntry>) {
  const onHud = new Set(hud.map(({ task }) => task.id));
  const all = new Map<string, EmergencyEntry>();
  for (const entry of tasks) {
    if (entry.task.isEmergency && entry.task.state !== "trashed") all.set(entry.task.id, entry);
  }
  for (const entry of hud) if (!all.has(entry.task.id)) all.set(entry.task.id, entry);
  const pinned: EmergencyEntry[] = [];
  const monitoring: EmergencyEntry[] = [];
  const resolved: EmergencyEntry[] = [];
  for (const entry of all.values()) {
    const section = onHud.has(entry.task.id)
      ? pinned
      : entry.task.state === "done"
        ? resolved
        : monitoring;
    section.push(entry);
  }
  pinned.sort(
    ({ task: a }, { task: b }) =>
      alarmRank[a.alarmState ?? "none"] - alarmRank[b.alarmState ?? "none"] ||
      Number(calmPhase(a)) - Number(calmPhase(b)) ||
      alarmAt(a) - alarmAt(b),
  );
  monitoring.sort(
    ({ task: a }, { task: b }) =>
      (stateRank[a.state ?? "ready"] ?? 4) - (stateRank[b.state ?? "ready"] ?? 4),
  );
  const settled = (entry: EmergencyEntry) => Date.parse(emergencySettledAt(entry.task) ?? "") || 0;
  resolved.sort((a, b) => settled(b) - settled(a));
  return { pinned, monitoring, resolved };
}

const chip =
  "inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full px-1.5 text-2xs leading-none font-medium whitespace-nowrap";
const quietChip = "bg-foreground/5 text-muted-foreground";

const alarmLook: Record<FactoryTaskSnapshot["alarmState"], readonly [LucideIcon, string] | null> = {
  none: null,
  armed: [BellIcon, "bg-warning/20 text-warning-foreground"],
  firing: [BellRingIcon, "bg-destructive text-white"],
  cancelled: [BellOffIcon, "bg-foreground/8 text-muted-foreground"],
  acked: [CheckIcon, "bg-foreground/8 text-muted-foreground"],
};

type Alarm = Pick<EmergencyTask, "alarmState" | "alarmFireAt">;

function AlarmCountdown({ task }: { task: Alarm }) {
  return <>{alarmLabel(task, useNowSecond())}</>;
}

/** The alarm in words. Only an armed alarm ticks, so only that one follows the clock. */
function AlarmChip({ task }: { task: Alarm }) {
  const state = task.alarmState ?? "none";
  const look = alarmLook[state];
  if (!look) return null;
  const [Icon, tone] = look;
  return (
    <span data-alarm-status={state} className={cn(chip, "font-semibold tabular-nums", tone)}>
      <Icon aria-hidden className="size-3 shrink-0" strokeWidth={2} />
      {state === "armed" ? <AlarmCountdown task={task} /> : alarmLabel(task, 0)}
    </span>
  );
}

const phaseLook: Record<
  NonNullable<FactoryTaskSnapshot["emergencyPhase"]>,
  readonly [label: string, tone: string]
> = {
  none: ["Active", "bg-destructive/12 text-destructive-foreground"],
  active_fire: ["Active", "bg-destructive/12 text-destructive-foreground"],
  contained: ["Contained", "bg-warning/15 text-warning-foreground"],
  non_fire: ["Non-fire", quietChip],
  resolved: ["Resolved", "bg-success/10 text-success-foreground"],
};

function PhasePill({ task }: { task: EmergencyTask }) {
  const phase = task.emergencyPhase ?? "none";
  const [label, tone] = phaseLook[phase];
  return (
    <span data-emergency-phase={phase} className={cn(chip, "font-semibold", tone)}>
      {label === "Active" ? (
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
      ) : null}
      {label}
    </span>
  );
}

function OutcomePill({ task }: { task: EmergencyTask }) {
  const outcome = task.doneOutcome;
  const words = outcome === "duplicate_of" ? "duplicate" : (outcome ?? "done");
  const label = words.replaceAll("_", " ");
  return (
    <span
      data-done-outcome={outcome ?? "done"}
      className={cn(
        chip,
        outcome === "error"
          ? "bg-destructive/10 text-destructive-foreground"
          : !outcome || outcome === "merged" || outcome === "completed"
            ? "bg-success/10 text-success-foreground"
            : quietChip,
      )}
    >
      {label[0]?.toUpperCase()}
      {label.slice(1)}
    </span>
  );
}

function rowLook(section: EmergencySection, calm: boolean, ringing: boolean, focused: boolean) {
  const pinned = section === "pinned";
  return cn(
    "relative overflow-hidden rounded-lg border bg-card",
    pinned && "ps-1 before:absolute before:inset-y-0 before:start-0 before:w-1",
    !pinned
      ? "border-border/70"
      : ringing
        ? "border-destructive bg-destructive/8 before:bg-destructive"
        : calm
          ? "border-warning/35 before:bg-warning"
          : "border-destructive/45 before:bg-destructive",
    focused && "ring-1 ring-ring",
  );
}

/** Chat, Factory and the HUD pin, the same on every row. */
function RowActions({
  title,
  section,
  canDismiss,
  onOpenChat,
  onOpenFactory,
  onSetDismissed,
}: {
  title: string;
  section: EmergencySection;
  canDismiss: boolean;
  /** Undefined before there is a chat to open. */
  onOpenChat: (() => void) | undefined;
  onOpenFactory: () => void;
  onSetDismissed: (dismissed: boolean) => void;
}) {
  const pinned = section === "pinned";
  const history = section === "resolved";
  return (
    <div
      data-emergency-actions=""
      className="flex shrink-0 flex-wrap items-center gap-1.5 @5xl/list:w-96 @5xl/list:flex-nowrap @5xl/list:justify-end"
    >
      <Button
        size="xs"
        variant={history ? "ghost" : "outline"}
        data-emergency-chat=""
        aria-label={`Open chat for ${title}`}
        disabled={!onOpenChat}
        onClick={onOpenChat}
      >
        <MessageSquareIcon />
        <span className="@max-lg/list:hidden">Open chat</span>
        <span className="@lg/list:hidden">Chat</span>
      </Button>
      <Button
        size="xs"
        variant="ghost"
        data-emergency-factory=""
        aria-label={`Open ${title} in Factory`}
        onClick={onOpenFactory}
      >
        <WorkflowIcon />
        <span className="@max-lg/list:hidden">Open in Factory</span>
        <span className="@lg/list:hidden">Factory</span>
      </Button>
      <Button
        size="xs"
        variant={pinned ? "ghost-muted" : history ? "ghost" : "outline"}
        data-emergency-pin={pinned ? "dismiss" : "pin"}
        aria-label={
          pinned ? `Dismiss ${title} from the Emergency HUD` : `Pin ${title} to the Emergency HUD`
        }
        disabled={!canDismiss}
        onClick={() => onSetDismissed(pinned)}
      >
        {pinned ? <PinOffIcon /> : <PinIcon />}
        {pinned ? "Dismiss from HUD" : "Pin to HUD"}
      </Button>
    </div>
  );
}

/**
 * One emergency, whichever section holds it: what it is, how loud it is, where its run
 * stands, and the three things a person does about it without opening a menu.
 */
export function EmergencyRow({
  entry,
  section,
  focused = false,
  canOperate,
  busy,
  onOpenChat,
  onOpenFactory,
  onSetDismissed,
}: {
  entry: EmergencyEntry;
  section: EmergencySection;
  /** The row a link into the room asked for. */
  focused?: boolean;
  canOperate: boolean;
  busy: boolean;
  onOpenChat: (ref: ScopedThreadRef) => void;
  onOpenFactory: () => void;
  /** True clears the task from the HUD. False returns it there. */
  onSetDismissed: (dismissed: boolean) => void;
}) {
  const { task, environmentId } = entry;
  const title = cleanEmergencyTitle(task.title);
  const [turnsOpen, setTurnsOpen] = useState(false);
  const history = section === "resolved";
  // The HUD keeps a finished emergency until a person dismisses it, so a pinned row can be done.
  const done = task.state === "done";
  const ringing = task.alarmState === "firing";
  const chat = latestWorkChat(task, environmentId);
  const turns = task.turns?.length ?? 0;
  // A summary can list fewer turns than the task took. The Factory has them all.
  const allTurns = turns > 0 && (task.turnsTotal ?? 0) <= turns;
  const settledAt = history ? emergencySettledAt(task) : null;
  const question = task.state === "waiting_human" ? task.humanQuestion?.trim() : "";
  const progress = (
    <TurnProgressBar
      task={task}
      compact
      className="w-full max-w-md @5xl/list:w-44 @5xl/list:shrink-0"
    />
  );
  return (
    <li>
      <article
        aria-label={title}
        data-emergency-row={task.id}
        data-emergency-section={section}
        data-alarm={task.alarmState ?? "none"}
        data-selected={focused || undefined}
        className={rowLook(section, calmPhase(task), ringing, focused)}
      >
        <div className="flex flex-col gap-3 px-4 py-3.5 @5xl/list:flex-row @5xl/list:items-center @5xl/list:gap-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <h3 className="min-w-0 text-sm/5 font-medium">
              <bdi className={cn("line-clamp-2 wrap-anywhere", history && "text-foreground/80")}>
                {title}
              </bdi>
            </h3>
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-2xs text-muted-foreground tabular-nums">
              {history ? null : (
                <TaskPriorityPill tag={taskPriorityTag(focusPriority(task.priority), false)} />
              )}
              {done ? <OutcomePill task={task} /> : <PhasePill task={task} />}
              <AlarmChip task={task} />
              {done ? null : <RunStateBadge task={task} />}
              <TurnsBadge task={task} />
              {settledAt ? <time dateTime={settledAt}>{focusTime(settledAt, true)}</time> : null}
            </p>
            {question ? (
              <bdi className="line-clamp-2 text-xs wrap-anywhere text-foreground/85">
                {question}
              </bdi>
            ) : null}
          </div>
          {turns > 0 ? (
            <button
              type="button"
              data-emergency-turns=""
              aria-expanded={allTurns ? turnsOpen : undefined}
              aria-label={allTurns ? `Turns for ${title}` : `Turns for ${title}. Open in Factory`}
              className={cn(
                "-m-1.5 cursor-pointer rounded-md p-1.5 text-start hover:bg-foreground/[.04]",
                focusRing,
              )}
              onClick={() => (allTurns ? setTurnsOpen(!turnsOpen) : onOpenFactory())}
            >
              {progress}
            </button>
          ) : (
            progress
          )}
          <RowActions
            title={title}
            section={section}
            canDismiss={canOperate && !busy}
            onOpenChat={chat ? () => onOpenChat(chat) : undefined}
            onOpenFactory={onOpenFactory}
            onSetDismissed={onSetDismissed}
          />
        </div>
        {turnsOpen && allTurns ? (
          <TurnTimeline
            task={task}
            environmentId={environmentId}
            onOpen={onOpenChat}
            className="mx-4 mb-3.5 max-w-lg border-s border-border ps-3"
          />
        ) : null}
      </article>
    </li>
  );
}

function LiveEmergencyRow(props: {
  entry: EmergencyEntry;
  section: EmergencySection;
  focused: boolean;
}) {
  const { environmentId, task } = props.entry;
  const router = useRouter();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { busy, dismissEmergency } = useGraphCommands(environmentId, !canOperate);
  return (
    <EmergencyRow
      {...props}
      canOperate={canOperate}
      busy={busy}
      onOpenChat={(ref) => void router.navigate({ to: "/$environmentId/$threadId", params: ref })}
      onOpenFactory={() =>
        void router.navigate({ to: "/graph", search: factoryTaskSearch(environmentId, task.id) })
      }
      onSetDismissed={(dismissed) => void dismissEmergency(task.id, dismissed)}
    />
  );
}

const incidentStatusTone: Record<FactoryIncident["status"], string> = {
  stalled: "bg-destructive/12 text-destructive-foreground",
  degraded: "bg-destructive/12 text-destructive-foreground",
  contained: "bg-warning/15 text-warning-foreground",
  recovered: "bg-success/10 text-success-foreground",
};

/** The repair Factory is pushing now: which one, how far along, and the way to its chat. */
function ActiveFix({ fix, onOpen }: { fix: FactoryIncidentFix; onOpen: () => void }) {
  const stage = incidentFixStageLabel(fix.stage);
  const number = fix.delivery?.prNumber;
  const title = cleanEmergencyTitle(fix.title);
  return (
    <button
      type="button"
      data-incident-fix={fix.stage}
      aria-label={`Fix: ${title}. ${stage}. Open it`}
      className={cn(
        "-m-1.5 flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-md p-1.5 text-start hover:bg-foreground/[.04] @5xl/list:w-56 @5xl/list:shrink-0",
        focusRing,
      )}
      onClick={onOpen}
    >
      <span className="flex max-w-full items-center gap-1.5 text-2xs text-muted-foreground tabular-nums">
        <WrenchIcon aria-hidden className="size-3 shrink-0" />
        <span>Fix</span>
        {number ? <span>#{number}</span> : null}
        <span
          className={cn(chip, fix.stage === "blocked" ? incidentStatusTone.stalled : quietChip)}
        >
          {stage}
        </span>
      </span>
      <bdi className="max-w-full truncate text-xs text-foreground/85">{title}</bdi>
    </button>
  );
}

/** One outage, with every fire Factory folded into it. An absorbed fire has no row of its own. */
function IncidentRow({
  entry,
  section,
  focused,
}: {
  entry: FleetIncident;
  section: EmergencySection;
  /** The row a link into the room asked for. */
  focused: boolean;
}) {
  const { environmentId, incident } = entry;
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const { busy, dismissEmergency } = useGraphCommands(environmentId, !canOperate);
  const { chat, fix, openChat, openFactory, openFix } = useIncidentLinks(entry);
  const { status, recoveredAt } = incident;
  const title = cleanEmergencyTitle(incident.title);
  const history = section === "resolved";
  return (
    <li>
      <article
        aria-label={title}
        data-incident-row={incident.id}
        data-emergency-section={section}
        data-alarm={incident.alarmState}
        data-selected={focused || undefined}
        className={rowLook(
          section,
          incidentIsCalm(incident),
          incident.alarmState === "firing",
          focused,
        )}
      >
        <div className="flex flex-col gap-3 px-4 py-3.5 @5xl/list:flex-row @5xl/list:items-center @5xl/list:gap-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <h3 className="min-w-0 text-sm/5 font-medium">
              <bdi className={cn("line-clamp-2 wrap-anywhere", history && "text-foreground/80")}>
                {title}
              </bdi>
            </h3>
            <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-2xs text-muted-foreground">
              <span
                data-incident-status={status}
                className={cn(chip, "font-semibold", incidentStatusTone[status])}
              >
                {incidentIsCalm(incident) ? null : (
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-current" />
                )}
                {incidentStatusLabel(status)}
              </span>
              <AlarmChip task={incidentAlarmTarget(incident)} />
              <IncidentFacts incident={incident} />
              {history && recoveredAt ? (
                <>
                  <span aria-hidden>·</span>
                  <time dateTime={recoveredAt} className="tabular-nums">
                    {focusTime(recoveredAt, true)}
                  </time>
                </>
              ) : null}
            </p>
          </div>
          {fix ? <ActiveFix fix={fix} onOpen={openFix} /> : null}
          <RowActions
            title={title}
            section={section}
            canDismiss={canOperate && !busy}
            onOpenChat={chat ? () => openChat(chat) : undefined}
            onOpenFactory={openFactory}
            onSetDismissed={(dismissed) => void dismissEmergency(incident.id, dismissed)}
          />
        </div>
      </article>
    </li>
  );
}

const sectionLook: Record<
  EmergencySection,
  { title: string; note: string; icon: LucideIcon; tone: string }
> = {
  pinned: {
    title: "Pinned to Emergency HUD",
    note: "On the alert HUD until dismissed",
    icon: SirenIcon,
    tone: "text-destructive-foreground",
  },
  monitoring: {
    title: "Ongoing",
    note: "Monitoring, off the HUD",
    icon: RadarIcon,
    tone: "text-info-foreground",
  },
  resolved: {
    title: "Resolved",
    note: "History",
    icon: HistoryIcon,
    tone: "text-muted-foreground",
  },
};

function EmergencyGroup({
  section,
  count,
  open,
  onToggle,
  children,
}: {
  section: EmergencySection;
  count: number;
  /** Only a section that folds takes these. */
  open?: boolean;
  onToggle?: () => void;
  children: ReactNode;
}) {
  const { title, note, icon: Icon, tone } = sectionLook[section];
  const heading = (
    <>
      <Icon aria-hidden className={cn("size-3.5 shrink-0", tone)} />
      <span className="truncate">{title}</span>
      <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
      <span className="truncate font-normal text-muted-foreground @max-lg/list:hidden">{note}</span>
    </>
  );
  const bar = "flex h-10 w-full min-w-0 items-center gap-2 px-1 text-xs font-semibold";
  return (
    <section data-emergency-group={section} aria-label={`${title}, ${note}`}>
      <h2 className="sticky top-0 z-1 border-b border-border/70 bg-background">
        {onToggle ? (
          <button
            type="button"
            aria-expanded={open}
            className={cn(bar, "cursor-pointer rounded-md hover:bg-foreground/[.03]", focusRing)}
            onClick={onToggle}
          >
            {heading}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "ms-auto size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                !open && "-rotate-90",
              )}
            />
          </button>
        ) : (
          <span className={bar}>{heading}</span>
        )}
      </h2>
      {(open ?? true) ? children : null}
    </section>
  );
}

/** The quiet state: nothing on the HUD. It says what is still being watched, if anything. */
function EmergencyAllClear({ monitoring, compact }: { monitoring: number; compact: boolean }) {
  const detail = monitoring
    ? `Nothing is pinned to the Emergency HUD. ${monitoring} ${monitoring === 1 ? "emergency is" : "emergencies are"} still being monitored below.`
    : "Nothing is pinned to the Emergency HUD and no emergency is running.";
  const icon = (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-lg border border-success-foreground/35 bg-card text-success-foreground",
        compact ? "size-8" : "size-11",
      )}
    >
      <ShieldCheckIcon aria-hidden className={compact ? "size-4" : "size-5"} />
    </span>
  );
  if (compact)
    return (
      <div
        role="status"
        data-emergency-empty=""
        className="my-3 flex min-w-0 items-center gap-3 rounded-lg border border-border/70 bg-card px-4 py-3"
      >
        {icon}
        <p className="min-w-0 text-sm/5">
          <span className="font-medium">All clear. No active emergencies.</span>
          <span className="block text-xs/5 text-muted-foreground">{detail}</span>
        </p>
      </div>
    );
  return (
    <div
      role="status"
      data-emergency-empty=""
      className="flex flex-col items-center gap-4 px-6 py-16 text-center"
    >
      {icon}
      <div className="space-y-1.5">
        <h2 className="text-base/6 font-semibold tracking-tight">
          All clear. No active emergencies.
        </h2>
        <p className="mx-auto max-w-[52ch] text-sm/5 text-secondary-label">{detail}</p>
      </div>
    </div>
  );
}

/** The three sections, drawn from rows the caller wires to its own actions. */
function EmergencyRoomView<Entry>({
  pinned,
  monitoring,
  resolved,
  live,
  focus,
  isFocused,
  renderRow,
}: Record<EmergencySection, readonly Entry[]> & {
  /** False while the board shown is the last one a server sent before it dropped. */
  live: boolean;
  /** The incident a link into the room asked for. */
  focus?: string | undefined;
  isFocused: (entry: Entry, focus: string) => boolean;
  renderRow: (entry: Entry, section: EmergencySection, focused: boolean) => ReactNode;
}) {
  const focused = (entry: Entry) => !!focus && isFocused(entry, focus);
  // A new link starts over, so one to a resolved incident always shows its row.
  const [history, setHistory] = useState<{ focus: string | undefined; open: boolean }>();
  const historyOpen = history && history.focus === focus ? history.open : resolved.some(focused);
  const viewport = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reveal the emergency a link into the room asked for.
  useLayoutEffect(() => {
    if (focus)
      viewport.current
        ?.querySelector<HTMLElement>("[data-selected]")
        ?.scrollIntoView({ block: "nearest" });
  }, [focus]);
  const rows = (section: EmergencySection, entries: readonly Entry[]) => (
    <ul className="space-y-2 py-3">
      {entries.map((entry) => renderRow(entry, section, focused(entry)))}
    </ul>
  );
  return (
    <div
      ref={viewport}
      role="region"
      aria-label="Emergency command center"
      data-emergency-room=""
      tabIndex={0}
      className="@container/list scrollbar-gutter-both min-h-0 min-w-0 flex-1 scroll-pt-12 overflow-y-auto overscroll-contain outline-none"
    >
      <div className="mx-auto max-w-6xl space-y-3 px-4 pt-1 pb-10 @lg/list:px-6">
        {live ? null : (
          <p role="status" className="pt-3 text-xs text-muted-foreground">
            Reconnecting to the Factory. This is the last known board.
          </p>
        )}
        {pinned.length || monitoring.length ? (
          <EmergencyGroup section="pinned" count={pinned.length}>
            {pinned.length ? (
              rows("pinned", pinned)
            ) : (
              <EmergencyAllClear compact monitoring={monitoring.length} />
            )}
          </EmergencyGroup>
        ) : (
          <EmergencyAllClear compact={false} monitoring={0} />
        )}
        {monitoring.length ? (
          <EmergencyGroup section="monitoring" count={monitoring.length}>
            {rows("monitoring", monitoring)}
          </EmergencyGroup>
        ) : null}
        {resolved.length ? (
          <EmergencyGroup
            section="resolved"
            count={resolved.length}
            open={historyOpen}
            onToggle={() => setHistory({ focus, open: !historyOpen })}
          >
            {rows("resolved", resolved)}
          </EmergencyGroup>
        ) : null}
      </div>
    </div>
  );
}

// Scope the request to the link and live feeds, so changing either drops a late answer.
const linkedIncidentAtom = Atom.family(
  ({ refs, environments }: { refs: readonly string[]; environments: readonly EnvironmentId[] }) =>
    Atom.make((get) =>
      Effect.gen(function* () {
        for (const id of refs) {
          for (const environmentId of environments) {
            const feed = yield* serverEnvironment.factoryGetIncident
              .run(get.registry, { environmentId, input: { id } })
              .pipe(Effect.orElseSucceed(() => null));
            const incident = feed?.incidents[0];
            if (feed && incident) return { environmentId, incident, serverTime: feed.serverTime };
          }
        }
        return undefined;
      }),
    ).pipe(Atom.setIdleTTL(0)),
);

function IncidentRoom({ refs }: { refs: readonly (string | undefined)[] }) {
  const servers = useAtomValue(focusEnvironment.servers);
  const all = fleetAllIncidents(servers);
  const local = refs.map((ref) => findIncidentByRef(all, ref)).find((entry) => !!entry);
  const environments = servers
    .filter(({ status, board }) => status === "live" && !!board?.incidentFeed)
    .map(({ environmentId }) => environmentId);
  const lookup = useAtomValue(
    linkedIncidentAtom({
      refs: local ? [] : refs.filter((ref): ref is string => !!ref),
      environments,
    }),
  );
  const owner = local ?? AsyncResult.getOrElse(lookup, () => undefined);
  const entries =
    owner && !local && !all.some(({ incident }) => incident.id === owner.incident.id)
      ? [...all, owner]
      : all;
  return (
    <EmergencyRoomView
      {...incidentRoom(fleetIncidents(servers), entries)}
      live={environments.length > 0}
      focus={owner?.incident.id}
      isFocused={({ incident }, focus) => incident.id === focus}
      renderRow={(entry, section, focused) => (
        <IncidentRow key={entry.incident.id} entry={entry} section={section} focused={focused} />
      )}
    />
  );
}

/** The room for a Factory that predates its own incident feed: one row per emergency task. */
function TaskEmergencyRoom({ focus }: { focus: string | undefined }) {
  const servers = useAtomValue(focusEnvironment.servers);
  const tasks = useAtomValue(factoryTasksAtom);
  return (
    <EmergencyRoomView
      {...emergencyRoom(fleetEmergencies(servers), tasks.byId.values())}
      live={servers.some(({ status, board }) => status === "live" && !!board?.board)}
      focus={focus}
      isFocused={({ task }, key) => task.incidentKey === key || task.id === key}
      renderRow={(entry, section, focused) => (
        <LiveEmergencyRow key={entry.task.id} entry={entry} section={section} focused={focused} />
      )}
    />
  );
}

/**
 * The room while the Factory is connected: every outage it knows, in the three places a
 * person looks for one. The incident rail and workbench stay for a server without it.
 */
export function EmergencyRoom({
  focus,
  focusTaskId,
}: {
  /** The incident a link into the room asked for, by key or by task. */
  focus?: string | undefined;
  /** The Factory task behind that incident, which finds the outage that absorbed it. */
  focusTaskId?: string | undefined;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  return hasFactoryIncidentFeed(servers) ? (
    <IncidentRoom refs={[focus, focusTaskId]} />
  ) : (
    <TaskEmergencyRoom focus={focus} />
  );
}
