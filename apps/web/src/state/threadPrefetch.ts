import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { isFactoryIncidentServer } from "@t3tools/client-runtime/state/incident-command";
import { createThreadPrefetchController } from "@t3tools/client-runtime/state/prefetch";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, type FocusEvent, type PointerEvent } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { focusEnvironment } from "./focus";
import { threadEnvironment } from "./threads";

const prefetch = createThreadPrefetchController({
  // `saveLatestPage` skips a thread someone reads, and saves one page at a time per environment.
  saveLatestPage: (ref) =>
    void runAtomCommand(
      appAtomRegistry,
      threadEnvironment.saveLatestPage,
      { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
      { reportFailure: false },
    ),
});

/** Saves the thread's latest page once the pointer or focus rests on a way into it. */
export const scheduleThreadIntentPrefetch = prefetch.scheduleIntent;
export const cancelThreadIntentPrefetch = prefetch.cancelIntent;

/** Handlers for a control that opens a chat. Without a chat it gets none. */
export function threadIntentHandlers(ref: ScopedThreadRef | null | undefined) {
  if (!ref) return {};
  return {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType === "mouse") scheduleThreadIntentPrefetch(ref);
    },
    onPointerLeave: () => cancelThreadIntentPrefetch(ref),
    onFocus: (event: FocusEvent) => {
      if (event.target === event.currentTarget) scheduleThreadIntentPrefetch(ref);
    },
    onBlur: () => cancelThreadIntentPrefetch(ref),
  };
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
export function warmFocusQuery(kind: keyof typeof focusQueries, environmentId: EnvironmentId) {
  prefetch.holdQuery(`${kind}:${environmentId}`, focusQueries[kind](environmentId));
}

export function warmFactory(environmentId: EnvironmentId | null) {
  if (environmentId === null) return;
  warmFocusQuery("graph", environmentId);
  warmFocusQuery("digest", environmentId);
}

/** Warms Factory graph plus a specific task's full detail and report before jumping from chat. */
export function warmFactoryTask(
  environmentId: EnvironmentId | null,
  nodeId: string | null | undefined,
) {
  if (environmentId === null) return;
  warmFactory(environmentId);
  if (!nodeId) return;
  prefetch.holdQuery(`getTask:${environmentId}:${nodeId}`, () =>
    appAtomRegistry.mount(
      focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId } }),
    ),
  );
  prefetch.holdQuery(`graphReport:${environmentId}:${nodeId}`, () =>
    appAtomRegistry.mount(
      focusEnvironment.graphReport({ environmentId, input: { environmentId, nodeId } }),
    ),
  );
}

/** The War Room reads the feed of every server that has one. */
export function warmWarRoom() {
  for (const server of appAtomRegistry.get(focusEnvironment.servers))
    if (isFactoryIncidentServer(server)) warmFocusQuery("incidents", server.environmentId);
}

/** Pre-warms Factory and War Room queries once after connecting so first navigation is instant. */
export function useWarmFocusPages(environmentId: EnvironmentId | null) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules one staggered background warm-up when the focus environment connects
  useEffect(() => {
    if (environmentId === null) return;
    return prefetch.scheduleWarmStart(() => {
      warmFactory(environmentId);
      warmWarRoom();
    });
  }, [environmentId]);
}

/** Saves the first few listed chats in the background, so opening one paints from its saved page. */
export function useWarmLineupThreads(refs: readonly ScopedThreadRef[]) {
  const keys = prefetch.warmThreads(refs).map(threadKey).join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules staggered background saves of the listed threads and cancels them when the list changes
  useEffect(() => {
    if (keys === "") return;
    return prefetch.scheduleStaggeredThreads(keys.split("\n").map(parseThreadKey));
  }, [keys]);
}
