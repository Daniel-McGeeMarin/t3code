// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import {
  alarmLabel,
  cleanEmergencyTitle,
  incidentHeaderChatButtons,
} from "@t3tools/client-runtime/state/factory-board";
import {
  formatIncidentClock,
  formatIncidentTimePt,
  incidentStageLabel,
  incidentStatusLabel,
  productionOverviewState,
  resolveUnifiedIncidentSelection,
  selectUnifiedIncidents,
  unifiedIncidentLookupId,
  type LocatedUnifiedIncident,
} from "@t3tools/client-runtime/state/incident-command";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProductionHealthSnapshot, UnifiedIncident } from "@t3tools/contracts/factory";
import {
  BellIcon,
  BellOffIcon,
  BellRingIcon,
  ChevronDownIcon,
  Clock3Icon,
  MessageSquareIcon,
  PinIcon,
  PinOffIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { useIncidentControls } from "../../hooks/useIncidentControls";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import { focusEnvironment } from "../../state/focus";
import {
  incidentLookupFeedsAtom,
  recentIncidentFeedsAtom,
  type IncidentFeed,
} from "../../state/incidentFeeds";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { AffectedCustomersTable } from "./AffectedCustomersTable";
import { IncidentCoordinationGraph } from "./IncidentCoordinationGraph";
import {
  downtimeAt,
  IncidentPill,
  incidentStatusTone,
  IncidentStatusPill,
  incidentTheme,
  plural,
  serverNow,
  ToneDot,
  toneText,
  type IncidentClock,
} from "./incidentLook";
import { ProductionVitalsStrip } from "./ProductionVitalsStrip";
import { EmergencyRoom } from "./WarRoom";

const isActive = ({ incident }: LocatedUnifiedIncident) => incident.status !== "recovered";

const focusRing =
  "outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset";

function clockOf(
  feeds: readonly IncidentFeed[],
  answer: { readonly production: ProductionHealthSnapshot; readonly serverTime: string },
): IncidentClock {
  const source = feeds.find(({ feed }) => feed.production === answer.production);
  return {
    serverTime: answer.serverTime,
    fetchedAtMs: source?.fetchedAtMs ?? Date.parse(answer.serverTime),
  };
}

function RunningDowntime({ incident, clock }: { incident: UnifiedIncident; clock: IncidentClock }) {
  return <>{formatIncidentClock(downtimeAt(incident, clock, useNowSecond()).totalSeconds)}</>;
}

/** Ticks while the incident is open. A recovered one shows its final duration without a timer. */
function Downtime({ incident, clock }: { incident: UnifiedIncident; clock: IncidentClock }) {
  const { ongoing, totalSeconds } = downtimeAt(incident, clock, clock.fetchedAtMs);
  return ongoing ? (
    <RunningDowntime incident={incident} clock={clock} />
  ) : (
    <>{formatIncidentClock(totalSeconds)}</>
  );
}

function Readout({
  id,
  label,
  large = false,
  children,
}: {
  id: string;
  label: string;
  large?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col-reverse justify-end gap-0.5">
      <dt className="text-xs text-secondary-label">{label}</dt>
      <dd
        data-incident-clock={id}
        className={cn(
          "font-mono tabular-nums",
          large ? "text-2xl/8 font-semibold" : "text-base/8 font-medium",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

function IncidentReadouts({
  incident,
  clock,
}: {
  incident: UnifiedIncident;
  clock: IncidentClock;
}) {
  const { timeToContainSeconds, timeToRecoverSeconds } = downtimeAt(
    incident,
    clock,
    clock.fetchedAtMs,
  );
  const pending = <span className="font-sans text-sm text-secondary-label">Pending</span>;
  return (
    <dl className="flex shrink-0 flex-wrap gap-x-7 gap-y-2">
      <Readout id="downtime" label="Total downtime" large>
        <span role="timer" className={toneText[incidentStatusTone[incident.status]]}>
          <Downtime incident={incident} clock={clock} />
        </span>
      </Readout>
      <Readout id="contain" label="Time to contain">
        {timeToContainSeconds === null ? pending : formatIncidentClock(timeToContainSeconds)}
      </Readout>
      <Readout id="recover" label="Time to recover">
        {timeToRecoverSeconds === null ? pending : formatIncidentClock(timeToRecoverSeconds)}
      </Readout>
    </dl>
  );
}

function AlarmCountdown({ ringAt, clock }: { ringAt: string | null; clock: IncidentClock }) {
  const now = serverNow(clock, useNowSecond());
  return <>{alarmLabel({ alarmState: "armed", alarmFireAt: ringAt }, now)}</>;
}

function AlarmPill({ incident, clock }: { incident: UnifiedIncident; clock: IncidentClock }) {
  const { alarmState, ringAt } = incident;
  if (alarmState === "none") return null;
  const Icon =
    alarmState === "firing" ? BellRingIcon : alarmState === "armed" ? BellIcon : BellOffIcon;
  return (
    <IncidentPill
      data-incident-alarm={alarmState}
      tone={alarmState === "firing" ? "critical" : alarmState === "armed" ? "attention" : "neutral"}
      className="tabular-nums"
    >
      <Icon aria-hidden className="size-3" />
      {alarmState === "armed" ? (
        <AlarmCountdown ringAt={ringAt} clock={clock} />
      ) : alarmState === "cancelled" ? (
        "Alarm silenced"
      ) : (
        alarmLabel({ alarmState, alarmFireAt: ringAt }, 0)
      )}
    </IncidentPill>
  );
}

const bannerTone = {
  critical: "border-status-critical/40",
  attention: "border-status-attention/40",
  live: "border-(--incident-live)/40",
  neutral: "border-(--incident-line)",
};

/** One incident: how bad it is, how production is doing, who is fixing it and who it hit. */
function IncidentCommand({
  located,
  clock,
  onOpenChat,
}: {
  located: LocatedUnifiedIncident;
  clock: IncidentClock;
  onOpenChat: (ref: ScopedThreadRef) => void;
}) {
  const { environmentId, production, stale } = located;
  const [confirmContain, setConfirmContain] = useState(false);
  const { incident, canOperate, readOnly, busy, containAndSilence, snooze, setDismissed } =
    useIncidentControls(environmentId, located.incident, clock, stale);
  const servers = useAtomValue(focusEnvironment.servers);
  const nowMs = Date.parse(clock.serverTime);
  const { primary, secondary } = incidentHeaderChatButtons(incident, environmentId, servers);
  const alarmOpen =
    incident.status !== "recovered" &&
    (incident.alarmState === "firing" || incident.alarmState === "armed");
  const onHud = incident.emergencyDismissedAt === null;
  const locked = busy || !canOperate;
  const title = cleanEmergencyTitle(incident.title);
  return (
    <article aria-label={title} data-unified-incident={incident.id} className="min-w-0 space-y-6">
      <div className="space-y-3">
        <header
          className={cn(
            "rounded-lg border bg-(--incident-panel)",
            bannerTone[incidentStatusTone[incident.status]],
          )}
        >
          <div className="flex flex-col gap-4 px-4 pt-4 pb-3.5 @4xl/incident:flex-row @4xl/incident:justify-between @4xl/incident:gap-8">
            <div className="min-w-0 space-y-2">
              <div className="flex min-w-0 items-start gap-2.5">
                <span role="status" className="flex h-6 shrink-0 items-center">
                  <IncidentStatusPill status={incident.status} />
                </span>
                <h2 dir="auto" className="min-w-0 text-base/6 font-semibold wrap-anywhere">
                  {title}
                </h2>
              </div>
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-secondary-label">
                {incident.platform ? <IncidentPill>Platform</IncidentPill> : null}
                {incident.regions.map((region) => (
                  <IncidentPill key={region} data-incident-region={region} className="font-mono">
                    {region}
                  </IncidentPill>
                ))}
                <IncidentPill className="tabular-nums">
                  {plural(incident.alertCount, "alert")} unified
                </IncidentPill>
                <AlarmPill incident={incident} clock={clock} />
                <span className="ms-1">
                  {incidentStageLabel(incident.stage)}, started{" "}
                  <time dateTime={incident.startedAt} className="font-mono tabular-nums">
                    {formatIncidentTimePt(incident.startedAt, nowMs)}
                  </time>
                </span>
              </div>
            </div>
            <IncidentReadouts incident={incident} clock={clock} />
          </div>
          <div
            role="group"
            aria-label="Incident controls"
            className="flex flex-wrap items-center gap-2 border-t border-(--incident-line) px-4 py-3"
          >
            <Button
              size="sm"
              disabled={!primary}
              onClick={() => primary && onOpenChat(primary.ref)}
            >
              <MessageSquareIcon />
              {primary?.label ?? "Open Lead Chat"}
            </Button>
            {secondary ? (
              <Button size="sm" variant="outline" onClick={() => onOpenChat(secondary.ref)}>
                <MessageSquareIcon />
                {secondary.label}
              </Button>
            ) : null}
            {alarmOpen ? (
              <>
                <Button size="sm" variant="outline" disabled={locked} onClick={() => void snooze()}>
                  <Clock3Icon />
                  Snooze 15m
                </Button>
                {confirmContain ? (
                  <>
                    <Button
                      size="sm"
                      variant="warning-outline"
                      disabled={locked}
                      onClick={() => {
                        setConfirmContain(false);
                        void containAndSilence();
                      }}
                    >
                      <BellOffIcon />
                      Confirm contain &amp; silence
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost-muted"
                      disabled={busy}
                      onClick={() => setConfirmContain(false)}
                    >
                      Cancel
                    </Button>
                    <span className="text-xs text-secondary-label">
                      Cancelling the alarm marks this outage contained.
                    </span>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    onClick={() => setConfirmContain(true)}
                  >
                    <BellOffIcon />
                    Contain &amp; silence
                  </Button>
                )}
              </>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              disabled={locked}
              onClick={() => void setDismissed(onHud)}
            >
              {onHud ? <PinOffIcon /> : <PinIcon />}
              {onHud ? "Dismiss from HUD" : "Pin to HUD"}
            </Button>
            {stale ? (
              <span className="text-xs text-status-attention">
                Controls paused while reconnecting.
              </span>
            ) : readOnly ? (
              <span className="text-xs text-secondary-label">This session is read-only.</span>
            ) : null}
          </div>
        </header>
        <ProductionVitalsStrip production={production} clock={clock} />
      </div>
      <IncidentCoordinationGraph
        incident={incident}
        environmentId={environmentId}
        nowMs={nowMs}
        onOpenChat={onOpenChat}
      />
      <AffectedCustomersTable customers={incident.affectedCustomers} nowMs={nowMs} />
    </article>
  );
}

function IncidentList({
  items,
  feeds,
  selected,
  onSelect,
}: {
  items: readonly LocatedUnifiedIncident[];
  feeds: readonly IncidentFeed[];
  selected?: string | undefined;
  onSelect: (incidentId: string) => void;
}) {
  return (
    <ul className="divide-y divide-(--incident-line) border-y border-(--incident-line)">
      {items.map((item) => {
        const { incident } = item;
        const customers = incident.affectedCustomers.length;
        return (
          <li key={incident.id}>
            <button
              type="button"
              data-incident-row={incident.id}
              aria-current={incident.id === selected || undefined}
              className={cn(
                "flex w-full min-w-0 cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 rounded-sm px-2 py-2.5 text-start text-xs hover:bg-foreground/4 aria-[current]:bg-foreground/6",
                focusRing,
              )}
              onClick={() => onSelect(incident.id)}
            >
              <span className="flex w-28 shrink-0">
                <IncidentStatusPill status={incident.status} />
              </span>
              <span dir="auto" className="min-w-40 flex-1 truncate text-sm font-medium">
                {cleanEmergencyTitle(incident.title)}
              </span>
              <span className="flex shrink-0 items-center gap-4 text-secondary-label tabular-nums">
                {customers ? <span>{plural(customers, "customer")}</span> : null}
                <span>{plural(incident.alertCount, "alert")}</span>
                <span className="font-mono">
                  {formatIncidentTimePt(incident.startedAt, Date.parse(item.serverTime))}
                </span>
                <span className="w-16 text-end font-mono text-foreground">
                  <Downtime incident={incident} clock={clockOf(feeds, item)} />
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** Every incident one press away from the one on screen. The full list opens in place. */
function IncidentSwitcher(props: {
  items: readonly LocatedUnifiedIncident[];
  feeds: readonly IncidentFeed[];
  selected: string;
  onSelect: (incidentId: string) => void;
}) {
  const { items, feeds, selected, onSelect } = props;
  const [listed, setListed] = useState(false);
  const select = (incidentId: string) => {
    setListed(false);
    onSelect(incidentId);
  };
  return (
    <nav aria-label="Incidents" className="space-y-2">
      <div className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          aria-expanded={listed}
          className={cn(
            "flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium hover:bg-foreground/6",
            focusRing,
          )}
          onClick={() => setListed(!listed)}
        >
          All incidents ({items.length})
          <ChevronDownIcon
            aria-hidden
            className={cn("size-3.5 text-muted-foreground", listed && "rotate-180")}
          />
        </button>
        <ul className="flex min-w-0 flex-1 gap-1 overflow-x-auto">
          {items.map(({ incident }) => (
            <li key={incident.id} className="shrink-0">
              <button
                type="button"
                data-incident-tab={incident.id}
                aria-current={incident.id === selected || undefined}
                aria-label={`${cleanEmergencyTitle(incident.title)}, ${incidentStatusLabel(incident.status).toLowerCase()}`}
                className={cn(
                  "flex h-7 max-w-56 cursor-pointer items-center gap-1.5 rounded-md border px-2 text-xs",
                  focusRing,
                  incident.id === selected
                    ? "border-(--incident-line) bg-(--incident-well) font-medium"
                    : "border-transparent text-secondary-label hover:bg-foreground/6 hover:text-foreground",
                )}
                onClick={() => select(incident.id)}
              >
                <ToneDot tone={incidentStatusTone[incident.status]} />
                <span dir="auto" className="truncate">
                  {cleanEmergencyTitle(incident.title)}
                </span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      {listed ? (
        <IncidentList items={items} feeds={feeds} selected={selected} onSelect={select} />
      ) : null}
    </nav>
  );
}

function Overview({
  items,
  feeds,
  uncoveredCount,
  missing,
  onSelect,
}: {
  items: readonly LocatedUnifiedIncident[];
  feeds: readonly IncidentFeed[];
  uncoveredCount: number;
  /** A link asked for an incident no Factory knows. */
  missing: boolean;
  onSelect: (incidentId: string) => void;
}) {
  const { health, verified, clear } = productionOverviewState(feeds, uncoveredCount);
  const open = items.filter(isActive);
  const status = health?.production.status ?? "unknown";
  const Icon = clear ? ShieldCheckIcon : TriangleAlertIcon;
  return (
    <div className="space-y-6">
      {missing ? (
        <p role="status" className="text-sm text-secondary-label">
          This incident is no longer available. It may have been closed or removed.
        </p>
      ) : null}
      {health ? (
        <ProductionVitalsStrip production={health.production} clock={clockOf(feeds, health)} />
      ) : null}
      {open.length ? null : (
        <div role="status" data-incident-clear={clear} className="flex items-center gap-3 py-4">
          <Icon
            aria-hidden
            className={cn("size-6 shrink-0", toneText[clear ? "live" : "attention"])}
          />
          <div className="min-w-0">
            <h2 className="text-base/6 font-semibold">
              {clear ? "All clear. Production is healthy." : "No active incidents."}
            </h2>
            {clear ? null : (
              <p className="text-sm/5 text-secondary-label">
                {!verified || status === "unknown"
                  ? "Production status is not verified. This is the last known report."
                  : `Production still reports ${status}. No incident is open for it yet.`}
              </p>
            )}
          </div>
        </div>
      )}
      {items.length ? (
        <section aria-label="Recent incidents" className="space-y-2">
          <h3 className="flex items-baseline gap-2 text-sm font-semibold">
            {open.length ? "Incidents" : "Last 24 hours"}
            <span className="font-mono text-xs font-normal text-secondary-label tabular-nums">
              {items.length}
            </span>
          </h3>
          <IncidentList items={items} feeds={feeds} onSelect={onSelect} />
        </section>
      ) : null}
    </div>
  );
}

function LoadingIncidents() {
  return (
    <div role="status" aria-label="Loading incidents" className="space-y-3">
      <Skeleton shape="card" className="h-32 w-full" />
      <Skeleton shape="card" className="h-22 w-full" />
      <Skeleton shape="card" className="h-56 w-full" />
    </div>
  );
}

/**
 * The War Room while a Factory is connected. It shows the incident a link asked for, else
 * the loudest open one, else production's health and the last day. A Factory without
 * unified incidents keeps the emergency room.
 */
export function UnifiedIncidentCommandPage({
  requested,
  alias,
  onSelect,
}: {
  /** The incident, task or chat task a link asked for. */
  requested?: string | undefined;
  /** The pager's own id for the same incident, when the link carried a pager generation. */
  alias?: string | undefined;
  onSelect: (incidentId: string) => void;
}) {
  const router = useRouter();
  const recent = useAtomValue(recentIncidentFeedsAtom);
  const listed = selectUnifiedIncidents(recent.feeds);
  const request = { items: listed, requestedId: requested, aliasId: alias };
  const lookup = useAtomValue(
    incidentLookupFeedsAtom(
      !recent.loading && recent.feeds.length ? unifiedIncidentLookupId(request) : null,
    ),
  );
  const {
    selected: shown,
    missing,
    hasUncoveredGap,
  } = resolveUnifiedIncidentSelection({
    ...request,
    lookupItems: selectUnifiedIncidents(lookup.feeds),
    loading: recent.loading || lookup.loading,
    uncovered: !recent.feeds.length || recent.unavailable,
  });
  const feeds = [...recent.feeds, ...lookup.feeds];
  const loading =
    !shown && (requested || !recent.feeds.length ? recent.loading || lookup.loading : false);

  // Without a feed, or with one server still missing from it, only the emergency room is complete.
  if (!loading && hasUncoveredGap) return <EmergencyRoom focus={alias ?? requested} />;

  const items =
    shown && !listed.some(({ incident }) => incident.id === shown.incident.id)
      ? [shown, ...listed]
      : listed;
  const stale = shown ? shown.stale : feeds.some(({ status }) => status !== "live");
  return (
    <div
      role="region"
      aria-label="Incident command"
      data-incident-command=""
      tabIndex={0}
      className={cn(
        incidentTheme,
        "@container/incident scrollbar-gutter-both min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain bg-(--incident-ground) outline-none",
      )}
    >
      <div className="mx-auto max-w-6xl space-y-4 px-4 pt-3 pb-12 @3xl/incident:px-6">
        {loading ? (
          <LoadingIncidents />
        ) : (
          <>
            {stale ? (
              <p role="status" className="text-xs text-status-attention">
                Reconnecting to the Factory. This is the last known state.
              </p>
            ) : null}
            {shown ? (
              <>
                {items.length > 1 ? (
                  <IncidentSwitcher
                    items={items}
                    feeds={feeds}
                    selected={shown.incident.id}
                    onSelect={onSelect}
                  />
                ) : null}
                <IncidentCommand
                  key={`${shown.environmentId}:${shown.incident.id}:${shown.incident.generation}`}
                  located={shown}
                  clock={clockOf(feeds, shown)}
                  onOpenChat={(ref) =>
                    void router.navigate({ to: "/$environmentId/$threadId", params: ref })
                  }
                />
              </>
            ) : (
              <Overview
                items={listed}
                feeds={recent.feeds}
                uncoveredCount={(recent.unavailable ? 1 : 0) + (recent.loading ? 1 : 0)}
                missing={missing}
                onSelect={onSelect}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
