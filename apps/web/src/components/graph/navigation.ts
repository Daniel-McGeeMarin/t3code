import type { AnyRouter } from "@tanstack/react-router";

declare module "@tanstack/react-router" {
  interface HistoryState {
    graphOrigin?: number;
    /** Escape from a task opened in chat goes back until another selection is made. */
    graphReturnOnEscape?: boolean;
  }
}

/** Node changes replace the current entry so returning takes a single keystroke. */
export function toggleTaskGraph(router: AnyRouter) {
  const location = router.state.location;
  if (location.pathname !== "/graph") {
    return router.navigate({
      to: "/graph",
      search: {},
      state: { graphOrigin: location.state.__TSR_index },
    });
  }
  if (location.state.graphOrigin === location.state.__TSR_index - 1) {
    router.history.back();
    return;
  }
  return router.navigate({ to: "/", replace: true });
}
