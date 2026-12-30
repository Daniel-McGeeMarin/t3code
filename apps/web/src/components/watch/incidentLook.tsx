import {
  incidentDowntimeMetrics,
  incidentServerNow,
  incidentStatusLabel,
  type IncidentClock,
} from "@t3tools/client-runtime/state/incident-command";
import type { ProductionHealthStatus, UnifiedIncident } from "@t3tools/contracts/factory";
import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

/** Red is an outage, amber is reduced or held, live is healthy or in progress. */
export type IncidentTone = "critical" | "attention" | "live" | "neutral";

export const incidentStatusTone: Record<UnifiedIncident["status"], IncidentTone> = {
  stalled: "critical",
  degraded: "attention",
  contained: "attention",
  recovered: "live",
};

export const productionStatusTone: Record<ProductionHealthStatus, IncidentTone> = {
  stalled: "critical",
  degraded: "attention",
  healthy: "live",
  unknown: "neutral",
};

/** Set once on the page root. Dark is graphite whatever black the app canvas uses. */
export const incidentTheme = cn(
  "[--incident-ground:var(--background)] [--incident-line:var(--border)] [--incident-panel:var(--card)]",
  "[--incident-edge:#a3a7a5] [--incident-live:#2f6f65] [--incident-well:var(--muted)]",
  "dark:[--incident-ground:#111211] dark:[--incident-line:rgb(255_255_255/0.1)] dark:[--incident-panel:#181a19]",
  "dark:[--incident-edge:#5f6361] dark:[--incident-live:#6eb8ac] dark:[--incident-well:#1f2220]",
);

export const toneText: Record<IncidentTone, string> = {
  critical: "text-status-critical",
  attention: "text-status-attention",
  live: "text-(--incident-live)",
  neutral: "text-foreground",
};

const toneDot: Record<IncidentTone, string> = {
  critical: "bg-status-critical",
  attention: "bg-status-attention",
  live: "bg-(--incident-live)",
  neutral: "border border-muted-foreground",
};

const tonePill: Record<IncidentTone, string> = {
  critical: "border-status-critical/40 bg-status-critical/10 text-status-critical",
  attention: "border-status-attention/40 bg-status-attention/10 text-status-attention",
  live: "border-(--incident-live)/40 bg-(--incident-live)/10 text-(--incident-live)",
  neutral: "border-(--incident-line) text-secondary-label",
};

export function ToneDot({ tone, className }: { tone: IncidentTone; className?: string }) {
  return (
    <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", toneDot[tone], className)} />
  );
}

export function IncidentPill({
  tone = "neutral",
  className,
  children,
  ...props
}: React.ComponentProps<"span"> & { tone?: IncidentTone; children: ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex h-5 max-w-full shrink-0 items-center gap-1.5 rounded-sm border px-1.5 text-2xs font-medium whitespace-nowrap",
        tonePill[tone],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}

export function IncidentStatusPill({ status }: { status: UnifiedIncident["status"] }) {
  const tone = incidentStatusTone[status];
  return (
    <IncidentPill tone={tone} data-incident-status={status} className="font-semibold">
      <ToneDot tone={tone} className={status === "stalled" ? "war-room-ember" : ""} />
      {incidentStatusLabel(status)}
    </IncidentPill>
  );
}

export { incidentServerNow as serverNow, type IncidentClock };

export const downtimeAt = (incident: UnifiedIncident, clock: IncidentClock, nowMs: number) =>
  incidentDowntimeMetrics(incident, nowMs, {
    serverTimeIso: clock.serverTime,
    fetchedAtMs: clock.fetchedAtMs,
  });

export const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;
