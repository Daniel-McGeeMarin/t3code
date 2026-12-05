import { useAtomValue } from "@effect/atom-react";
import * as Haptics from "expo-haptics";
import * as Notifications from "expo-notifications";
import { useEffect, useRef } from "react";

import { threadListEnvironmentsAtom } from "../../state/presentation";
import { steadyNavigationThreadShellsAtom } from "../../state/threads";

/**
 * Watches ServerSettings.criticalPriorityThreads across connected environments on mobile.
 * On newly triggered Critical Priority alerts (ignoring initial snapshot), triggers strong
 * haptics and schedules an immediate local notification with sound.
 */
export function CriticalPriorityAlertCoordinator() {
  const { criticalPriorityByKey } = useAtomValue(threadListEnvironmentsAtom);
  const threads = useAtomValue(steadyNavigationThreadShellsAtom);
  const seededRef = useRef(false);
  const seenRef = useRef(new Map<string, string>());
  const threadsRef = useRef(threads);
  threadsRef.current = threads;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fires haptics and local notification sound when a new Critical Priority alert arrives from the server
  useEffect(() => {
    const seen = seenRef.current;

    for (const prevKey of [...seen.keys()]) {
      if (!criticalPriorityByKey.has(prevKey)) {
        seen.delete(prevKey);
      }
    }

    if (!seededRef.current) {
      for (const [key, entry] of criticalPriorityByKey) {
        seen.set(key, entry.triggeredAt);
      }
      seededRef.current = true;
      return;
    }

    for (const [key, entry] of criticalPriorityByKey) {
      if (seen.get(key) === entry.triggeredAt) continue;
      seen.set(key, entry.triggeredAt);

      const separator = key.indexOf(":");
      const environmentId = separator >= 0 ? key.slice(0, separator) : "";
      const threadId = separator >= 0 ? key.slice(separator + 1) : key;
      const matched = threadsRef.current.find(
        (candidate) => candidate.environmentId === environmentId && candidate.id === threadId,
      );
      const title = matched?.title?.trim() || "Thread";
      const body = entry.reason ? `${title} — ${entry.reason}` : title;

      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
      void Notifications.scheduleNotificationAsync({
        content: {
          title: "Critical priority",
          body,
          sound: "default",
          data: {
            environmentId,
            threadId,
          },
        },
        trigger: null,
      }).catch(() => {});
    }
  }, [criticalPriorityByKey]);

  return null;
}
