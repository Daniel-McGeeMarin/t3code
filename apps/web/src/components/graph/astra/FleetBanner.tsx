// oxlint-disable t3code/no-untranslated-copy -- Astra graph uses English copy.
import {
  providerCommands,
  remainingMs,
  troubledProviders,
} from "@t3tools/client-runtime/state/factory-board";
import { watchClock } from "@t3tools/client-runtime/state/war-room";
import type { FactoryGraphAction, FactoryBoardProviderHealth } from "@t3tools/contracts/factory";
import { GaugeIcon } from "lucide-react";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";

type ProviderCommand = Extract<FactoryGraphAction, { action: "provider_action" }>["providerAction"];

const statusName: Record<FactoryBoardProviderHealth["status"], string> = {
  healthy: "Healthy",
  throttled: "Throttled",
  exhausted: "Quota exhausted",
  paused: "Paused",
};
const statusTone: Record<FactoryBoardProviderHealth["status"], string> = {
  healthy: "text-muted-foreground",
  throttled: "text-warning-foreground",
  exhausted: "text-destructive-foreground",
  paused: "text-foreground/80",
};
const commandName: Record<ProviderCommand, string> = {
  pause: "Pause",
  resume: "Resume",
  reset: "Reset",
};

function Provider({
  provider,
  busy,
  readOnly,
  onCommand,
}: {
  provider: FactoryBoardProviderHealth;
  busy: boolean;
  readOnly: boolean;
  onCommand: (providerId: string, command: ProviderCommand) => void;
}) {
  const now = useNowSecond();
  const { providerId, status, resetsAt } = provider;
  const remaining = remainingMs(resetsAt, now);
  return (
    <li
      data-provider={providerId}
      data-provider-status={status}
      className="flex min-w-0 items-center gap-2 rounded-md border border-border/70 bg-card/70 py-0.5 ps-2 pe-0.5"
    >
      <bdi className="min-w-0 truncate font-medium text-foreground">{providerId}</bdi>
      <span className={cn("shrink-0 font-medium", statusTone[status])}>{statusName[status]}</span>
      {remaining !== null && resetsAt ? (
        <time dateTime={resetsAt} className="shrink-0 text-muted-foreground tabular-nums">
          {remaining === 0 ? "reset due" : `resets in ${watchClock(remaining)}`}
        </time>
      ) : null}
      <span className="flex shrink-0 items-center">
        {providerCommands(status).map((command) => (
          <Button
            key={command}
            size="micro"
            variant="ghost"
            data-provider-command={command}
            aria-label={`${commandName[command]} ${providerId}`}
            disabled={busy || readOnly}
            onClick={() => onCommand(providerId, command)}
          >
            {commandName[command]}
          </Button>
        ))}
      </span>
    </li>
  );
}

/**
 * One line for the whole fleet when a provider runs out of quota, is throttled or is
 * paused. Every task on that provider waits for the same reset, so the banner says it
 * once and no task repeats it.
 */
export function FleetBanner({
  providers,
  busy,
  readOnly = false,
  onCommand,
  className,
}: {
  providers: readonly FactoryBoardProviderHealth[] | undefined;
  busy: boolean;
  readOnly?: boolean;
  onCommand: (providerId: string, command: ProviderCommand) => void;
  className?: string;
}) {
  const troubled = troubledProviders(providers);
  if (!troubled.length) return null;
  const blocked = troubled.some((provider) => provider.status === "exhausted");
  return (
    <section
      data-fleet-banner={blocked ? "exhausted" : "degraded"}
      aria-label="Provider quota"
      className={cn(
        "flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-4 py-1.5 text-xs",
        blocked ? "border-destructive/30 bg-destructive/8" : "border-warning/30 bg-warning/8",
        className,
      )}
    >
      <h2
        className={cn(
          "flex shrink-0 items-center gap-1.5 font-semibold",
          blocked ? "text-destructive-foreground" : "text-warning-foreground",
        )}
      >
        <GaugeIcon aria-hidden className="size-3.5 shrink-0" />
        Provider quota
      </h2>
      <p className="shrink-0 text-muted-foreground">
        Work on {troubled.length === 1 ? "this provider" : "these providers"} waits fleet-wide.
      </p>
      <ul className="flex min-w-0 flex-wrap items-center gap-1.5">
        {troubled.map((provider) => (
          <Provider
            key={provider.providerId}
            provider={provider}
            busy={busy}
            readOnly={readOnly}
            onCommand={onCommand}
          />
        ))}
      </ul>
    </section>
  );
}
