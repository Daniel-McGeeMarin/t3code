import {
  findIncidentByRef,
  incidentRoom,
  type FleetIncident,
} from "@t3tools/client-runtime/state/factory-board";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type FactoryIncident, type FactoryIncidentChat } from "@t3tools/contracts/factory";
import { expect, it } from "vite-plus/test";

import { emergencyRoom, type EmergencyEntry, type EmergencyTask } from "./WarRoom";

const environmentId = EnvironmentId.make("machine");
const entry = (id: string, patch: Partial<EmergencyTask> = {}): EmergencyEntry => ({
  environmentId,
  task: { id, title: id, isEmergency: true, state: "running", ...patch },
});
const ids = (entries: readonly EmergencyEntry[]) => entries.map(({ task }) => task.id);

it("keeps every Factory emergency in the room: on the HUD, monitored off it, or in history", () => {
  const dismissed = "2026-12-14T15:00:00Z";
  // The HUD keeps a finished emergency until a person dismisses it, so the room does too.
  const finishedOnHud = entry("finished-on-hud", { state: "done" });
  const contained = entry("contained", { emergencyPhase: "contained" });
  const armed = entry("armed", { alarmState: "armed", alarmFireAt: "2026-12-14T16:05:00Z" });
  // Only the board's emergency list names this one.
  const ringing = entry("ringing", { alarmState: "firing" });
  const room = emergencyRoom(
    [contained, finishedOnHud, armed, ringing],
    [
      contained,
      finishedOnHud,
      armed,
      entry("sleeping", { state: "sleeping", emergencyDismissedAt: dismissed }),
      entry("asking", { state: "waiting_human", emergencyDismissedAt: dismissed }),
      entry("older", { state: "done", emergencyDismissedAt: "2026-12-13T10:00:00Z" }),
      entry("newer", { state: "done", emergencyDismissedAt: "2026-12-14T10:00:00Z" }),
      entry("trashed", { state: "trashed" }),
      entry("routine", { isEmergency: false }),
    ],
  );
  expect(ids(room.pinned)).toEqual(["ringing", "armed", "finished-on-hud", "contained"]);
  expect(ids(room.monitoring)).toEqual(["asking", "sleeping"]);
  expect(ids(room.resolved)).toEqual(["newer", "older"]);
});

it("gives an outage one row, and sends a link to a fire it absorbed to that row", () => {
  const at = "2026-12-14T15:00:00Z";
  const chat = (taskId: string): FactoryIncidentChat => ({
    taskId,
    title: taskId,
    state: "running",
    active: true,
    model: null,
    startedAt: at,
    endedAt: null,
  });
  const outage = (
    id: string,
    patch: Partial<FactoryIncident> = {},
    absorbed: readonly string[] = [],
  ): FleetIncident => ({
    environmentId,
    serverTime: at,
    incident: {
      id,
      title: id,
      incidentKey: `key:${id}`,
      generation: 1,
      platform: true,
      status: "stalled",
      stage: "diagnosing",
      openedAt: at,
      startedAt: at,
      containedAt: null,
      recoveredAt: null,
      downtimeSeconds: 0,
      alarmState: "none",
      ringAt: null,
      emergencyDismissedAt: null,
      regions: [],
      alertCount: absorbed.length,
      affectedCustomers: [],
      coordination: {
        commander: chat(id),
        supporting: absorbed.map(chat),
        fixes: [],
        activeFixTaskId: null,
        edges: absorbed.map((from) => ({ from, to: id, kind: "absorbed_into" })),
      },
      ...patch,
    },
  });
  const fires = Array.from({ length: 24 }, (_, index) => `fire-${index}`);
  const stalled = outage("stalled", {}, fires);
  const ringing = outage("ringing", { status: "contained", alarmState: "firing", ringAt: at });
  const watched = outage("watched", { status: "degraded", emergencyDismissedAt: at });
  const over = outage("over", { status: "recovered", recoveredAt: at, emergencyDismissedAt: at }, [
    "old-fire",
  ]);
  const all = [over, watched, stalled, ringing];
  const room = incidentRoom([stalled, ringing], all);
  const rows = (entries: readonly FleetIncident[]) => entries.map(({ incident }) => incident.id);
  expect(rows(room.pinned)).toEqual(["ringing", "stalled"]);
  expect(rows(room.monitoring)).toEqual(["watched"]);
  expect(rows(room.resolved)).toEqual(["over"]);
  for (const fire of fires) expect(findIncidentByRef(all, fire)).toBe(stalled);
  expect(findIncidentByRef(all, "old-fire")).toBe(over);
  expect(findIncidentByRef(all, "key:watched")).toBe(watched);
});
