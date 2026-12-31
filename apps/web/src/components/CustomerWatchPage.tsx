import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { hasFactoryRoom } from "@t3tools/client-runtime/state/factory-board";
import type { FocusServer } from "@t3tools/client-runtime/state/focus";
import {
  findWatchItem,
  groupWatchByPhase,
  selectCustomerWatchHistory,
  selectWatchCoverage,
} from "@t3tools/client-runtime/state/war-room";
import { T, useGT } from "gt-react";
import { XIcon } from "lucide-react";
import { useState } from "react";
import { isElectron } from "../env";
import { useNowMinute } from "../hooks/useNowMinute";
import { shortcutLabelForCommand } from "../keybindings";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { focusEnvironment } from "../state/focus";
import { primaryServerKeybindingsAtom } from "../state/server";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import { SidebarInset } from "./ui/sidebar";
import { UnifiedIncidentCommandPage } from "./watch/UnifiedIncidentCommandPage";
import {
  WarRoomAllClear,
  WarRoomCoveragePill,
  WarRoomFilters,
  WarRoomRail,
  WarRoomWorkbench,
  type WarRoomFilter,
} from "./watch/WarRoom";
import { toggleWarRoom } from "./watch/navigation";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

function watchBoard(servers: readonly FocusServer[]) {
  const all = selectCustomerWatchHistory(servers);
  return {
    all,
    groups: groupWatchByPhase(all),
    coverage: selectWatchCoverage(servers),
    factory: hasFactoryRoom(servers),
    loading: servers.some((s) => s.status === "loading"),
    fresh: servers.some((s) => s.status === "live" && s.board?.sources.pager.status === "fresh"),
  };
}
const watchBoardCache = new WeakMap<readonly FocusServer[], ReturnType<typeof watchBoard>>();

/** Built once for each answer from the servers, so the minute tick and a reopened page reuse it. */
function readWatchBoard(servers: readonly FocusServer[]) {
  const cached = watchBoardCache.get(servers);
  if (cached) return cached;
  const built = watchBoard(servers);
  watchBoardCache.set(servers, built);
  return built;
}

/**
 * The War Room. With the Factory connected it is the incident command page. Without
 * it, every incident sits on a rail beside one incident on the workbench, and narrow,
 * the rail drills into the workbench.
 */
export function CustomerWatchPage() {
  const gt = useGT();
  const router = useRouter();
  const navigate = useNavigate();
  // The minute tick carries no zone. Every duration and countdown here reads it as UTC.
  const now = `${useNowMinute()}:00.000Z`;
  const { incident } = useSearch({ from: "/_chat/customer-watch" });
  const servers = useAtomValue(focusEnvironment.servers);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = shortcutLabelForCommand(keybindings, "warRoom.toggle");
  const { all, groups, coverage, factory, loading, fresh } = readWatchBoard(servers);
  const open = all.length - groups.closed.length;
  const [filter, setFilter] = useState<WarRoomFilter>("open");
  const [closedOverride, setClosedOverride] = useState<boolean | null>(null);
  // A link to a merged duplicate lands on the incident that absorbed it.
  const linked = incident ? findWatchItem(all, incident) : undefined;
  // With room for both panes the workbench is never empty while anything is open.
  const shown = linked ?? (incident ? undefined : all.find((item) => item.phase !== "closed"));
  // Closed incidents stay out of the way while anything is open, unless one was asked for.
  const closedExpanded = closedOverride ?? (open === 0 || shown?.phase === "closed");
  const select = (id: string) =>
    void navigate({
      to: "/customer-watch",
      search: { incident: id },
      // Walking the rail swaps the incident in place. Only the first drill-in adds history.
      replace: !!incident,
      state: true,
    });
  const back = () =>
    void navigate({ to: "/customer-watch", search: {}, replace: true, state: true });
  const counts: Record<WarRoomFilter, number> = {
    open,
    active_fire: groups.active_fire.length,
    on_guard: groups.on_guard.length,
    mitigated: groups.mitigated.length,
    closed: groups.closed.length,
  };
  const filters = (className: string) => (
    <WarRoomFilters value={filter} counts={counts} onChange={setFilter} className={className} />
  );
  return (
    <SidebarInset
      {...workspaceAreaProps("customer-watch", 1)}
      className="h-dvh min-h-0 overflow-hidden"
    >
      <div className="@container/war flex min-h-0 flex-1 flex-col">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <h1 className="shrink-0 text-sm font-semibold">
            <T>War Room</T>
          </h1>
          {shortcut ? (
            <Kbd variant="outline" className="shrink-0">
              {shortcut}
            </Kbd>
          ) : null}
          <WarRoomCoveragePill coverage={coverage} fresh={fresh} loading={loading} />
          <span className="min-w-0 flex-1" />
          {factory ? null : filters("hidden @5xl/war:flex")}
          <Button
            variant="ghost-muted"
            size="icon-sm"
            aria-label={gt`Close War Room`}
            onClick={() => void toggleWarRoom(router)}
          >
            <XIcon />
          </Button>
        </WorkspacePageHeader>
        {factory ? (
          // A link to an incident lands on the one the Factory opened for it.
          <UnifiedIncidentCommandPage
            requested={incident}
            alias={linked?.incident.id}
            onSelect={select}
          />
        ) : (
          <>
            <div className="shrink-0 overflow-x-auto border-b border-border px-3 py-1.5 @5xl/war:hidden">
              {filters("w-max")}
            </div>
            <div className="flex min-h-0 flex-1">
              <WarRoomRail
                groups={groups}
                filter={filter}
                selected={shown?.incident.generation}
                pinned={!!incident}
                now={now}
                loading={loading}
                closedExpanded={closedExpanded}
                onToggleClosed={() => setClosedOverride(!closedExpanded)}
                onSelect={select}
                className={cn(
                  "w-full @3xl/war:flex @3xl/war:w-80 @3xl/war:shrink-0 @3xl/war:border-e @3xl/war:border-border",
                  incident ? "hidden" : "flex",
                )}
              />
              <main
                className={cn(
                  "min-h-0 min-w-0 flex-1 flex-col @3xl/war:flex",
                  incident ? "flex" : "hidden",
                )}
              >
                {shown ? (
                  <WarRoomWorkbench
                    key={shown.incident.generation}
                    item={shown}
                    now={now}
                    onBack={back}
                  />
                ) : incident && fresh && !loading ? (
                  <div
                    role="status"
                    className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center"
                  >
                    <p className="text-sm text-secondary-label">
                      <T>This incident is no longer in the last 24 hours.</T>
                    </p>
                    <Button variant="outline" size="sm" onClick={back}>
                      <T>All incidents</T>
                    </Button>
                  </div>
                ) : (
                  <WarRoomAllClear
                    coverage={coverage}
                    fresh={fresh}
                    loading={loading}
                    closed={groups.closed.length}
                    onInspectClosed={() => {
                      setFilter("closed");
                      if (incident) back();
                    }}
                  />
                )}
              </main>
            </div>
          </>
        )}
      </div>
    </SidebarInset>
  );
}
