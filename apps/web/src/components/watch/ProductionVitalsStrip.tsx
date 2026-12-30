// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import {
  formatDurationSeconds,
  formatRelativeAge,
  replicaParitySummary,
  type ReplicaParitySummary,
} from "@t3tools/client-runtime/state/incident-command";
import type { ProductionHealthSnapshot } from "@t3tools/contracts/factory";
import { ChevronDownIcon } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { useNowSecond } from "../../hooks/useNowSecond";
import { cn } from "../../lib/utils";
import {
  IncidentPill,
  plural,
  productionStatusTone,
  serverNow,
  ToneDot,
  toneText,
  type IncidentClock,
  type IncidentTone,
} from "./incidentLook";

type Detail = "queries" | "replicas";

const parityTone: Record<ReplicaParitySummary["state"], IncidentTone> = {
  converged: "live",
  drifted: "critical",
  single: "neutral",
  unknown: "neutral",
};

const count = (value: number | null) => (value === null ? "--" : value.toLocaleString("en-US"));

function ReportAge({ observedAt, clock }: { observedAt: string | null; clock: IncidentClock }) {
  const now = useNowSecond();
  const age = formatRelativeAge(observedAt, serverNow(clock, now));
  return <span className="tabular-nums">{observedAt ? `Updated ${age}` : age}</span>;
}

export function Vital({
  id,
  label,
  tone = "neutral",
  value,
  compact = false,
  children,
}: {
  id: string;
  label: string;
  tone?: IncidentTone;
  value: ReactNode;
  /** Two short lines instead of three, for a strip above a page that has more to show. */
  compact?: boolean;
  children?: ReactNode;
}) {
  return (
    <div
      data-vital={id}
      data-tone={tone}
      className={cn(
        "min-w-0 bg-(--incident-panel)",
        compact
          ? "grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 px-3 py-1.5"
          : "flex flex-col gap-1 px-4 py-3",
      )}
    >
      <dt className={cn("text-xs text-secondary-label", compact && "truncate leading-5")}>
        {label}
      </dt>
      <dd
        className={cn(
          "flex min-w-0 items-center font-mono font-medium tabular-nums",
          compact ? "text-sm/5" : "min-h-6 text-base/6",
          toneText[tone],
        )}
      >
        {value}
      </dd>
      <dd
        className={cn(
          "min-w-0 text-2xs/4 text-secondary-label",
          compact ? "col-span-2 truncate" : "flex flex-wrap items-center gap-1",
        )}
      >
        {children}
      </dd>
    </div>
  );
}

function DetailToggle({
  open,
  controls,
  label,
  onToggle,
  children,
}: {
  open: boolean;
  controls: string;
  label: string;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      aria-label={label}
      className="-mx-1.5 flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm px-1.5 text-start outline-none hover:bg-foreground/6 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      onClick={onToggle}
    >
      <span className="truncate">{children}</span>
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
          open && "rotate-180",
        )}
      />
    </button>
  );
}

const headCell = "py-1.5 pe-6 text-start font-medium text-secondary-label";
const bodyCell = "py-1.5 pe-6 align-top";

function SlowQueries({ production }: { production: ProductionHealthSnapshot }) {
  const { slowQueries, stalledRegions } = production;
  return (
    <>
      {stalledRegions.length ? (
        <p className="mb-2 text-xs text-secondary-label">
          Stalled regions:{" "}
          <span className="font-mono text-foreground">{stalledRegions.join(", ")}</span>
        </p>
      ) : null}
      {slowQueries.length ? (
        <table className="w-full max-w-3xl text-xs">
          <thead>
            <tr className="border-b border-(--incident-line)">
              <th className={headCell}>Query</th>
              <th className={headCell}>Region</th>
              <th className={cn(headCell, "text-end")}>Duration</th>
              <th className={cn(headCell, "pe-0 text-end")}>Count</th>
            </tr>
          </thead>
          <tbody>
            {slowQueries.map((query) => (
              <tr
                key={`${query.name}:${query.region ?? ""}`}
                className="border-b border-(--incident-line) font-mono last:border-0"
              >
                <td className={cn(bodyCell, "wrap-anywhere")}>{query.name}</td>
                <td className={bodyCell}>{query.region ?? "--"}</td>
                <td className={cn(bodyCell, "text-end tabular-nums")}>
                  {formatDurationSeconds(query.durationSeconds)}
                </td>
                <td className={cn(bodyCell, "pe-0 text-end tabular-nums")}>
                  {count(query.count ?? null)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </>
  );
}

function Replicas({ production }: { production: ProductionHealthSnapshot }) {
  const { replicas } = production;
  const leader = replicas.find((replica) => replica.role === "leader") ?? replicas[0];
  return (
    <table className="w-full max-w-3xl text-xs">
      <thead>
        <tr className="border-b border-(--incident-line)">
          <th className={headCell}>Replica</th>
          <th className={headCell}>Role</th>
          <th className={headCell}>Version</th>
          <th className={cn(headCell, "pe-0")}>Ready</th>
        </tr>
      </thead>
      <tbody>
        {replicas.map((replica) => (
          <tr
            key={replica.name}
            data-replica={replica.name}
            className="border-b border-(--incident-line) last:border-0"
          >
            <td className={cn(bodyCell, "font-mono wrap-anywhere")}>{replica.name}</td>
            <td className={bodyCell}>{replica.role}</td>
            <td
              className={cn(
                bodyCell,
                "font-mono wrap-anywhere",
                replica.version !== leader?.version && toneText.critical,
              )}
            >
              {replica.version || "unknown"}
            </td>
            <td className={cn(bodyCell, "pe-0")}>
              <span className="inline-flex items-center gap-1.5">
                <ToneDot
                  tone={
                    replica.ready === undefined ? "neutral" : replica.ready ? "live" : "critical"
                  }
                />
                {replica.ready === undefined ? "Unknown" : replica.ready ? "Ready" : "Not ready"}
              </span>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Production as one hairline strip. Queries and replicas open their rows in place below it. */
export function ProductionVitalsStrip({
  production,
  clock,
}: {
  production: ProductionHealthSnapshot;
  clock: IncidentClock;
}) {
  const detailId = useId();
  const [detail, setDetail] = useState<Detail | null>(null);
  const { runningVms, queuedJobs, stalledRegions, slowQueries, replicas } = production;
  const parity = replicaParitySummary(production);
  const starved = runningVms === 0 && (queuedJobs ?? 0) > 0;
  const hasQueries = slowQueries.length > 0 || stalledRegions.length > 0;
  const open =
    (detail === "queries" && hasQueries) || (detail === "replicas" && replicas.length > 0)
      ? detail
      : null;
  const toggle = (next: Detail) => setDetail(open === next ? null : next);
  return (
    <section
      aria-label="Production vitals"
      className="overflow-hidden rounded-lg border border-(--incident-line)"
    >
      <dl className="grid grid-cols-2 gap-px bg-(--incident-line) @2xl/incident:grid-cols-3 @5xl/incident:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,1.3fr)_minmax(0,1.5fr)]">
        <Vital
          id="status"
          label="Production"
          tone={productionStatusTone[production.status]}
          value={production.status.toUpperCase()}
        >
          {production.stale ? <IncidentPill tone="attention">Stale report</IncidentPill> : null}
          <ReportAge observedAt={production.observedAt} clock={clock} />
        </Vital>
        <Vital
          id="running-vms"
          label="Running VMs"
          tone={starved ? "critical" : "neutral"}
          value={count(runningVms)}
        >
          {starved ? "None while jobs wait" : null}
        </Vital>
        <Vital id="queued-jobs" label="Queued jobs" value={count(queuedJobs)}>
          Waiting for a VM
        </Vital>
        <Vital
          id="queue-wait"
          label="Oldest queue wait"
          value={formatDurationSeconds(production.oldestQueueWaitSeconds)}
        />
        <Vital
          id="slow-queries"
          label="Slow DB queries"
          value={
            hasQueries ? (
              <DetailToggle
                open={open === "queries"}
                controls={detailId}
                label={`${plural(slowQueries.length, "slow query", "slow queries")}, ${plural(stalledRegions.length, "stalled region")}`}
                onToggle={() => toggle("queries")}
              >
                {slowQueries.length}
              </DetailToggle>
            ) : (
              "0"
            )
          }
        >
          {stalledRegions.length
            ? stalledRegions.map((region) => (
                <IncidentPill key={region} tone="critical">
                  {region} stalled
                </IncidentPill>
              ))
            : "No stalled regions"}
        </Vital>
        <Vital
          id="replicas"
          label="Replica parity"
          tone={parityTone[parity.state]}
          value={
            replicas.length ? (
              <DetailToggle
                open={open === "replicas"}
                controls={detailId}
                label={`Replica parity: ${parity.label}, ${parity.detail}`}
                onToggle={() => toggle("replicas")}
              >
                {parity.label}
              </DetailToggle>
            ) : (
              "--"
            )
          }
        >
          <span className="wrap-anywhere">{parity.detail}</span>
        </Vital>
      </dl>
      <div
        id={detailId}
        hidden={open === null}
        className="overflow-x-auto border-t border-(--incident-line) bg-(--incident-panel) px-4 py-3"
      >
        {open === "queries" ? <SlowQueries production={production} /> : null}
        {open === "replicas" ? <Replicas production={production} /> : null}
      </div>
    </section>
  );
}
