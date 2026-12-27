import { secondTick } from "@t3tools/client-runtime/clock";
import {
  applyOptimisticIncidentOverlay,
  isIncidentControlSettled,
  type IncidentOptimisticOverlay,
  type PendingIncidentControl,
} from "@t3tools/client-runtime/state/incident-command";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { FactoryGraphAction, UnifiedIncident } from "@t3tools/contracts/factory";
import { useState } from "react";
import { useGraphCommands } from "../components/graph/useGraphCommands";
import { serverNow, type IncidentClock } from "../components/watch/incidentLook";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "../state/session";

const SNOOZE_MINUTES = 15;

/**
 * The incident's alarm and HUD controls. A press shows at once and holds until the server
 * reports a change, so a poll already in flight cannot flash the old state. A rejected
 * press returns to what the server last said.
 */
export function useIncidentControls(
  environmentId: EnvironmentId,
  incident: UnifiedIncident,
  clock: IncidentClock,
  stale = false,
) {
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const readOnly = useEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope);
  const { busy, submit } = useGraphCommands(environmentId, !canOperate || stale);
  const [alarm, setAlarm] = useState<PendingIncidentControl | null>(null);
  const [hud, setHud] = useState<PendingIncidentControl | null>(null);
  const reportedAlarm = `${incident.alarmState} ${incident.ringAt} ${incident.status}`;
  const reportedHud = String(incident.emergencyDismissedAt);
  if (alarm && isIncidentControlSettled(alarm, reportedAlarm, clock.fetchedAtMs)) setAlarm(null);
  if (hud && isIncidentControlSettled(hud, reportedHud, clock.fetchedAtMs)) setHud(null);

  const press = async (
    set: typeof setAlarm,
    before: string,
    change: Omit<IncidentOptimisticOverlay, "appliedAtMs">,
    action: FactoryGraphAction,
  ) => {
    if (stale) return;
    set({
      overlay: { ...change, appliedAtMs: secondTick.getSnapshot() },
      before,
      acceptedAtMs: null,
    });
    const accepted = (await submit(action)) !== null;
    const acceptedAtMs = secondTick.getSnapshot();
    set((pending) => (accepted && pending ? { ...pending, acceptedAtMs } : null));
  };
  const target = {
    environmentId,
    taskId: incident.id,
    expectedGeneration: incident.generation,
  };
  return {
    incident: applyOptimisticIncidentOverlay(
      applyOptimisticIncidentOverlay(incident, alarm?.overlay),
      hud?.overlay,
    ),
    canOperate: canOperate && !stale,
    readOnly,
    busy,
    containAndSilence: () => {
      const nowIso = new Date(serverNow(clock, secondTick.getSnapshot())).toISOString();
      return press(
        setAlarm,
        reportedAlarm,
        {
          alarmState: "cancelled",
          ringAt: null,
          status: "contained",
          containedAt: incident.containedAt ?? nowIso,
        },
        {
          ...target,
          action: "alarm_action",
          alarmAction: "cancel",
          reason: "Contained and silenced from Incident Command",
        },
      );
    },
    snooze: () => {
      const ringAtMs = serverNow(clock, secondTick.getSnapshot()) + SNOOZE_MINUTES * 60_000;
      return press(
        setAlarm,
        reportedAlarm,
        { alarmState: "armed", ringAt: new Date(ringAtMs).toISOString() },
        {
          ...target,
          action: "alarm_action",
          alarmAction: "snooze",
          minutes: SNOOZE_MINUTES,
          reason: "Snoozed 15m from Incident Command",
        },
      );
    },
    setDismissed: (dismissed: boolean) =>
      press(
        setHud,
        reportedHud,
        {
          emergencyDismissedAt: dismissed
            ? new Date(serverNow(clock, secondTick.getSnapshot())).toISOString()
            : null,
        },
        { ...target, action: "dismiss_emergency", dismissed },
      ),
  };
}
