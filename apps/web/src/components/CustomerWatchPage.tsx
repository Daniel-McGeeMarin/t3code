import { useAtomValue } from "@effect/atom-react";
import { useSearch } from "@tanstack/react-router";
import {
  findWatchItem,
  groupWatchByPhase,
  selectCustomerWatchHistory,
  selectWatchHealth,
  watchPhases,
} from "@t3tools/client-runtime/state/focus";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, ShieldAlertIcon, ShieldCheckIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { isElectron } from "../env";
import { useNowMinute } from "../hooks/useNowMinute";
import { cn } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { focusEnvironment } from "../state/focus";
import { useNavigateToMainApp } from "./sidebar/mainAppLocation";
import { Button } from "./ui/button";
import { SidebarInset } from "./ui/sidebar";
import { WarRoomCard, WarRoomGroupLabel, WarRoomHealthPill } from "./watch/WarRoom";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

export function CustomerWatchPage() {
  const gt = useGT();
  const back = useNavigateToMainApp();
  const now = useNowMinute();
  const { incident } = useSearch({ from: "/_chat/customer-watch" });
  const servers = useAtomValue(focusEnvironment.servers);
  const all = selectCustomerWatchHistory(servers);
  const groups = groupWatchByPhase(all);
  const health = selectWatchHealth(servers);
  // A link to a merged duplicate lands on the incident that absorbed it.
  const selected = incident ? findWatchItem(all, incident) : undefined;
  const open = all.length - groups.closed.length;
  const [closedOverride, setClosedOverride] = useState<boolean | null>(null);
  // Closed incidents stay out of the way while anything is open, unless one was asked for.
  const closedExpanded = closedOverride ?? (open === 0 || selected?.phase === "closed");
  const loading = servers.some((s) => s.status === "loading");
  const fresh = servers.some(
    (s) => s.status === "live" && s.board?.sources.pager.status === "fresh",
  );
  return (
    <SidebarInset
      {...workspaceAreaProps("customer-watch", 1)}
      className="h-dvh min-h-0 overflow-hidden"
    >
      <WorkspacePageHeader electron={isElectron} className="border-b border-border/70">
        <ShieldAlertIcon aria-hidden className="size-4 text-muted-foreground" />
        <h1 className="truncate text-sm font-medium">
          <T>War Room</T>
        </h1>
        <span className="flex min-w-0 flex-1 items-center">
          {health ? <WarRoomHealthPill health={health} detail /> : null}
        </span>
        <Button
          variant="ghost-muted"
          size="icon-sm"
          aria-label={gt`Close War Room`}
          onClick={() => void back()}
        >
          <XIcon />
        </Button>
      </WorkspacePageHeader>
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto max-w-4xl space-y-7 px-4 py-6 sm:px-8">
          {!fresh ? (
            <p role="status" className="text-sm text-muted-foreground">
              {loading
                ? gt`Loading incidents…`
                : gt`Connect to a live server to verify incident status.`}
            </p>
          ) : null}
          {incident && fresh && !loading && !selected ? (
            <p role="status" className="text-sm text-muted-foreground">
              <T>This incident is no longer in the last 24 hours.</T>
            </p>
          ) : null}
          {fresh && open === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-dashed border-border px-4 py-5 text-sm text-muted-foreground">
              <ShieldCheckIcon
                className={cn(
                  "size-4 shrink-0",
                  health ? "text-status-attention" : "text-success-foreground",
                )}
              />
              {health ? (
                <T>No active incidents reported. Detector coverage is reduced.</T>
              ) : (
                <T>No active incidents</T>
              )}
            </div>
          ) : null}
          {watchPhases.map((phase) => {
            const items = groups[phase];
            if (!items.length) return null;
            const collapsed = phase === "closed" && !closedExpanded;
            return (
              <section key={phase} data-war-room-group={phase} className="space-y-3">
                {phase === "closed" ? (
                  <h2>
                    <button
                      type="button"
                      aria-expanded={closedExpanded}
                      className="flex cursor-pointer items-center gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                      onClick={() => setClosedOverride(!closedExpanded)}
                    >
                      <ChevronDownIcon
                        aria-hidden
                        className={cn(
                          "size-3 text-muted-foreground",
                          !closedExpanded && "-rotate-90",
                        )}
                      />
                      <WarRoomGroupLabel phase={phase} count={items.length} />
                      <span className="text-2xs text-muted-foreground">
                        <T>Last 24 hours</T>
                      </span>
                    </button>
                  </h2>
                ) : (
                  <h2>
                    <WarRoomGroupLabel phase={phase} count={items.length} />
                  </h2>
                )}
                {collapsed
                  ? null
                  : items.map((item) => (
                      <WarRoomCard
                        key={item.incident.generation + ":" + item.incident.evidenceRev}
                        item={item}
                        now={now}
                        density="page"
                        selected={selected?.incident.generation === item.incident.generation}
                      />
                    ))}
              </section>
            );
          })}
        </div>
      </div>
    </SidebarInset>
  );
}
