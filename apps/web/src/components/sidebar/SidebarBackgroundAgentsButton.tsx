import { useAtomValue } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import { BotIcon } from "lucide-react";
import { memo } from "react";
import { useGT } from "gt-react";

import {
  useBackgroundAgentsView,
  usePendingBackgroundOverrides,
  usePendingCriticalOverrides,
} from "../../hooks/useBackgroundAgents";
import { cn } from "../../lib/utils";
import { useServerConfigs } from "../../state/entities";
import { environmentSummaries } from "../../state/presentation";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { isSidebarUtilityPage, useNavigateToMainApp } from "./mainAppLocation";

export const SidebarBackgroundAgentsButton = memo(function SidebarBackgroundAgentsButton() {
  const gt = useGT();
  const { isBackgroundView, setSidebarView, toggleSidebarView } = useBackgroundAgentsView();
  const pendingBackground = usePendingBackgroundOverrides();
  const pendingCritical = usePendingCriticalOverrides();
  const environmentIds = useAtomValue(environmentSummaries.environmentIdsAtom);
  const serverConfigs = useServerConfigs();
  const navigateToMainApp = useNavigateToMainApp();
  const { setOpen } = useSidebar();
  const isOnUtilityPage = useLocation({
    select: (location) => isSidebarUtilityPage(location.pathname),
  });

  let backgroundCount = 0;
  let hasCriticalBackground = false;
  for (const environmentId of environmentIds) {
    const settings = serverConfigs.get(environmentId)?.settings;
    if (!settings) continue;
    const bgIds = new Set<string>(Object.keys(settings.backgroundAgentThreads ?? {}));
    for (const [key, value] of Object.entries(pendingBackground)) {
      if (!key.startsWith(`${environmentId}:`)) continue;
      const threadId = key.slice(environmentId.length + 1);
      if (value === null) bgIds.delete(threadId);
      else bgIds.add(threadId);
    }
    backgroundCount += bgIds.size;
    for (const threadId of bgIds) {
      const key = `${environmentId}:${threadId}`;
      const isCritical =
        key in pendingCritical
          ? pendingCritical[key] !== null
          : settings.criticalPriorityThreads?.[threadId] !== undefined;
      if (isCritical) {
        hasCriticalBackground = true;
      }
    }
  }

  const label = gt("Background agents (Alt+Shift)");
  const handleClick = () => {
    setOpen(true);
    if (isOnUtilityPage) {
      setSidebarView("background-agents");
      void navigateToMainApp();
      return;
    }
    toggleSidebarView();
  };

  return (
    <SidebarMenuItem className="shrink-0">
      <SharedTooltipTrigger
        render={
          <SidebarMenuButton
            aria-label={label}
            aria-pressed={isBackgroundView && !isOnUtilityPage}
            isActive={isBackgroundView && !isOnUtilityPage}
            onClick={handleClick}
            size="icon"
            data-testid="sidebar-background-agents-tab"
            className={cn(
              "relative",
              hasCriticalBackground && "text-red-500 hover:text-red-400",
            )}
          >
            <BotIcon />
            {hasCriticalBackground ? (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 size-2 rounded-full bg-red-500 animate-ping"
              />
            ) : backgroundCount > 0 ? (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-sidebar-accent px-0.5 text-[9px] font-medium tabular-nums text-sidebar-foreground ring-1 ring-sidebar-border"
              >
                {backgroundCount > 9 ? "9+" : backgroundCount}
              </span>
            ) : null}
          </SidebarMenuButton>
        }
        label={label}
      />
    </SidebarMenuItem>
  );
});
