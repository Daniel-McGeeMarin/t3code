import { useSyncExternalStore } from "react";

export type MobileThreadListView = "threads" | "background-agents";

let currentView: MobileThreadListView = "threads";
const listeners = new Set<() => void>();

export function setMobileThreadListView(next: MobileThreadListView): void {
  if (currentView === next) return;
  currentView = next;
  for (const listener of listeners) listener();
}

export function useMobileThreadListView(): readonly [
  MobileThreadListView,
  (next: MobileThreadListView) => void,
] {
  const view = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => currentView,
    () => currentView,
  );
  return [view, setMobileThreadListView] as const;
}
