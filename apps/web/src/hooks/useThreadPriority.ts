import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useMessages, msg } from "gt-react";
import { create } from "zustand";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useUiStateStore, type ThreadPriority } from "../uiStateStore";

interface PendingThreadPriorityStore {
  readonly overrides: Readonly<Record<string, boolean>>;
  readonly setOverride: (threadKey: string, isHigh: boolean) => void;
  readonly clearOverride: (threadKey: string) => void;
}

const usePendingThreadPriorityStore = create<PendingThreadPriorityStore>((set) => ({
  overrides: {},
  setOverride: (threadKey, isHigh) =>
    set((state) => ({
      overrides: { ...state.overrides, [threadKey]: isHigh },
    })),
  clearOverride: (threadKey) =>
    set((state) => {
      if (!(threadKey in state.overrides)) return state;
      const next = { ...state.overrides };
      delete next[threadKey];
      return { overrides: next };
    }),
}));

export function resolveThreadHighPriority(
  ref: ScopedThreadRef,
  serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>,
  localPriorityById: Readonly<Record<string, "high">>,
  pendingOverrides: Readonly<Record<string, boolean>>,
): boolean {
  const key = scopedThreadKey(ref);
  if (key in pendingOverrides) {
    return pendingOverrides[key] === true;
  }
  const serverConfig = serverConfigs.get(ref.environmentId);
  if (serverConfig !== undefined) {
    return serverConfig.settings.highPriorityThreads?.[ref.threadId] === true;
  }
  return localPriorityById[key] === "high";
}

export function readThreadHighPriority(ref: ScopedThreadRef): boolean {
  const key = scopedThreadKey(ref);
  const pending = usePendingThreadPriorityStore.getState().overrides;
  if (key in pending) {
    return pending[key] === true;
  }
  const serverConfig = appAtomRegistry.get(serverEnvironment.configValueAtom(ref.environmentId));
  if (serverConfig !== null) {
    return serverConfig.settings.highPriorityThreads?.[ref.threadId] === true;
  }
  return useUiStateStore.getState().threadPriorityById[key] === "high";
}

export function useIsThreadHighPriority(ref: ScopedThreadRef): boolean {
  const key = scopedThreadKey(ref);
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(ref.environmentId));
  const pendingOverride = usePendingThreadPriorityStore((state) => state.overrides[key]);
  const localHigh = useUiStateStore((state) => state.threadPriorityById[key] === "high");
  if (pendingOverride !== undefined) {
    return pendingOverride;
  }
  if (serverConfig !== null) {
    return serverConfig.settings.highPriorityThreads?.[ref.threadId] === true;
  }
  return localHigh;
}

export function usePendingThreadPriorityOverrides(): Readonly<Record<string, boolean>> {
  return usePendingThreadPriorityStore((state) => state.overrides);
}

export function useThreadPriorityActions() {
  const m = useMessages();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });

  const setPriority = (
    ref: ScopedThreadRef,
    priority: ThreadPriority,
    options?: { readonly showUndo?: boolean },
  ) => {
    const key = scopedThreadKey(ref);
    const previousPriority: ThreadPriority = readThreadHighPriority(ref) ? "high" : "default";
    const isHigh = priority === "high";
    usePendingThreadPriorityStore.getState().setOverride(key, isHigh);
    useUiStateStore.getState().setThreadPriority(key, priority);
    void updateSettings({
      environmentId: ref.environmentId,
      input: {
        patch: {
          highPriorityThreads: {
            [ref.threadId]: isHigh ? true : null,
          },
        },
      },
    }).finally(() => {
      usePendingThreadPriorityStore.getState().clearOverride(key);
    });
    if (options?.showUndo !== false && previousPriority !== priority) {
      let toastId: ReturnType<typeof toastManager.add> | undefined;
      toastId = toastManager.add(
        stackedThreadToast({
          type: "info",
          title: isHigh ? m(msg("Marked High Priority")) : m(msg("Removed High Priority")),
          timeout: 5_000,
          actionProps: {
            children: m(msg("Undo")),
            onClick: () => {
              if (toastId !== undefined) toastManager.close(toastId);
              setPriority(ref, previousPriority, { showUndo: false });
            },
          },
        }),
      );
    }
  };

  const togglePriority = (ref: ScopedThreadRef) => {
    setPriority(ref, readThreadHighPriority(ref) ? "default" : "high");
  };

  return { setPriority, togglePriority };
}
