import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import {
  incidentActiveFix,
  incidentAffectedCustomersSummary,
  incidentAlertsLabel,
  incidentCustomersLabel,
  incidentDowntimeMs,
  incidentFixThread,
  incidentPrimaryChat,
  type EmergencyPhaseBadge,
  type FleetIncident,
} from "@t3tools/client-runtime/state/factory-board";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type FactoryIncident } from "@t3tools/contracts/factory";
import { UsersIcon } from "lucide-react";
import { Fragment } from "react";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import { focusEnvironment } from "../../state/focus";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { factoryTaskSearch } from "./TurnPillBar";
import { WAR_ROOM_PATH } from "./navigation";

export const alertChip =
  "inline-flex h-4.5 shrink-0 items-center gap-1 rounded-full px-1.5 text-2xs leading-none font-semibold whitespace-nowrap tabular-nums";

/** The border, tint and text of anything that stands for an emergency in this phase. */
export const emergencySurface: Record<EmergencyPhaseBadge["tone"], string> = {
  critical: "border-destructive/50 bg-destructive/10 text-destructive-foreground",
  hotfixing: "border-destructive/35 bg-warning/12 text-destructive-foreground",
  calm: "border-warning/40 bg-warning/8 text-warning-foreground",
  recovered: "border-success/35 bg-success/8 text-success-foreground",
};

const phasePill: Record<EmergencyPhaseBadge["tone"], readonly [pill: string, dot: string]> = {
  critical: ["bg-destructive/18 text-destructive-foreground", "bg-destructive"],
  hotfixing: ["bg-warning/25 text-destructive-foreground", "bg-warning"],
  calm: ["bg-warning/20 text-warning-foreground", "bg-warning"],
  recovered: ["bg-success/15 text-success-foreground", "bg-success"],
};

export function LivePhasePill({ badge }: { badge: EmergencyPhaseBadge }) {
  const [pill, dot] = phasePill[badge.tone];
  return (
    <span data-live-phase={badge.phase} className={cn(alertChip, pill)}>
      <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dot)} />
      {badge.label}
    </span>
  );
}

/** Who the outage hits, worst first. Two names and a count, with everyone in the tooltip. */
export function AffectedCustomers({ incident }: { incident: FactoryIncident }) {
  const summary = incidentAffectedCustomersSummary(incident);
  if (!summary) return null;
  const everyone = incidentAffectedCustomersSummary(incident, summary.total) ?? summary;
  return (
    <SharedTooltipTrigger
      label={everyone.label}
      render={
        <span
          data-affected-customers={summary.total}
          className="flex max-w-full min-w-0 items-center gap-1 text-xs font-medium text-foreground"
        />
      }
    >
      <UsersIcon aria-hidden className="size-3 shrink-0" />
      <bdi className="min-w-0 truncate">{summary.names.join(", ")}</bdi>
      {summary.overflow ? <span className="shrink-0 tabular-nums">+{summary.overflow}</span> : null}
    </SharedTooltipTrigger>
  );
}

function RunningDowntime({ incident }: { incident: FactoryIncident }) {
  return <>{watchClock(incidentDowntimeMs(incident, useNowSecond()))}</>;
}

/** How long, how many customers, how many alerts. Only an outage still running follows the clock. */
export function IncidentFacts({
  incident,
  customersNamed = false,
}: {
  incident: FactoryIncident;
  /** The names are already on screen, so a count would repeat them. */
  customersNamed?: boolean;
}) {
  const customers = customersNamed ? null : incidentCustomersLabel(incident);
  const alerts = incidentAlertsLabel(incident);
  return (
    <>
      <span data-incident-downtime="" className="whitespace-nowrap tabular-nums">
        Down{" "}
        {incident.recoveredAt === null ? (
          <RunningDowntime incident={incident} />
        ) : (
          watchClock(incidentDowntimeMs(incident, 0))
        )}
      </span>
      {[customers, alerts].map((fact) =>
        fact ? (
          <Fragment key={fact}>
            <span aria-hidden>·</span>
            <span className="whitespace-nowrap tabular-nums">{fact}</span>
          </Fragment>
        ) : null,
      )}
    </>
  );
}

/** Where an outage's card and row lead. `onLeave` runs before every navigation. */
export function useIncidentLinks({ environmentId, incident }: FleetIncident, onLeave?: () => void) {
  const router = useRouter();
  const servers = useAtomValue(focusEnvironment.servers);
  const openChat = (ref: ScopedThreadRef) => {
    onLeave?.();
    void router.navigate({ to: "/$environmentId/$threadId", params: ref });
  };
  const openTask = (taskId: string) => {
    onLeave?.();
    void router.navigate({ to: "/graph", search: factoryTaskSearch(environmentId, taskId) });
  };
  const openRoom = () => {
    onLeave?.();
    const { pathname, state } = router.state.location;
    const inRoom = pathname === WAR_ROOM_PATH;
    void router.navigate({
      to: WAR_ROOM_PATH,
      search: { incident: incident.id },
      replace: inRoom,
      state: inRoom ? true : { warRoomOrigin: state.__TSR_index },
    });
  };
  const chat = incidentPrimaryChat(incident, environmentId, servers);
  const fix = incidentActiveFix(incident);
  const openFix = () => {
    if (!fix) return;
    const ref = incidentFixThread(fix, environmentId);
    // A fix still queued has no chat yet, so its task is the nearest thing to open.
    if (ref) openChat(ref);
    else openTask(fix.taskId);
  };
  const openFactory = () => openTask(incident.id);
  return { chat, fix, openChat, openFactory, openFix, openRoom, openTask };
}
