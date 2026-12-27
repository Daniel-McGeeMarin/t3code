// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Incident Command copy stays in English.
import {
  formatDetectorName,
  formatIncidentTimePt,
  sortAffectedCustomers,
} from "@t3tools/client-runtime/state/incident-command";
import type { UnifiedAffectedCustomer } from "@t3tools/contracts/factory";
import { cn } from "../../lib/utils";
import { IncidentPill, ToneDot, type IncidentTone } from "./incidentLook";

const customerTone: Record<string, IncidentTone> = {
  stalled: "critical",
  recovering: "attention",
  green: "live",
};

const headCell = "px-3 py-2 text-start font-medium text-secondary-label first:ps-0 last:pe-0";
const bodyCell = "px-3 py-2.5 align-top leading-5 first:ps-0 last:pe-0";

export function AffectedCustomersTable({
  customers,
  nowMs,
}: {
  customers: readonly UnifiedAffectedCustomer[];
  /** Decides whether a time needs its date. */
  nowMs: number;
}) {
  return (
    <section aria-label="Affected customers" className="space-y-2">
      <h3 className="flex items-baseline gap-2 text-sm font-semibold">
        Affected customers
        <span className="font-mono text-xs font-normal text-secondary-label tabular-nums">
          {customers.length}
        </span>
      </h3>
      {customers.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-2xl text-xs">
            <thead>
              <tr className="border-y border-(--incident-line)">
                <th scope="col" className={headCell}>
                  Customer
                </th>
                <th scope="col" className={headCell}>
                  Symptom / Detector
                </th>
                <th scope="col" className={headCell}>
                  First seen
                </th>
                <th scope="col" className={headCell}>
                  Live status
                </th>
                <th scope="col" className={cn(headCell, "text-end")}>
                  Rolled-up alerts
                </th>
              </tr>
            </thead>
            <tbody>
              {sortAffectedCustomers(customers).map((row) => (
                <tr
                  key={row.customer}
                  data-affected-customer={row.customer}
                  className="border-b border-(--incident-line)"
                >
                  <th scope="row" className={cn(bodyCell, "text-start text-sm/5 font-medium")}>
                    <bdi>{row.customer}</bdi>
                  </th>
                  <td className={bodyCell}>
                    <span className="flex flex-wrap gap-1">
                      {row.detectors.length
                        ? row.detectors.map((detector) => (
                            <IncidentPill key={`${detector.detector}:${detector.region ?? ""}`}>
                              <span className="text-foreground">
                                {formatDetectorName(detector.detector)}
                              </span>
                              {detector.region ? (
                                <span className="font-mono">{detector.region}</span>
                              ) : null}
                            </IncidentPill>
                          ))
                        : "--"}
                    </span>
                  </td>
                  <td className={cn(bodyCell, "font-mono whitespace-nowrap tabular-nums")}>
                    <time dateTime={row.firstSeenAt}>
                      {formatIncidentTimePt(row.firstSeenAt, nowMs)}
                    </time>
                  </td>
                  <td className={bodyCell}>
                    <IncidentPill tone={customerTone[row.status] ?? "neutral"}>
                      <ToneDot tone={customerTone[row.status] ?? "neutral"} />
                      {formatDetectorName(row.status)}
                    </IncidentPill>
                  </td>
                  <td className={cn(bodyCell, "text-end font-mono tabular-nums")}>
                    {row.alertCount.toLocaleString("en-US")}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="border-t border-(--incident-line) py-3 text-xs text-secondary-label">
          No individual customers attributed yet. Tracking platform-level signals.
        </p>
      )}
    </section>
  );
}
