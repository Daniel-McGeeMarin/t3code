import { useRouter } from "@tanstack/react-router";
import {
  incidentActiveFix,
  incidentAlertsLabel,
  incidentCommanderThread,
  incidentCustomersLabel,
  incidentDowntimeMs,
  incidentFixThread,
  type FleetIncident,
} from "@t3tools/client-runtime/state/factory-board";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { type FactoryIncident } from "@t3tools/contracts/factory";
import { Fragment } from "react";
import { useNowSecond } from "../../hooks/useNowSecond";
import { factoryTaskSearch } from "./TurnPillBar";
import { WAR_ROOM_PATH } from "./navigation";

function RunningDowntime({ incident }: { incident: FactoryIncident }) {
  return <>{watchClock(incidentDowntimeMs(incident, useNowSecond()))}</>;
}

/** How long, how many customers, how many alerts. Only an outage still running follows the clock. */
export function IncidentFacts({ incident }: { incident: FactoryIncident }) {
  const customers = incidentCustomersLabel(incident);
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
  const chat = incidentCommanderThread(incident, environmentId);
  const fix = incidentActiveFix(incident);
  const openFix = () => {
    if (!fix) return;
    const ref = incidentFixThread(fix, environmentId);
    // A fix still queued has no chat yet, so its task is the nearest thing to open.
    if (ref) openChat(ref);
    else openTask(fix.taskId);
  };
  const openFactory = () => openTask(incident.id);
  return { chat, fix, openChat, openFactory, openFix, openRoom };
}
