import type { AnyRouter } from "@tanstack/react-router";
import { mainAppHref } from "../sidebar/mainAppLocation";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The history entry the War Room was opened over, so leaving it lands there again. */
    warRoomOrigin?: number;
  }
}

export const WAR_ROOM_PATH = "/customer-watch";

/** Opens the War Room, or leaves it for the page it was opened over. */
export function toggleWarRoom(router: AnyRouter) {
  const { pathname, state } = router.state.location;
  if (pathname !== WAR_ROOM_PATH)
    return router.navigate({
      to: WAR_ROOM_PATH,
      search: {},
      state: { warRoomOrigin: state.__TSR_index },
    });
  // Choosing incidents inside the room keeps the origin, so the way out is a known step count.
  const steps = state.__TSR_index - (state.warRoomOrigin ?? Number.NaN);
  if (steps > 0) {
    router.history.go(-steps);
    return;
  }
  return router.navigate({ href: mainAppHref() ?? "/" });
}
