import { plural, part, useGT } from "gt-react";
import {
  HandshakeIcon,
  HeartPulseIcon,
  InboxIcon,
  LayersIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UnplugIcon,
  WaypointsIcon,
} from "lucide-react";
import { memo, useEffect, type ReactNode } from "react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { Button, type ButtonVariant } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { deriveStripPills, type OpsTab, type PillTone, type StripPills } from "./factory.logic";
import { openLineageTree, openOpsDrawer, refreshFactoryOps, useFactoryOps } from "./factoryStore";

const POLL_INTERVAL_MS = 30_000;
/** A server without the factory backend is asked again only every tenth tick. */
const UNAVAILABLE_PROBE_EVERY = 10;

const VARIANT_BY_TONE: Record<PillTone, ButtonVariant> = {
  quiet: "ghost-muted",
  clear: "ghost-muted",
  attention: "outline",
  warning: "warning-outline",
  error: "destructive-outline",
};

const firing = (tone: PillTone) => tone !== "quiet" && tone !== "clear";

function useFactoryOpsPolling(): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the ops snapshot has no push channel, so it is polled while the page is visible
  useEffect(() => {
    let ticks = 0;
    const read = () => {
      if (document.visibilityState === "hidden") return;
      ticks += 1;
      const unavailable = useFactoryOps.getState().availability === "unavailable";
      if (unavailable && ticks % UNAVAILABLE_PROBE_EVERY !== 0) return;
      void refreshFactoryOps();
    };
    void refreshFactoryOps();
    const timer = setInterval(read, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", read);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, []);
}

function StripPill(props: {
  readonly name: string;
  readonly tone: PillTone;
  readonly icon: ReactNode;
  /** Shown only while the pill carries a signal; a quiet pill is its icon and number. */
  readonly label?: string;
  readonly value?: string | number | null;
  readonly tooltip: string;
  readonly onClick: () => void;
}) {
  const showLabel = props.label !== undefined && firing(props.tone);
  const hasValue = props.value !== null && props.value !== undefined;
  return (
    <SharedTooltipTrigger
      render={
        <Button
          variant={VARIANT_BY_TONE[props.tone]}
          // A pill with nothing to say is only its glyph, so a healthy strip fits one line.
          size={showLabel || hasValue ? "micro" : "icon-micro"}
          aria-label={props.tooltip}
          data-factory-pill={props.name}
          data-tone={props.tone}
          onClick={props.onClick}
        />
      }
      label={props.tooltip}
      side="top"
    >
      {props.icon}
      {showLabel ? <span>{props.label}</span> : null}
      {hasValue ? (
        <span
          className={
            props.tone === "clear" ? "text-success-foreground tabular-nums" : "tabular-nums"
          }
        >
          {props.value}
        </span>
      ) : null}
    </SharedTooltipTrigger>
  );
}

export function AmbientCommandStripView(props: {
  readonly pills: StripPills;
  /** Why the newest read failed, while the pills show an older snapshot. */
  readonly staleReason: string | null;
  readonly onOpenTab: (tab: OpsTab) => void;
  readonly onOpenLineage: () => void;
}) {
  const gt = useGT();
  const { pills } = props;
  const incidents = pills.incidents.count;
  const incidentsTooltip =
    pills.incidents.tone === "clear"
      ? gt`No active incidents`
      : pills.incidents.tone === "error"
        ? gt`${plural(
            { count: incidents },
            {
              one: part`${{ count: incidents }} incident, not contained`,
              other: part`${{ count: incidents }} incidents, not all contained`,
            },
          )}`
        : pills.incidents.tone === "warning"
          ? gt`${plural(
              { count: incidents },
              {
                one: part`${{ count: incidents }} incident held by a hot patch, permanent fix pending`,
                other: part`${{ count: incidents }} incidents held by hot patches, permanent fix pending`,
              },
            )}`
          : gt`${plural(
              { count: incidents },
              {
                one: part`${{ count: incidents }} incident contained`,
                other: part`${{ count: incidents }} incidents contained`,
              },
            )}`;
  const needsYou = pills.needsYou.count;
  const ben = pills.ben.count;
  const health = pills.health.count;
  const degraded = pills.degradedSources.length > 0 || props.staleReason !== null;
  const degradedTooltip =
    props.staleReason !== null
      ? gt`Showing the last good snapshot. The newest update failed: ${{ reason: props.staleReason }}`
      : gt`Partial data. No answer from: ${{ sources: pills.degradedSources.join(", ") }}`;
  return (
    <div
      role="toolbar"
      aria-label={gt`Operations`}
      data-factory-strip={
        degraded ? "degraded" : firing(pills.incidents.tone) ? "incident" : "healthy"
      }
      className="@container mx-(--sidebar-row-content-inset) flex shrink-0 flex-wrap items-center gap-x-0.5 gap-y-1"
    >
      <StripPill
        name="incidents"
        tone={pills.incidents.tone}
        icon={
          firing(pills.incidents.tone) ? (
            <TriangleAlertIcon />
          ) : (
            <ShieldCheckIcon className="text-success-foreground/70" />
          )
        }
        label={gt`Incidents`}
        value={incidents}
        tooltip={incidentsTooltip}
        onClick={() => props.onOpenTab("incidents")}
      />
      <StripPill
        name="needs-you"
        tone={pills.needsYou.tone}
        icon={<InboxIcon />}
        label={gt`Needs you`}
        value={needsYou > 0 ? needsYou : null}
        tooltip={
          needsYou === 0
            ? gt`Nothing needs you`
            : gt`${plural(
                { count: needsYou },
                {
                  one: part`${{ count: needsYou }} decision needs you`,
                  other: part`${{ count: needsYou }} decisions need you`,
                },
              )}`
        }
        onClick={() => props.onOpenTab("needsYou")}
      />
      <StripPill
        name="ben"
        tone={pills.ben.tone}
        icon={<HandshakeIcon />}
        // oxlint-disable-next-line t3code/no-untranslated-copy -- a person's name
        label="Ben"
        value={ben > 0 ? ben : null}
        tooltip={
          ben === 0
            ? gt`No open handoffs with Ben`
            : gt`${plural(
                { count: ben },
                {
                  one: part`${{ count: ben }} open handoff with Ben`,
                  other: part`${{ count: ben }} open handoffs with Ben`,
                },
              )}`
        }
        onClick={() => props.onOpenTab("handoffs")}
      />
      <StripPill
        name="health"
        tone={pills.health.tone}
        icon={<HeartPulseIcon />}
        label={gt`VIP / Health`}
        value={health > 0 ? health : null}
        tooltip={
          health === 0
            ? gt`Customers healthy, no VIP sign-ons waiting`
            : gt`${plural(
                { count: health },
                {
                  one: part`${{ count: health }} customer or VIP item needs attention`,
                  other: part`${{ count: health }} customer or VIP items need attention`,
                },
              )}`
        }
        onClick={() => props.onOpenTab("health")}
      />
      <StripPill
        name="slots"
        tone={pills.slots.tone}
        icon={<LayersIcon />}
        label={gt`Slots`}
        value={`${pills.slots.used}/${pills.slots.cap}`}
        tooltip={gt`${{ used: pills.slots.used }} of ${{ cap: pills.slots.cap }} attention slots in use`}
        onClick={() => props.onOpenTab("handoffs")}
      />
      {degraded ? (
        <StripPill
          name="degraded"
          tone="warning"
          icon={<UnplugIcon />}
          tooltip={degradedTooltip}
          onClick={() => void refreshFactoryOps()}
        />
      ) : null}
      <span className="ml-auto flex">
        <SharedTooltipTrigger
          render={
            <Button
              variant="ghost-muted"
              size="micro"
              aria-label={gt`Lineage`}
              data-factory-pill="lineage"
              onClick={props.onOpenLineage}
            />
          }
          label={gt`Lineage: every thread, open and settled, as one family tree`}
          side="top"
        >
          <WaypointsIcon />
          <span className="hidden @[15rem]:inline">{gt`Lineage`}</span>
        </SharedTooltipTrigger>
      </span>
    </div>
  );
}

/**
 * The always-on ops summary in the sidebar footer. It is one row of muted glyphs while nothing
 * is wrong, and it is absent on a server that has no factory backend.
 */
export const AmbientCommandStrip = memo(function AmbientCommandStrip() {
  useFactoryOpsPolling();
  const snapshot = useFactoryOps((state) => state.snapshot);
  const staleReason = useFactoryOps((state) => state.staleReason);
  // Deadlines turn a pill amber on the minute they pass.
  const now = Date.parse(`${useNowMinute()}:00Z`);
  if (snapshot === null) return null;
  return (
    <AmbientCommandStripView
      pills={deriveStripPills(snapshot, now)}
      staleReason={staleReason}
      onOpenTab={openOpsDrawer}
      onOpenLineage={openLineageTree}
    />
  );
});
