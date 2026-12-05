import { msg } from "gt-react";
import { m } from "../i18n/messages";
import type { AnyRouter } from "@tanstack/react-router";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { CriticalPriorityEntry } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import type { AtomRegistry } from "effect/reactivity";
import { SirenIcon } from "lucide-react";

import {
  playCriticalPrioritySound,
  unlockCriticalPriorityAudio,
} from "../lib/criticalPrioritySound";
import { environmentSummaries } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import { environmentShell } from "../state/shell";
import { threadNotificationTag } from "../threadNotifications";
import { toastManager } from "./ui/toast";

const REMINDER_INTERVAL_MS = 20_000;

interface WatchedEnv {
  readonly unsubscribe: () => void;
  seeded: boolean;
  readonly seenTriggeredAt: Map<string, string>;
}

/**
 * Watches ServerSettings.criticalPriorityThreads across all environments.
 * When a new critical alert fires, plays the T3 critical sound, shows an urgent toast or
 * desktop notification, and repeats the reminder sound every 20s until the user opens the
 * thread or clears Critical Priority.
 */
export function startCriticalPriorityCoordinator(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
): () => void {
  const watched = new Map<EnvironmentId, WatchedEnv>();
  // Thread keys currently ringing reminders until opened or cleared.
  const ringingKeys = new Set<string>();
  const openToasts = new Map<string, ReturnType<typeof toastManager.add>>();
  let reminderTimer: ReturnType<typeof setInterval> | null = null;

  if (window.desktopBridge) {
    unlockCriticalPriorityAudio();
  }
  document.addEventListener("pointerdown", unlockCriticalPriorityAudio);
  document.addEventListener("keydown", unlockCriticalPriorityAudio);

  const activeRouteThreadKey = () => {
    const params = (router.state.matches.at(-1)?.params ?? {}) as {
      environmentId?: EnvironmentId;
      threadId?: ThreadId;
    };
    if (!params.environmentId || !params.threadId) return null;
    return threadKey({ environmentId: params.environmentId, threadId: params.threadId });
  };

  const syncReminderTimer = () => {
    if (ringingKeys.size > 0 && reminderTimer === null) {
      reminderTimer = setInterval(() => {
        if (ringingKeys.size === 0) {
          if (reminderTimer !== null) {
            clearInterval(reminderTimer);
            reminderTimer = null;
          }
          return;
        }
        void playCriticalPrioritySound();
      }, REMINDER_INTERVAL_MS);
    } else if (ringingKeys.size === 0 && reminderTimer !== null) {
      clearInterval(reminderTimer);
      reminderTimer = null;
    }
  };

  const closeToastForKey = (key: string) => {
    const toastId = openToasts.get(key);
    if (toastId !== undefined) {
      toastManager.close(toastId);
      openToasts.delete(key);
    }
  };

  const stopRingingKey = (key: string) => {
    ringingKeys.delete(key);
    closeToastForKey(key);
    syncReminderTimer();
  };

  const resolveThreadTitle = (environmentId: EnvironmentId, threadId: ThreadId): string => {
    const shell = registry.get(environmentShell.stateValueAtom(environmentId));
    const found = Option.isSome(shell.snapshot)
      ? shell.snapshot.value.threads.find((candidate) => candidate.id === threadId)
      : undefined;
    return found?.title?.trim() || "Thread";
  };

  const triggerAlert = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    entry: CriticalPriorityEntry,
  ) => {
    const key = threadKey({ environmentId, threadId });
    const title = resolveThreadTitle(environmentId, threadId);
    const detail = entry.reason ? `${title} — ${entry.reason}` : title;
    const isViewing =
      document.visibilityState === "visible" &&
      document.hasFocus() &&
      activeRouteThreadKey() === key;

    void playCriticalPrioritySound();

    if (!isViewing) {
      ringingKeys.add(key);
      syncReminderTimer();
    }

    if (document.visibilityState === "visible" && document.hasFocus()) {
      closeToastForKey(key);
      const toastId = toastManager.add({
        type: "error",
        title: m(msg("Critical priority")),
        description: detail,
        onRemove: () => {
          if (openToasts.get(key) === toastId) openToasts.delete(key);
        },
        data: {
          hideCopyButton: true,
          leadingIcon: <SirenIcon aria-hidden className="size-4 text-red-500 animate-pulse" />,
        },
        actionProps: {
          children: m(msg("Open thread")),
          onClick: () => {
            stopRingingKey(key);
            void router.navigate({
              to: "/$environmentId/$threadId",
              params: { environmentId, threadId },
            });
          },
        },
      });
      openToasts.set(key, toastId);
      return;
    }

    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      try {
        const notification = new Notification(m(msg("Critical priority")), {
          body: detail,
          tag: `critical:${threadNotificationTag(environmentId, threadId)}`,
          requireInteraction: true,
        });
        notification.addEventListener("click", () => {
          notification.close();
          stopRingingKey(key);
          window.focus();
          void window.desktopBridge?.revealWindow().catch(() => undefined);
          void router.navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId, threadId },
          });
        });
      } catch {
        // Ignore platform notification rejection.
      }
    }
  };

  const observeConfig = (environmentId: EnvironmentId, entry: WatchedEnv) => {
    const config = registry.get(serverEnvironment.configValueAtom(environmentId));
    if (config === null) return;
    const criticalMap = config.settings.criticalPriorityThreads ?? {};
    const activeIds = new Set(Object.keys(criticalMap));

    // Stop ringing any thread whose Critical Priority was cleared.
    for (const previousId of [...entry.seenTriggeredAt.keys()]) {
      if (!activeIds.has(previousId)) {
        entry.seenTriggeredAt.delete(previousId);
        stopRingingKey(threadKey({ environmentId, threadId: previousId as ThreadId }));
      }
    }

    if (!entry.seeded) {
      for (const [threadId, value] of Object.entries(criticalMap)) {
        entry.seenTriggeredAt.set(threadId, value.triggeredAt);
      }
      entry.seeded = true;
      return;
    }

    for (const [threadId, value] of Object.entries(criticalMap)) {
      const prev = entry.seenTriggeredAt.get(threadId);
      if (prev !== value.triggeredAt) {
        entry.seenTriggeredAt.set(threadId, value.triggeredAt);
        triggerAlert(environmentId, threadId as ThreadId, value);
      }
    }
  };

  const watchEnvironment = (environmentId: EnvironmentId): WatchedEnv => {
    const entry: WatchedEnv = {
      unsubscribe: () => {},
      seeded: false,
      seenTriggeredAt: new Map(),
    };
    const unsubscribe = registry.subscribe(serverEnvironment.configValueAtom(environmentId), () => {
      observeConfig(environmentId, entry);
    });
    const nextEntry: WatchedEnv = { ...entry, unsubscribe };
    observeConfig(environmentId, nextEntry);
    return nextEntry;
  };

  const syncEnvironments = () => {
    const envIds = registry.get(environmentSummaries.environmentIdsAtom);
    const active = new Set(envIds);
    for (const [envId, entry] of watched) {
      if (active.has(envId)) continue;
      entry.unsubscribe();
      for (const threadId of entry.seenTriggeredAt.keys()) {
        stopRingingKey(threadKey({ environmentId: envId, threadId: threadId as ThreadId }));
      }
      watched.delete(envId);
    }
    for (const envId of envIds) {
      if (!watched.has(envId)) {
        watched.set(envId, watchEnvironment(envId));
      }
    }
  };

  const silenceOpenedThread = () => {
    const opened = activeRouteThreadKey();
    if (opened && ringingKeys.has(opened)) {
      stopRingingKey(opened);
    }
  };

  const unsubscribeEnvs = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    syncEnvironments,
  );
  const unsubscribeRoute = router.subscribe("onResolved", silenceOpenedThread);
  window.addEventListener("focus", silenceOpenedThread);
  syncEnvironments();

  return () => {
    unsubscribeEnvs();
    unsubscribeRoute();
    window.removeEventListener("focus", silenceOpenedThread);
    document.removeEventListener("pointerdown", unlockCriticalPriorityAudio);
    document.removeEventListener("keydown", unlockCriticalPriorityAudio);
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    for (const key of [...openToasts.keys()]) closeToastForKey(key);
    ringingKeys.clear();
    if (reminderTimer !== null) {
      clearInterval(reminderTimer);
      reminderTimer = null;
    }
  };
}
