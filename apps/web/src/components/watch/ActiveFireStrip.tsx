import { useAtomValue } from "@effect/atom-react";
import { fleetEmergencies } from "@t3tools/client-runtime/state/factory-board";
import { Link, useLocation } from "@tanstack/react-router";
import {
  selectCustomerWatch,
  watchStartedAt,
  type CustomerWatchItem,
} from "@t3tools/client-runtime/state/war-room";
import { useGT } from "gt-react";
import { cn } from "../../lib/utils";
import { focusEnvironment } from "../../state/focus";
import { useWatchActions } from "../../hooks/useWatchActions";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useSidebarMobile } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { OutageClock, PhaseDot } from "./WarRoom";
import { WAR_ROOM_PATH } from "./navigation";

/** A third fire is rare. Past it the strip counts instead of growing. */
const STRIP_LIMIT = 3;
const row =
  "flex min-h-7 min-w-0 items-center gap-1.5 px-2 text-xs outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

/**
 * Every active fire, pinned above the sidebar whatever tab is showing: one
 * hairline row each, and a click opens that incident's chat. The War Room has
 * its own tab and shortcut. With no fire burning it renders nothing and takes no space.
 */
export function ActiveFireStrip() {
  const gt = useGT();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const inRoom = useLocation({ select: (location) => location.pathname === WAR_ROOM_PATH });
  const servers = useAtomValue(focusEnvironment.servers);
  // A live Factory owns the whole HUD, including the empty state after dismissal.
  if (
    servers.some(
      ({ status, board }) =>
        status === "live" &&
        (!!board?.incidentFeed || (board?.factoryHealth?.connected ?? !!board?.board)),
    )
  )
    return null;
  const shown = new Set(fleetEmergencies(servers).map(({ task }) => task.incidentKey));
  const fires = selectCustomerWatch(servers).filter(
    (item) => item.phase === "active_fire" && !shown.has(item.incident.id),
  );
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
      className="mx-1 mb-1.5 overflow-hidden rounded-md border border-sidebar-border bg-sidebar-foreground/3"
    >
      <ul className="divide-y divide-sidebar-border/70">
        {fires.slice(0, STRIP_LIMIT).map((item) => (
          <FireRow key={item.incident.generation} item={item} />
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

function FireRow({ item }: { item: CustomerWatchItem }) {
  const gt = useGT();
  const actions = useWatchActions(item);
  const { incident } = item;
  const opening = actions.busy === "incident_chat";
  const hint = actions.canChat ? gt`Open incident chat` : gt`Open in the War Room`;
  return (
    <li>
      <SharedTooltipTrigger
        label={hint}
        side="right"
        render={
          <button
            type="button"
            data-active-fire={incident.generation}
            aria-label={
              actions.canChat
                ? gt`Active fire: ${{ title: incident.title }}. Open incident chat`
                : gt`Active fire: ${{ title: incident.title }}. Open in the War Room`
            }
            aria-busy={opening || undefined}
            disabled={actions.busy !== null}
            className={cn(row, "w-full cursor-pointer text-start", item.stale && "opacity-70")}
            // A chat that cannot be started still leaves the incident one click away.
            onClick={() =>
              void actions.openChat().then((ok) => (ok ? undefined : actions.history()))
            }
          />
        }
      >
        {opening ? <Spinner className="size-3 shrink-0" /> : <PhaseDot phase="active_fire" />}
        <span className="shrink-0 text-2xs font-medium text-sidebar-muted-foreground">{gt`Incident`}</span>
        <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground" dir="auto">
          {incident.title}
        </span>
        <OutageClock
          since={watchStartedAt(incident)}
          className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums"
        />
      </SharedTooltipTrigger>
    </li>
  );
}
