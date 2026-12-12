import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { planBackgroundAgentReorder } from "@t3tools/client-runtime/state/thread-order";
import type { EnvironmentId, ScopedThreadRef, ThreadId } from "@t3tools/contracts";
import type { CriticalPriorityEntry } from "@t3tools/contracts/settings";
import { create } from "zustand";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentServerConfigsAtom, serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

export type SidebarViewMode = "threads" | "background-agents";

/** Bottom-row Alt+<key> shortcuts that jump straight to background agents 1..7. */
export const BACKGROUND_AGENT_JUMP_SLOTS = [
  { code: "KeyZ", label: "Z" },
  { code: "KeyX", label: "X" },
  { code: "KeyC", label: "C" },
  { code: "KeyV", label: "V" },
  { code: "KeyB", label: "B" },
  { code: "KeyN", label: "N" },
  { code: "KeyM", label: "M" },
] as const;

interface BackgroundAgentsUiStore {
  readonly sidebarView: SidebarViewMode;
  readonly pendingBackground: Readonly<Record<string, number | null>>;
  readonly pendingCritical: Readonly<Record<string, CriticalPriorityEntry | null>>;
  readonly setSidebarView: (view: SidebarViewMode) => void;
  readonly toggleSidebarView: () => SidebarViewMode;
  readonly setPendingBackground: (threadKey: string, value: number | null) => void;
  readonly setPendingBackgroundBatch: (entries: Readonly<Record<string, number | null>>) => void;
  readonly clearPendingBackground: (threadKey: string) => void;
  readonly clearPendingBackgroundMatching: (
    expected: Readonly<Record<string, number | null>>,
  ) => void;
  readonly setPendingCritical: (threadKey: string, value: CriticalPriorityEntry | null) => void;
  readonly clearPendingCritical: (threadKey: string) => void;
}

export const useBackgroundAgentsStore = create<BackgroundAgentsUiStore>((set, get) => ({
  sidebarView: "threads",
  pendingBackground: {},
  pendingCritical: {},
  setSidebarView: (sidebarView) => set({ sidebarView }),
  toggleSidebarView: () => {
    const next: SidebarViewMode =
      get().sidebarView === "background-agents" ? "threads" : "background-agents";
    set({ sidebarView: next });
    return next;
  },
  setPendingBackground: (threadKey, value) =>
    set((state) => ({
      pendingBackground: { ...state.pendingBackground, [threadKey]: value },
    })),
  setPendingBackgroundBatch: (entries) =>
    set((state) => ({
      pendingBackground: { ...state.pendingBackground, ...entries },
    })),
  clearPendingBackground: (threadKey) =>
    set((state) => {
      if (!(threadKey in state.pendingBackground)) return state;
      const next = { ...state.pendingBackground };
      delete next[threadKey];
      return { pendingBackground: next };
    }),
  clearPendingBackgroundMatching: (expected) =>
    set((state) => {
      let changed = false;
      const next = { ...state.pendingBackground };
      for (const [threadKey, value] of Object.entries(expected)) {
        if (threadKey in next && next[threadKey] === value) {
          delete next[threadKey];
          changed = true;
        }
      }
      return changed ? { pendingBackground: next } : state;
    }),
  setPendingCritical: (threadKey, value) =>
    set((state) => ({
      pendingCritical: { ...state.pendingCritical, [threadKey]: value },
    })),
  clearPendingCritical: (threadKey) =>
    set((state) => {
      if (!(threadKey in state.pendingCritical)) return state;
      const next = { ...state.pendingCritical };
      delete next[threadKey];
      return { pendingCritical: next };
    }),
}));

export function resolveThreadBackgroundOrder(
  ref: ScopedThreadRef,
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  pendingBackground: Readonly<Record<string, number | null>>,
): number | null {
  const key = scopedThreadKey(ref);
  if (key in pendingBackground) {
    return pendingBackground[key] ?? null;
  }
  const serverConfig = serverConfigs.get(ref.environmentId);
  const order = serverConfig?.settings.backgroundAgentThreads?.[ref.threadId];
  return typeof order === "number" ? order : null;
}

export function resolveThreadCriticalPriority(
  ref: ScopedThreadRef,
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  pendingCritical: Readonly<Record<string, CriticalPriorityEntry | null>>,
): CriticalPriorityEntry | null {
  const key = scopedThreadKey(ref);
  if (key in pendingCritical) {
    return pendingCritical[key] ?? null;
  }
  const serverConfig = serverConfigs.get(ref.environmentId);
  return serverConfig?.settings.criticalPriorityThreads?.[ref.threadId] ?? null;
}

export function readThreadBackgroundOrder(ref: ScopedThreadRef): number | null {
  const key = scopedThreadKey(ref);
  const pending = useBackgroundAgentsStore.getState().pendingBackground;
  if (key in pending) {
    return pending[key] ?? null;
  }
  const serverConfig = appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId);
  const order = serverConfig?.settings?.backgroundAgentThreads?.[ref.threadId];
  return typeof order === "number" ? order : null;
}

export function readThreadBackgroundAgent(ref: ScopedThreadRef): boolean {
  return readThreadBackgroundOrder(ref) !== null;
}

export function readThreadCriticalPriority(ref: ScopedThreadRef): CriticalPriorityEntry | null {
  const key = scopedThreadKey(ref);
  const pending = useBackgroundAgentsStore.getState().pendingCritical;
  if (key in pending) {
    return pending[key] ?? null;
  }
  const serverConfig = appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId);
  return serverConfig?.settings?.criticalPriorityThreads?.[ref.threadId] ?? null;
}

export function useIsThreadBackgroundAgent(ref: ScopedThreadRef): boolean {
  const key = scopedThreadKey(ref);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(ref.environmentId));
  const pending = useBackgroundAgentsStore((state) =>
    key in state.pendingBackground ? state.pendingBackground[key] : undefined,
  );
  if (pending !== undefined) {
    return pending !== null;
  }
  return typeof serverConfig?.settings.backgroundAgentThreads?.[ref.threadId] === "number";
}

export function useThreadCriticalPriority(ref: ScopedThreadRef): CriticalPriorityEntry | null {
  const key = scopedThreadKey(ref);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(ref.environmentId));
  const pending = useBackgroundAgentsStore((state) =>
    key in state.pendingCritical ? state.pendingCritical[key] : undefined,
  );
  if (pending !== undefined) {
    return pending;
  }
  return serverConfig?.settings.criticalPriorityThreads?.[ref.threadId] ?? null;
}

export function usePendingBackgroundOverrides(): Readonly<Record<string, number | null>> {
  return useBackgroundAgentsStore((state) => state.pendingBackground);
}

export function usePendingCriticalOverrides(): Readonly<
  Record<string, CriticalPriorityEntry | null>
> {
  return useBackgroundAgentsStore((state) => state.pendingCritical);
}

export function useBackgroundAgentsView() {
  const sidebarView = useBackgroundAgentsStore((state) => state.sidebarView);
  const setSidebarView = useBackgroundAgentsStore((state) => state.setSidebarView);
  const toggleSidebarView = useBackgroundAgentsStore((state) => state.toggleSidebarView);
  return {
    sidebarView,
    isBackgroundView: sidebarView === "background-agents",
    setSidebarView,
    toggleSidebarView,
  };
}

export function useBackgroundAndCriticalActions() {
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });

  const setBackgroundAgent = (
    ref: ScopedThreadRef,
    enabled: boolean,
    explicitOrder?: number,
  ) => {
    const key = scopedThreadKey(ref);
    const order = enabled
      ? (explicitOrder ??
        Object.values(
          appAtomRegistry.get(environmentServerConfigsAtom).get(ref.environmentId)?.settings
            ?.backgroundAgentThreads ?? {},
        ).reduce((max, existing) => (existing >= max ? existing + 1 : max), Date.now()))
      : null;
    useBackgroundAgentsStore.getState().setPendingBackground(key, order);
    void Promise.resolve(
      updateSettings({
        environmentId: ref.environmentId,
        input: {
          patch: {
            backgroundAgentThreads: {
              [ref.threadId]: order,
            },
          },
        },
      }),
    ).finally(() => {
      useBackgroundAgentsStore.getState().clearPendingBackgroundMatching({ [key]: order });
    });
  };

  const toggleBackgroundAgent = (ref: ScopedThreadRef) => {
    setBackgroundAgent(ref, !readThreadBackgroundAgent(ref));
  };

  const reorderBackgroundAgents = (
    orderedRefs: ReadonlyArray<ScopedThreadRef>,
    serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  ) => {
    const pending = useBackgroundAgentsStore.getState().pendingBackground;
    const currentOrdersByKey = new Map<string, number>();
    for (const ref of orderedRefs) {
      const order = resolveThreadBackgroundOrder(ref, serverConfigs, pending);
      if (order !== null) {
        currentOrdersByKey.set(scopedThreadKey(ref), order);
      }
    }
    const { patches, nextOrderByKey } = planBackgroundAgentReorder(orderedRefs, currentOrdersByKey);
    if (patches.length === 0) return;

    useBackgroundAgentsStore.getState().setPendingBackgroundBatch(nextOrderByKey);
    for (const { environmentId, patch } of patches) {
      const expected: Record<string, number> = {};
      for (const [threadId, order] of Object.entries(patch)) {
        expected[scopedThreadKey(scopeThreadRef(environmentId, threadId as ThreadId))] = order;
      }
      void Promise.resolve(
        updateSettings({
          environmentId,
          input: {
            patch: {
              backgroundAgentThreads: patch,
            },
          },
        }),
      ).finally(() => {
        useBackgroundAgentsStore.getState().clearPendingBackgroundMatching(expected);
      });
    }
  };

  const setCriticalPriority = (ref: ScopedThreadRef, enabled: boolean, reason?: string) => {
    const key = scopedThreadKey(ref);
    const trimmed = reason?.trim();
    const entry: CriticalPriorityEntry | null = enabled
      ? trimmed
        ? { triggeredAt: new Date().toISOString(), reason: trimmed }
        : { triggeredAt: new Date().toISOString() }
      : null;
    useBackgroundAgentsStore.getState().setPendingCritical(key, entry);
    void updateSettings({
      environmentId: ref.environmentId,
      input: {
        patch: {
          criticalPriorityThreads: {
            [ref.threadId]: entry,
          },
        },
      },
    }).finally(() => {
      useBackgroundAgentsStore.getState().clearPendingCritical(key);
    });
  };

  const toggleCriticalPriority = (ref: ScopedThreadRef) => {
    setCriticalPriority(ref, readThreadCriticalPriority(ref) === null);
  };

  return {
    setBackgroundAgent,
    toggleBackgroundAgent,
    reorderBackgroundAgents,
    setCriticalPriority,
    toggleCriticalPriority,
    clearCriticalPriority: (ref: ScopedThreadRef) => setCriticalPriority(ref, false),
  };
}

export function sortBackgroundAgentThreads<
  T extends { readonly environmentId: EnvironmentId; readonly id: ThreadId; readonly createdAt: string },
>(
  threads: ReadonlyArray<T>,
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  pendingBackground: Readonly<Record<string, number | null>>,
): Array<T> {
  const ordered: Array<{ thread: T; order: number }> = [];
  for (const thread of threads) {
    const order = resolveThreadBackgroundOrder(
      scopeThreadRef(thread.environmentId, thread.id),
      serverConfigs,
      pendingBackground,
    );
    if (order !== null) {
      ordered.push({ thread, order });
    }
  }
  ordered.sort(
    (left, right) =>
      left.order - right.order || left.thread.createdAt.localeCompare(right.thread.createdAt),
  );
  return ordered.map((entry) => entry.thread);
}

export function sortCriticalPriorityThreads<
  T extends { readonly environmentId: EnvironmentId; readonly id: ThreadId },
>(
  threads: ReadonlyArray<T>,
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  pendingCritical: Readonly<Record<string, CriticalPriorityEntry | null>>,
): Array<T> {
  const critical: Array<{ thread: T; triggeredAt: string }> = [];
  for (const thread of threads) {
    const entry = resolveThreadCriticalPriority(
      scopeThreadRef(thread.environmentId, thread.id),
      serverConfigs,
      pendingCritical,
    );
    if (entry !== null) {
      critical.push({ thread, triggeredAt: entry.triggeredAt });
    }
  }
  critical.sort((left, right) => right.triggeredAt.localeCompare(left.triggeredAt));
  return critical.map((entry) => entry.thread);
}

export function backgroundAgentJumpIndexForEvent(event: KeyboardEvent): number | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  const index = BACKGROUND_AGENT_JUMP_SLOTS.findIndex((slot) => slot.code === event.code);
  return index >= 0 ? index : null;
}

/**
 * Installs global Alt+Shift toggle (fires on keyup only if no other key was pressed)
 * and Alt+Z/X/C/V/B/N/M direct jumps for background agents.
 */
export function installBackgroundAgentShortcuts(options: {
  readonly onToggleView: () => void;
  readonly onJumpIndex: (index: number) => boolean;
}): () => void {
  let altShiftArmed = false;

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Alt" || event.key === "Shift") {
      if (event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) {
        altShiftArmed = true;
      } else {
        altShiftArmed = false;
      }
      return;
    }
    // Any non-modifier key pressed while Alt+Shift is held cancels the bare toggle chord.
    altShiftArmed = false;

    const jumpIndex = backgroundAgentJumpIndexForEvent(event);
    if (jumpIndex !== null && options.onJumpIndex(jumpIndex)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const onKeyUp = (event: KeyboardEvent) => {
    if (!altShiftArmed) return;
    if (event.key === "Alt" || event.key === "Shift") {
      altShiftArmed = false;
      options.onToggleView();
    }
  };

  const onBlur = () => {
    altShiftArmed = false;
  };

  window.addEventListener("keydown", onKeyDown, true);
  window.addEventListener("keyup", onKeyUp, true);
  window.addEventListener("blur", onBlur);
  return () => {
    window.removeEventListener("keydown", onKeyDown, true);
    window.removeEventListener("keyup", onKeyUp, true);
    window.removeEventListener("blur", onBlur);
  };
}
