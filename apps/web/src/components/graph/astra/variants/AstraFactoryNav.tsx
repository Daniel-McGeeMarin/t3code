// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { useAtomValue } from "@effect/atom-react";
import { fleetMessReports } from "@t3tools/client-runtime/state/factory-board";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { FactoryIcon, NewspaperIcon, UserRoundIcon } from "lucide-react";

import { focusEnvironment } from "../../../../state/focus";
import { Badge } from "../../../ui/badge";
import { Button } from "../../../ui/button";
import { Toggle, ToggleGroup } from "../../../ui/toggle-group";
import type { FactoryView } from "../AstraGraphView";
import { domainFilter, type AstraFilter, type Flow } from "../flow";

const pages = [
  ["overview", "Overview"],
  ["live", "Live agents"],
  ["lineup", "Lineup & history"],
  ["board", "Task board"],
] as const;

/** The Astra design's header switch. Its pages sit on a line of their own below. */
export function AstraDomainSwitch({
  flow,
  filter,
  change,
}: {
  flow: Flow;
  filter: AstraFilter;
  change: (next: AstraFilter) => void;
}) {
  return (
    <ToggleGroup
      size="sm"
      className="shrink-0 @lg/bar:mr-1"
      aria-label="Factory view"
      value={[filter.domainScope]}
      onValueChange={([domain]) => {
        if (domain === "factory" || domain === "personal") change(domainFilter(filter, domain));
      }}
    >
      {(["factory", "personal"] as const).map((domain) => {
        const Icon = domain === "factory" ? FactoryIcon : UserRoundIcon;
        return (
          <Toggle key={domain} value={domain} data-graph-domain={domain}>
            <Icon className="@lg/bar:hidden" />
            <span className="@max-lg/bar:sr-only">
              {domain === "factory" ? "Factory" : "Personal"}
            </span>
            <span className="text-2xs font-normal text-muted-foreground tabular-nums @max-4xl/bar:hidden">
              {flow.counts[domain]}
            </span>
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}

export function AstraFactoryNav({
  environmentId,
  view,
  show,
}: {
  environmentId: EnvironmentId;
  view: FactoryView;
  show: (view: FactoryView) => void;
}) {
  const servers = useAtomValue(focusEnvironment.servers);
  const messes = fleetMessReports(
    servers.filter((server) => server.environmentId === environmentId),
  ).length;
  const open = view === "digest";
  return (
    <nav
      aria-label="Factory pages"
      className="flex shrink-0 items-center gap-4 overflow-x-auto border-b border-(--incident-line) px-5 text-xs font-medium"
    >
      {pages.map(([key, label]) => (
        <button
          key={key}
          type="button"
          aria-current={view === key ? "page" : undefined}
          onClick={() => show(key)}
          className="shrink-0 cursor-pointer border-b-2 border-transparent py-3 text-secondary-label outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-[current=page]:border-foreground aria-[current=page]:text-foreground"
        >
          {label}
        </button>
      ))}
      <Button
        size="sm"
        variant={open ? "outline" : "ghost"}
        data-graph-digest=""
        aria-label={messes ? `Digest (${messes} ${messes === 1 ? "alert" : "alerts"})` : "Digest"}
        aria-pressed={open}
        onClick={() => show(open ? "overview" : "digest")}
      >
        <NewspaperIcon />
        <span>Digest</span>
        {messes > 0 ? (
          <Badge size="sm" variant="destructive">
            {messes}
          </Badge>
        ) : null}
      </Button>
    </nav>
  );
}
