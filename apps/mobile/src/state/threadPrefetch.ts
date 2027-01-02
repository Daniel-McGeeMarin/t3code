import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { rosterThreadRefs } from "@t3tools/client-runtime/state/factory";
import { fleetEmergencies, latestWorkChat } from "@t3tools/client-runtime/state/factory-board";
import { isFactoryIncidentServer } from "@t3tools/client-runtime/state/incident-command";
import { createThreadPrefetchController } from "@t3tools/client-runtime/state/prefetch";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { isAppActive, subscribeAppState } from "../lib/appState";
import { whenLaunchSettled } from "../lib/launchSettled";
import { appAtomRegistry } from "./atom-registry";
import { defaultGraphEnvironmentAtom, focusEnvironment } from "./focus";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { threadEnvironment } from "./threads";

const controller = createThreadPrefetchController({
  // `saveLatestPage` skips a thread someone reads, and saves one page at a time per environment.
  saveLatestPage: (ref) =>
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.saveLatestPage,
      { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
      { reportFailure: false },
    ),
});

/** Saves the thread's latest page now, for a press that is about to open it. */
export function prefetchThread(ref: ScopedThreadRef): void {
  controller.prefetchThread(ref);
}

/** Saves the thread's latest page once a touch has rested on a way into it, so a scroll does not. */
export function scheduleThreadIntentPrefetch(ref: ScopedThreadRef): void {
  controller.scheduleIntent(ref);
}

export function cancelThreadIntentPrefetch(ref: ScopedThreadRef): void {
  controller.cancelIntent(ref);
}

const focusQueries = {
  graph: (environmentId: EnvironmentId) => () =>
    appAtomRegistry.mount(focusEnvironment.graph({ environmentId })),
  digest: (environmentId: EnvironmentId) => () =>
    appAtomRegistry.mount(focusEnvironment.digest({ environmentId })),
  incidents: (environmentId: EnvironmentId) => () =>
    appAtomRegistry.mount(focusEnvironment.incidents({ environmentId })),
};

/** Starts a page's query before it opens. Its cache outlives the hold, so the page reads it warm. */
export function warmFocusQuery(
  kind: "graph" | "digest" | "incidents",
  environmentId: EnvironmentId,
): void {
  controller.holdQuery(`${kind}:${environmentId}`, focusQueries[kind](environmentId));
}

export function warmFactory(environmentId: EnvironmentId | null): void {
  if (environmentId === null) return;
  warmFocusQuery("graph", environmentId);
  warmFocusQuery("digest", environmentId);
}

/** Warms the Factory page plus one task's full detail and (when backed by a report) report. */
export function warmFactoryTask(
  environmentId: EnvironmentId | null,
  nodeId: string | null | undefined,
  options?: { readonly includeReport?: boolean },
): void {
  if (environmentId === null) return;
  warmFactory(environmentId);
  if (!nodeId) return;
  controller.holdQuery(`getTask:${environmentId}:${nodeId}`, () =>
    appAtomRegistry.mount(
      focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId } }),
    ),
  );
  // Native Factory tasks (`task-*`) do not have separate Check-In reports and always 404.
  const includeReport = options?.includeReport ?? !nodeId.startsWith("task-");
  if (!includeReport) return;
  controller.holdQuery(`graphReport:${environmentId}:${nodeId}`, () =>
    appAtomRegistry.mount(
      focusEnvironment.graphReport({ environmentId, input: { environmentId, nodeId } }),
    ),
  );
}

/** The War Room reads the feed of every server that has one. */
export function warmWarRoom(): void {
  for (const server of appAtomRegistry.get(focusEnvironment.servers))
    if (isFactoryIncidentServer(server)) warmFocusQuery("incidents", server.environmentId);
}

/** Warms Factory and the War Room once after connecting, so the first visit paints at once. */
export function useWarmFocusPages(environmentId: EnvironmentId | null): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules one staggered background warm-up when the focus environment connects
  useEffect(() => {
    if (environmentId === null) return;
    return controller.scheduleWarmStart(() => {
      warmFactory(environmentId);
      warmWarRoom();
    });
  }, [environmentId]);
}

/** Saves the first few listed chats in the background, so opening one paints from its saved page. */
export function useWarmLineupThreads(refs: readonly ScopedThreadRef[]): void {
  const keys = encodeRefs(controller.warmThreads(refs));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules staggered background saves of the listed threads and cancels them when the list changes
  useEffect(() => {
    if (keys !== "") return controller.scheduleStaggeredThreads(decodeRefs(keys));
  }, [keys]);
}

function encodeRefs(refs: readonly ScopedThreadRef[]) {
  return refs.map(threadKey).join("\n");
}

function decodeRefs(keys: string) {
  return keys.split("\n").map(parseThreadKey);
}

// Each plan is a string, so a board poll that changes nothing here restarts no warm-up.
const factoryPlanAtom = Atom.make((get): string => {
  const preferred = get(defaultGraphEnvironmentAtom);
  return preferred !== null && get(connectedEnvironmentIdsAtom).includes(preferred)
    ? preferred
    : "";
}).pipe(Atom.withLabel("mobile-prefetch-factory-plan"));

const incidentPlanAtom = Atom.make((get): string => {
  const connected = get(connectedEnvironmentIdsAtom);
  return get(focusEnvironment.servers)
    .filter((server) => connected.includes(server.environmentId) && isFactoryIncidentServer(server))
    .map((server) => server.environmentId)
    .join("\n");
}).pipe(Atom.withLabel("mobile-prefetch-incident-plan"));

const threadPlanAtom = Atom.make((get): string => {
  const connected = get(connectedEnvironmentIdsAtom);
  const servers = get(focusEnvironment.servers);
  const emergencies = fleetEmergencies(servers).flatMap(({ environmentId, task }) => {
    const chat = latestWorkChat(task, environmentId);
    return chat ? [chat] : [];
  });
  const reachable = [...emergencies, ...rosterThreadRefs(servers)].filter((ref) =>
    connected.includes(ref.environmentId),
  );
  return encodeRefs(controller.warmThreads(reachable));
}).pipe(Atom.withLabel("mobile-prefetch-thread-plan"));

/** Runs `schedule` for each new plan and drops what the previous one still had waiting. */
function followPlan(plan: Atom.Atom<string>, schedule: (plan: string) => () => void) {
  let cancel: (() => void) | undefined;
  const unsubscribe = appAtomRegistry.subscribe(
    plan,
    (value) => {
      cancel?.();
      cancel = value === "" ? undefined : schedule(value);
    },
    { immediate: true },
  );
  return () => {
    unsubscribe();
    cancel?.();
  };
}

function followWarmPlans() {
  const stops = [
    followPlan(factoryPlanAtom, (environmentId) =>
      controller.scheduleWarmStart(() => warmFactory(EnvironmentId.make(environmentId))),
    ),
    followPlan(incidentPlanAtom, (ids) =>
      controller.scheduleWarmStart(() => {
        for (const id of ids.split("\n")) warmFocusQuery("incidents", EnvironmentId.make(id));
      }),
    ),
    followPlan(threadPlanAtom, (keys) => controller.scheduleStaggeredThreads(decodeRefs(keys))),
  ];
  return () => {
    for (const stop of stops) stop();
    controller.cancelAll();
  };
}

/**
 * Warms Factory, the War Room and the chats most likely to be opened next, shortly after their
 * servers connect. Nothing runs or stays scheduled while the app is not in front, and losing a
 * server drops all waiting work before the remaining servers are warmed again.
 */
export function startMobilePrefetchCoordinator(): () => void {
  let stopPlans: (() => void) | undefined;
  let launched = false;
  let disposed = false;
  const pause = () => {
    stopPlans?.();
    stopPlans = undefined;
  };
  const resume = () => {
    if (launched && !disposed) stopPlans ??= followWarmPlans();
  };
  const unsubscribeAppState = subscribeAppState(() => (isAppActive() ? resume() : pause()));
  let connected = appAtomRegistry.get(connectedEnvironmentIdsAtom);
  const unsubscribeConnections = appAtomRegistry.subscribe(connectedEnvironmentIdsAtom, (next) => {
    const lost = connected.some((id) => !next.includes(id));
    connected = next;
    if (!lost || stopPlans === undefined) return;
    pause();
    resume();
  });
  void whenLaunchSettled().then(() => {
    launched = true;
    if (isAppActive()) resume();
  });
  return () => {
    disposed = true;
    unsubscribeAppState();
    unsubscribeConnections();
    pause();
  };
}
