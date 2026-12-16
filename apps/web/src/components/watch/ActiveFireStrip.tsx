import { useAtomValue } from "@effect/atom-react";
import { Link, useLocation } from "@tanstack/react-router";
import {
  selectCustomerWatch,
  watchStartedAt,
  type CustomerWatchItem,
} from "@t3tools/client-runtime/state/focus";
import { useGT } from "gt-react";
import { cn } from "../../lib/utils";
import { focusEnvironment } from "../../state/focus";
import { useSidebarMobile } from "../ui/sidebar";
import { OutageClock, PhaseDot } from "./WarRoom";
import { WAR_ROOM_PATH } from "./navigation";

/** A third fire is rare. Past it the strip counts instead of growing. */
const STRIP_LIMIT = 3;
const row =
  "flex h-6 min-w-0 items-center gap-2 px-2 text-xs outline-none hover:bg-(--wr-crimson)/10 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/**
 * Every active fire, pinned above the sidebar whatever tab is showing: one
 * hairline row each, and a click lands on that incident in the War Room.
 * With no fire burning it renders nothing and takes no space.
 */
export function ActiveFireStrip() {
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const inRoom = useLocation({ select: (location) => location.pathname === WAR_ROOM_PATH });
  const servers = useAtomValue(focusEnvironment.servers);
  const fires = selectCustomerWatch(servers).filter(isActiveFire);
  if (!fires.length) return null;
  const more = fires.length - STRIP_LIMIT;
  const closeSidebar = () => {
    if (isMobile) setOpenMobile(false);
  };
  // From any other page the room remembers where it was opened. Inside it, a row swaps in place.
  const entry = {
    replace: inRoom,
    state: inRoom
      ? (true as const)
      : (prev: { __TSR_index: number }) => ({ ...prev, warRoomOrigin: prev.__TSR_index }),
  };
  return (
    <nav
      aria-label={gt`Active fires`}
      data-active-fire-strip=""
      data-thread-selection-safe
      className="war-room-strip mx-1 mb-1.5 overflow-hidden rounded-md border border-(--wr-crimson)/30 bg-(--wr-crimson)/5"
    >
      <ul className="divide-y divide-(--wr-crimson)/15">
        {fires.slice(0, STRIP_LIMIT).map((item) => (
          <li key={item.incident.generation}>
            <Link
              to={WAR_ROOM_PATH}
              search={{ incident: item.incident.generation }}
              {...entry}
              data-active-fire={item.incident.generation}
              aria-label={gt`Active fire: ${{ title: item.incident.title }}. Open in the War Room`}
              className={cn(row, item.stale && "opacity-70")}
              onClick={closeSidebar}
            >
              <PhaseDot phase="active_fire" />
              <span
                className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground"
                dir="auto"
              >
                {item.incident.title}
              </span>
              <OutageClock
                since={watchStartedAt(item.incident)}
                className="shrink-0 text-2xs text-(--wr-crimson)"
              />
            </Link>
          </li>
        ))}
        {more > 0 ? (
          <li>
            <Link
              to={WAR_ROOM_PATH}
              search={{}}
              {...entry}
              className={cn(row, "text-2xs text-sidebar-muted-foreground")}
              onClick={closeSidebar}
            >
              {gt`${{ count: more }} more active in the War Room`}
            </Link>
          </li>
        ) : null}
      </ul>
    </nav>
  );
}

function isActiveFire(item: CustomerWatchItem) {
  return item.phase === "active_fire";
}
