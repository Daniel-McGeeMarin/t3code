import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { isFactoryIncidentServer } from "@t3tools/client-runtime/state/incident-command";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, type FocusEvent, type PointerEvent } from "react";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { focusEnvironment } from "./focus";
import { threadEnvironment } from "./threads";

const INTENT_DELAY_MS = 90;
const PREFETCH_COOLDOWN_MS = 60_000;
const MAX_REMEMBERED_THREADS = 200;
const QUERY_HOLD_MS = 2_000;
const WARM_THREAD_COUNT = 5;
const WARM_START_DELAY_MS = 1_500;
const WARM_STAGGER_MS = 400;

/** When each thread was last asked for, oldest first. */
const prefetchedAt = new Map<string, number>();

// `saveLatestPage` skips a thread someone reads, and saves one page at a time per environment.
function prefetchThread(ref: ScopedThreadRef) {
  const key = threadKey(ref);
  const now = Date.now();
  const last = prefetchedAt.get(key);
  if (last !== undefined && now - last < PREFETCH_COOLDOWN_MS) return;
  prefetchedAt.delete(key);
  prefetchedAt.set(key, now);
  if (prefetchedAt.size > MAX_REMEMBERED_THREADS) {
    const oldest = prefetchedAt.keys().next().value;
    if (oldest !== undefined) prefetchedAt.delete(oldest);
  }
  void runAtomCommand(
    appAtomRegistry,
    threadEnvironment.saveLatestPage,
    { environmentId: ref.environmentId, input: { threadId: ref.threadId } },
    { reportFailure: false },
  );
}

// One pointer and one focus, so one intent is pending at a time.
let intent: { readonly key: string; readonly timer: ReturnType<typeof setTimeout> } | null = null;

/** Saves the thread's latest page once the pointer or focus rests on a way into it. */
export function scheduleThreadIntentPrefetch(ref: ScopedThreadRef) {
  if (intent) clearTimeout(intent.timer);
  intent = {
    key: threadKey(ref),
    timer: setTimeout(() => {
      intent = null;
      prefetchThread(ref);
    }, INTENT_DELAY_MS),
  };
}

export function cancelThreadIntentPrefetch(ref: ScopedThreadRef) {
  if (intent?.key !== threadKey(ref)) return;
  clearTimeout(intent.timer);
  intent = null;
}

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
const heldQueries = new Set<string>();

function holdQuery(key: string, mount: () => () => void) {
  if (heldQueries.has(key)) return;
  heldQueries.add(key);
  const release = mount();
  setTimeout(() => {
    heldQueries.delete(key);
    release();
  }, QUERY_HOLD_MS);
}

/** Starts a page's query before it opens. Its cache outlives the hold, so the page reads it warm. */
export function warmFocusQuery(kind: keyof typeof focusQueries, environmentId: EnvironmentId) {
  holdQuery(`${kind}:${environmentId}`, focusQueries[kind](environmentId));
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
  holdQuery(`getTask:${environmentId}:${nodeId}`, () =>
    appAtomRegistry.mount(
      focusEnvironment.getTask({ environmentId, input: { environmentId, nodeId } }),
    ),
  );
  holdQuery(`graphReport:${environmentId}:${nodeId}`, () =>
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
    const timer = setTimeout(() => {
      warmFactory(environmentId);
      warmWarRoom();
    }, WARM_START_DELAY_MS);
    return () => clearTimeout(timer);
  }, [environmentId]);
}

/** Saves the first few listed chats in the background, so opening one paints from its saved page. */
export function useWarmLineupThreads(refs: readonly ScopedThreadRef[]) {
  const keys = [...new Set(refs.map(threadKey))].slice(0, WARM_THREAD_COUNT).join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- schedules staggered background saves of the listed threads and cancels them when the list changes
  useEffect(() => {
    if (keys === "") return;
    const timers = keys
      .split("\n")
      .map((key, index) =>
        setTimeout(
          () => prefetchThread(parseThreadKey(key)),
          WARM_START_DELAY_MS + index * WARM_STAGGER_MS,
        ),
      );
    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [keys]);
}
