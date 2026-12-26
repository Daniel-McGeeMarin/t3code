import type { FactoryProviderHealth } from "@t3tools/contracts/factory";
import { plural, part, T, useGT } from "gt-react";
import { useState } from "react";

import { useNowSecond } from "../../hooks/useNowSecond";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import {
  factoryProviderCooldownMs,
  factoryProviderQuickActions,
  factoryProviderStatusAfter,
  formatDurationSeconds,
  sortFactoryProviders,
  splitFactoryProviderKey,
  type FactoryProviderQuickAction,
} from "./FactorySettingsPanel.logic";
import { SettingsSection } from "./settingsLayout";

const STATUS_BADGE = {
  healthy: "success",
  throttled: "warning",
  exhausted: "error",
  paused: "outline",
} as const satisfies Record<FactoryProviderHealth["status"], string>;

function ProviderStatusBadge({ status }: { readonly status: FactoryProviderHealth["status"] }) {
  const gt = useGT();
  const label = {
    healthy: gt({ context: "provider status" })`Healthy`,
    throttled: gt({ context: "provider status" })`Throttled`,
    exhausted: gt({ context: "provider status" })`Exhausted`,
    paused: gt({ context: "provider status" })`Paused`,
  }[status];
  return <Badge variant={STATUS_BADGE[status]}>{label}</Badge>;
}

// Its own component so only the countdown renders on each second.
function ProviderCooldown({ health }: { readonly health: FactoryProviderHealth }) {
  const gt = useGT();
  const remainingMs = factoryProviderCooldownMs(health, useNowSecond());
  if (health.status === "healthy" || health.status === "paused") return null;
  return (
    <span className="tabular-nums">
      {remainingMs === null
        ? gt`Recovers on its next turn`
        : gt`Recovers in ${{ duration: formatDurationSeconds(Math.ceil(remainingMs / 1000)) }}`}
    </span>
  );
}

function ProviderHealthRow({
  health,
  pendingAction,
  actionsDisabledReason,
  onAction,
}: {
  readonly health: FactoryProviderHealth;
  readonly pendingAction: FactoryProviderQuickAction | null;
  readonly actionsDisabledReason: string | null;
  readonly onAction: (action: FactoryProviderQuickAction) => void;
}) {
  const gt = useGT();
  const { provider, model } = splitFactoryProviderKey(health.provider_id);
  const failures = health.consecutive_failures ?? 0;
  const actionLabel = (action: FactoryProviderQuickAction) =>
    action === "reset"
      ? gt({ context: "verb, clears a provider's failures" })`Reset`
      : action === "pause"
        ? gt({ context: "verb, stops routing to a provider" })`Pause`
        : gt({ context: "verb, routes to a paused provider again" })`Unpause`;
  const actionHint = (action: FactoryProviderQuickAction) =>
    action === "reset"
      ? gt`Clear the breaker and failure count for ${{ provider: health.provider_id }}`
      : action === "pause"
        ? gt`Stop routing turns to ${{ provider: health.provider_id }}`
        : gt`Route turns to ${{ provider: health.provider_id }} again`;

  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2.5 sm:px-4"
      aria-busy={pendingAction !== null}
    >
      <div className="min-w-0 flex-1 basis-56 space-y-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 truncate font-mono text-xs text-foreground">
            {provider}
            {model === null ? null : (
              <>
                <span className="text-muted-foreground">:</span>
                {model}
              </>
            )}
          </span>
          <ProviderStatusBadge
            status={
              pendingAction === null ? health.status : factoryProviderStatusAfter(pendingAction)
            }
          />
        </div>
        {failures > 0 || health.status !== "healthy" || health.last_error !== null ? (
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {failures > 0 ? (
              <span className="tabular-nums">
                {gt`${plural(
                  { count: failures },
                  {
                    one: part`${{ count: failures }} failure in a row`,
                    other: part`${{ count: failures }} failures in a row`,
                  },
                )}`}
              </span>
            ) : null}
            <ProviderCooldown health={health} />
            {health.last_error === null ? null : (
              <SharedTooltipTrigger
                render={<span className="min-w-0 max-w-full basis-full truncate sm:basis-auto" />}
                label={health.last_error}
              >
                {health.last_error}
              </SharedTooltipTrigger>
            )}
          </p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {factoryProviderQuickActions(health).map((action) => (
          <SharedTooltipTrigger
            key={action}
            label={actionsDisabledReason ?? actionHint(action)}
            render={
              <Button
                size="xs"
                variant="outline"
                aria-label={actionHint(action)}
                aria-disabled={actionsDisabledReason !== null || pendingAction !== null}
                onClick={() => {
                  if (actionsDisabledReason === null && pendingAction === null) onAction(action);
                }}
              />
            }
          >
            {pendingAction === action ? <Spinner size="xs" tone="muted" aria-hidden /> : null}
            {actionLabel(action)}
          </SharedTooltipTrigger>
        ))}
      </div>
    </li>
  );
}

export function FactoryProviderHealthSection({
  id,
  providers,
  refreshing,
  actionsDisabledReason,
  onRefresh,
  onAction,
}: {
  readonly id: string;
  readonly providers: ReadonlyArray<FactoryProviderHealth>;
  readonly refreshing: boolean;
  /** Why this connection or scope cannot act on a provider, if it cannot. */
  readonly actionsDisabledReason: string | null;
  readonly onRefresh: () => void;
  /** Resolves once the Factory's answer is on screen. */
  readonly onAction: (providerId: string, action: FactoryProviderQuickAction) => Promise<void>;
}) {
  const gt = useGT();
  const [pending, setPending] = useState<{
    readonly providerId: string;
    readonly action: FactoryProviderQuickAction;
  } | null>(null);
  const act = async (providerId: string, action: FactoryProviderQuickAction) => {
    setPending({ providerId, action });
    await onAction(providerId, action);
    setPending(null);
  };

  return (
    <SettingsSection
      id={id}
      title={gt`Provider health`}
      description={gt`Every model the Factory routes turns to. A tripped breaker skips its model until it recovers.`}
      headerAction={
        <Button size="xs" variant="ghost" aria-disabled={refreshing} onClick={onRefresh}>
          <RefreshIcon refreshing={refreshing} />
          <T context="verb, reloads provider health">Refresh</T>
        </Button>
      }
    >
      {providers.length === 0 ? (
        <p className="px-3 py-3 text-sm text-muted-foreground sm:px-4">
          <T>No provider has run a Factory turn yet.</T>
        </p>
      ) : (
        <ul className="divide-y divide-border/50" aria-label={gt`Provider health`}>
          {sortFactoryProviders(providers).map((health) => (
            <ProviderHealthRow
              key={health.provider_id}
              health={health}
              pendingAction={pending?.providerId === health.provider_id ? pending.action : null}
              actionsDisabledReason={actionsDisabledReason}
              onAction={(action) => void act(health.provider_id, action)}
            />
          ))}
        </ul>
      )}
    </SettingsSection>
  );
}
