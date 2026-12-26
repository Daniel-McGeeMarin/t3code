import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
