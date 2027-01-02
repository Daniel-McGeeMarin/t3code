import { nextSnoozeWakeAfter } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { useState } from "react";

import { useNowAfter, useNowMinuteMs } from "../../lib/clock";
import { threadListFocusClock } from "./threadList";

/**
 * The thread list's clock as an ISO timestamp. It advances each minute and the moment a snooze
 * expires, so the list re-partitions on time. `focusThreads` are the chats of a listed Factory
 * lineup, which also changes when one stops being steered. Off `live`, a hidden list's clock holds.
 */
export function useThreadListNow(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options: {
    readonly live?: boolean;
    readonly focusThreads?: ReadonlyArray<EnvironmentThreadShell> | undefined;
  } = {},
): string {
  const { live = true, focusThreads } = options;
  const minuteMs = useNowMinuteMs(live);
  // The latest time returned. The next wake is searched after it, not after
  // the floored minute, so a second snooze expiring later in the same minute
  // arms its own wake instead of waiting for the next minute tick.
  const [latestMs, setLatestMs] = useState(minuteMs);
  const searchFromMs = Math.max(minuteMs, latestMs);
  const nextWakeMs = !live
    ? null
    : focusThreads
      ? threadListFocusClock([threads, focusThreads], searchFromMs).next
      : nextSnoozeWakeAfter(threads, searchFromMs);
  const afterWakeMs = useNowAfter(nextWakeMs);
  const nowMs = live ? Math.max(minuteMs, afterWakeMs, latestMs) : latestMs;
  if (nowMs !== latestMs) setLatestMs(nowMs);
  return new Date(nowMs).toISOString();
}
