// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- Clients call this from render and touch handlers, outside an Effect runtime.
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import { threadKey } from "./entities.ts";

export interface ThreadPrefetchOptions {
  /** Saves a thread's latest page for the next open. It skips a thread someone already reads. */
  readonly saveLatestPage: (ref: ScopedThreadRef) => void;
  /** How long one save of a thread stands before another may start. */
  readonly cooldownMs?: number;
  readonly maxRemembered?: number;
  /** How long a pointer, focus or touch rests on a way into a thread before its save starts. */
  readonly intentDelayMs?: number;
  readonly queryHoldMs?: number;
  readonly warmThreadCount?: number;
  readonly warmStartDelayMs?: number;
  readonly warmStaggerMs?: number;
}

export type ThreadPrefetchController = ReturnType<typeof createThreadPrefetchController>;

/** Saves likely next threads and warms queries ahead of a tap. One per client. */
export function createThreadPrefetchController({
  saveLatestPage,
  cooldownMs = 60_000,
  maxRemembered = 200,
  intentDelayMs = 90,
  queryHoldMs = 2_000,
  warmThreadCount = 5,
  warmStartDelayMs = 1_500,
  warmStaggerMs = 400,
}: ThreadPrefetchOptions) {
  /** When each thread was last asked for, oldest first. */
  const prefetchedAt = new Map<string, number>();
  // One pointer and one focus, so one intent is pending at a time.
  let intent: { readonly key: string; readonly timer: ReturnType<typeof setTimeout> } | null = null;
  const holds = new Map<string, () => void>();
  const scheduled = new Set<() => void>();

  const prefetchThread = (ref: ScopedThreadRef) => {
    const key = threadKey(ref);
    const now = Date.now();
    const last = prefetchedAt.get(key);
    if (last !== undefined && now - last < cooldownMs) return;
    prefetchedAt.delete(key);
    prefetchedAt.set(key, now);
    if (prefetchedAt.size > maxRemembered) {
      const oldest = prefetchedAt.keys().next().value;
      if (oldest !== undefined) prefetchedAt.delete(oldest);
    }
    saveLatestPage(ref);
  };

  const clearIntent = () => {
    if (intent) clearTimeout(intent.timer);
    intent = null;
  };

  const scheduleAll = (
    tasks: readonly { readonly delayMs: number; readonly run: () => void }[],
  ) => {
    let waiting = tasks.length;
    const timers = tasks.map(({ delayMs, run }) =>
      setTimeout(() => {
        waiting -= 1;
        if (waiting === 0) scheduled.delete(cancel);
        run();
      }, delayMs),
    );
    const cancel = () => {
      scheduled.delete(cancel);
      for (const timer of timers) clearTimeout(timer);
    };
    if (waiting > 0) scheduled.add(cancel);
    return cancel;
  };

  /** The refs `scheduleStaggeredThreads` would save: the first few distinct ones, in order. */
  const warmThreads = (refs: readonly ScopedThreadRef[]): readonly ScopedThreadRef[] => {
    const distinct = new Map<string, ScopedThreadRef>();
    for (const ref of refs) {
      if (distinct.size >= warmThreadCount) break;
      const key = threadKey(ref);
      if (!distinct.has(key)) distinct.set(key, ref);
    }
    return [...distinct.values()];
  };

  return {
    prefetchThread,
    /** Saves the thread's latest page once the pointer, focus or touch has rested on it. */
    scheduleIntent: (ref: ScopedThreadRef) => {
      clearIntent();
      intent = {
        key: threadKey(ref),
        timer: setTimeout(() => {
          intent = null;
          prefetchThread(ref);
        }, intentDelayMs),
      };
    },
    /** Drops the pending intent if it is this thread's. */
    cancelIntent: (ref: ScopedThreadRef) => {
      if (intent?.key === threadKey(ref)) clearIntent();
    },
    /**
     * Keeps a query mounted for a moment so its cache is warm when a page opens. A key already held
     * is not mounted again. Returns an early release, which does nothing once the hold has ended.
     */
    holdQuery: (key: string, mount: () => () => void): (() => void) => {
      const held = holds.get(key);
      if (held) return held;
      const unmount = mount();
      const release = () => {
        if (holds.get(key) !== release) return;
        holds.delete(key);
        clearTimeout(timer);
        unmount();
      };
      const timer = setTimeout(release, queryHoldMs);
      holds.set(key, release);
      return release;
    },
    warmThreads,
    /** Saves the first few distinct threads one after another. Returns a cancel. */
    scheduleStaggeredThreads: (refs: readonly ScopedThreadRef[]): (() => void) =>
      scheduleAll(
        warmThreads(refs).map((ref, index) => ({
          delayMs: warmStartDelayMs + index * warmStaggerMs,
          run: () => prefetchThread(ref),
        })),
      ),
    /** Runs one warm-up after the same start delay as the staggered saves. Returns a cancel. */
    scheduleWarmStart: (run: () => void): (() => void) =>
      scheduleAll([{ delayMs: warmStartDelayMs, run }]),
    /** Drops every pending save and releases every held query, as on backgrounding or disconnect. */
    cancelAll: () => {
      clearIntent();
      for (const release of holds.values()) release();
      for (const cancel of scheduled) cancel();
    },
  };
}
