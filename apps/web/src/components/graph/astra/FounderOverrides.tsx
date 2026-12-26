// oxlint-disable t3code/no-untranslated-copy -- Astra graph uses English copy.
import { overrideMutations } from "@t3tools/client-runtime/state/factory-board";
import type { FactoryFounderOverride, FactoryGraphAction } from "@t3tools/contracts/factory";
import { CheckIcon, ShieldAlertIcon, XIcon } from "lucide-react";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";

type Decision = Extract<FactoryGraphAction, { action: "resolve_override" }>["decision"];

/**
 * One request to step outside the Factory's rules, with everything approval would do. The
 * mutations are listed whole, field by field, because approving runs exactly these.
 */
export function FounderOverrideCard({
  override,
  busy,
  readOnly = false,
  onResolve,
  className,
}: {
  override: FactoryFounderOverride;
  busy: boolean;
  readOnly?: boolean;
  onResolve: (overrideId: string, decision: Decision) => void;
  className?: string;
}) {
  const mutations = overrideMutations(override);
  const { id } = override;
  const locked = busy || readOnly || !id;
  return (
    <section
      data-founder-override={id ?? ""}
      aria-label="Founder override request"
      className={cn(
        "min-w-0 space-y-2.5 rounded-lg border border-warning/35 bg-warning/8 p-3 text-xs",
        className,
      )}
    >
      <div className="flex items-center gap-2">
        <h3 className="flex min-w-0 items-center gap-1.5 font-semibold text-warning-foreground">
          <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0" />
          Founder override
        </h3>
        <span className="ms-auto shrink-0 text-2xs text-muted-foreground tabular-nums">
          {mutations.length} {mutations.length === 1 ? "mutation" : "mutations"}
        </span>
      </div>
      <p dir="auto" className="text-sm leading-snug font-medium wrap-anywhere">
        {override.reason.trim() || "No reason was given."}
      </p>
      {mutations.length ? (
        <ol aria-label="Requested mutations" className="space-y-1.5">
          {mutations.map((mutation, at) => (
            <li
              // oxlint-disable-next-line react/no-array-index-key -- mutations have no ids and run in this order
              key={at}
              data-override-mutation={mutation.verb}
              className="min-w-0 rounded-md border border-border/70 bg-card/70 px-2 py-1.5"
            >
              <div className="flex items-baseline gap-2">
                <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                  {at + 1}
                </span>
                <code className="font-mono font-medium wrap-anywhere">{mutation.verb}</code>
              </div>
              {mutation.fields.length ? (
                <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-0.5 ps-4 font-mono text-2xs">
                  {mutation.fields.map(([key, value]) => (
                    <div key={key} className="col-span-2 grid grid-cols-subgrid">
                      <dt className="text-muted-foreground">{key}</dt>
                      <dd className="min-w-0 wrap-anywhere">{value}</dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-muted-foreground">This request lists no mutations.</p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button
          size="sm"
          data-override-decision="approve"
          disabled={locked}
          onClick={() => id && onResolve(id, "approve")}
        >
          <CheckIcon />
          Approve
        </Button>
        <Button
          size="sm"
          variant="outline"
          data-override-decision="reject"
          disabled={locked}
          onClick={() => id && onResolve(id, "reject")}
        >
          <XIcon />
          Reject
        </Button>
        {!id ? (
          <span className="text-2xs text-muted-foreground">
            This request has no id yet, so it cannot be answered from here.
          </span>
        ) : null}
      </div>
    </section>
  );
}

/** Every pending override, each with its own answer. Renders nothing when none wait. */
export function FounderOverrideList({
  overrides,
  busy,
  readOnly,
  onResolve,
  className,
}: {
  overrides: readonly FactoryFounderOverride[];
  busy: boolean;
  readOnly?: boolean;
  onResolve: (overrideId: string, decision: Decision) => void;
  className?: string;
}) {
  if (!overrides.length) return null;
  return (
    <ul data-founder-overrides="" className={cn("space-y-2", className)}>
      {overrides.map((override, at) => (
        <li key={override.id ?? `unsaved:${at}`}>
          <FounderOverrideCard
            override={override}
            busy={busy}
            readOnly={readOnly ?? false}
            onResolve={onResolve}
          />
        </li>
      ))}
    </ul>
  );
}
