// oxlint-disable t3code/no-untranslated-copy -- Fable graph skin uses English copy.
import {
  clusterTone,
  taskDomainLabel,
  type FactoryCluster,
  type GraphFilter,
} from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGraphResponse, TaskDomain } from "@t3tools/contracts";
import {
  CheckIcon,
  InboxIcon,
  LoaderCircleIcon,
  MessagesSquareIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { isElectron } from "../../../env";
import { cn, randomUUID } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { GraphSearch, type GraphCommands } from "../GraphControls";
import type { GraphSkinId } from "../graphSkin";
import { GraphSkinSelect } from "../GraphSkinSelect";
import css from "./fable.module.css";

const domains = ["factory", "personal"] as const satisfies readonly TaskDomain[];
const allClusters = "\u0000all";

function Intake({
  data,
  commands,
  onPick,
}: {
  data: FactoryGraphResponse;
  commands: GraphCommands;
  onPick: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [requestId, setRequestId] = useState(() => randomUUID());
  const intake = data.nodes.filter((n) => n.triageState === "intake");
  const triage = async () => {
    const result = await commands.submit({
      environmentId: data.environmentId,
      action: "triage",
      requestId,
    });
    if (result?.runId) {
      setRunId(result.runId);
      setRequestId(randomUUID());
    }
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant={data.intakeCount ? "ghost" : "ghost-muted"}
            data-graph-intake={data.intakeCount ? "pending" : "clear"}
            aria-label={`Intake (${data.intakeCount})`}
          />
        }
      >
        <InboxIcon />
        <span className="@max-4xl/bar:hidden">Intake</span>
        {data.intakeCount ? (
          <span
            aria-hidden
            className="rounded-full px-1.5 text-xs font-bold tabular-nums"
            style={{ background: "var(--fb-needs)", color: "var(--fb-needs-ink)" }}
          >
            {data.intakeCount}
          </span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" aria-label="Intake">
        <div className="space-y-3">
          <div>
            <h2 className="text-sm font-medium">Intake</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {data.intakeCount
                ? "Plan Triage sorts incoming tasks and handoffs into the graph."
                : "No tasks or handoffs waiting for triage."}
            </p>
          </div>
          {intake.length ? (
            <div className="max-h-[42dvh] overflow-y-auto">
              {intake.map((n) => (
                <button
                  key={n.id}
                  type="button"
                  className="flex w-full gap-2 rounded-md px-1.5 py-2 text-left text-xs hover:bg-accent"
                  onClick={() => {
                    setOpen(false);
                    onPick(n.id);
                  }}
                >
                  <span className="shrink-0 font-semibold text-muted-foreground">
                    {n.priority.toUpperCase()}
                  </span>
                  <span className="line-clamp-2 wrap-anywhere">{n.title}</span>
                </button>
              ))}
            </div>
          ) : null}
          {runId ? (
            <p className="flex items-center gap-1.5 text-xs text-success-foreground" role="status">
              <CheckIcon className="size-3.5" />
              Plan Triage started
            </p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            data-graph-triage=""
            disabled={!data.intakeCount || commands.busy || commands.readOnly}
            onClick={() => void triage()}
          >
            <WorkflowIcon />
            Run Plan Triage
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function FilterRow({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-3 rounded-md px-1 py-1.5">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
      <Switch size="sm" checked={checked} onCheckedChange={onChange} aria-label={label} />
    </label>
  );
}

/** The one toolbar row of the Graph. It is also the window's drag area in the desktop app. */
export function TopBar({
  data,
  filter,
  counts,
  clusters,
  commands,
  readOnly,
  skin,
  onSelectSkin,
  onFilter,
  onPick,
  onOpenManager,
  onCreate,
  onClose,
}: {
  data: FactoryGraphResponse;
  filter: GraphFilter;
  counts: Record<TaskDomain, number>;
  clusters: readonly FactoryCluster[];
  commands: GraphCommands;
  readOnly: boolean;
  skin: GraphSkinId;
  onSelectSkin: (skin: GraphSkinId) => void;
  onFilter: (filter: GraphFilter) => void;
  onPick: (id: string) => void;
  onOpenManager: () => void;
  onCreate: () => void;
  onClose: () => void;
}) {
  const cluster =
    clusters.find((c) => c.name.toLowerCase() === filter.cluster?.trim().toLowerCase())?.name ??
    null;
  const active = Number(filter.allOwners) + Number(!filter.includeParked) + Number(filter.coreOnly);
  return (
    <WorkspacePageHeader
      electron={isElectron}
      data-graph-toolbar=""
      className={cn("@container/bar gap-2", css.bar)}
    >
      <h1 className="sr-only">Graph</h1>
      <div
        className={cn(
          "flex min-w-0 shrink items-center gap-1.5 overflow-x-auto [scrollbar-width:none]",
          css.noDrag,
        )}
      >
        <ToggleGroup
          className="mr-0.5 shrink-0"
          size="sm"
          value={[filter.domainScope]}
          aria-label="Graph view"
          onValueChange={(values) => {
            const domainScope = domains.find((d) => d === values[0]);
            if (domainScope && domainScope !== filter.domainScope)
              onFilter({ ...filter, domainScope, cluster: null });
          }}
        >
          {domains.map((domain) => (
            <Toggle key={domain} value={domain} data-graph-domain={domain}>
              {taskDomainLabel(domain)}
              <span aria-hidden className="text-xs font-normal text-muted-foreground tabular-nums">
                {counts[domain]}
              </span>
              <span className="sr-only">{`${counts[domain]} open`}</span>
            </Toggle>
          ))}
        </ToggleGroup>
        <GraphSearch
          value={filter.query ?? ""}
          onChange={(query) => onFilter({ ...filter, query })}
        />
        {filter.domainScope === "factory" && clusters.length ? (
          <Select
            value={cluster ?? allClusters}
            onValueChange={(value) =>
              onFilter({ ...filter, cluster: value === allClusters ? null : value })
            }
          >
            <SelectTrigger
              size="compact"
              aria-label="Factory cluster"
              data-graph-cluster=""
              className="w-auto max-w-44 min-w-28 shrink-0"
            >
              <SelectValue>
                <span className="flex min-w-0 items-center gap-1.5">
                  {cluster ? (
                    <span
                      aria-hidden
                      className={css.toneDot}
                      data-tone={clusterTone(cluster) ?? undefined}
                    />
                  ) : null}
                  <bdi className="truncate">{cluster ?? "All clusters"}</bdi>
                </span>
              </SelectValue>
            </SelectTrigger>
            <SelectPopup align="start">
              <SelectItem value={allClusters}>All clusters</SelectItem>
              {clusters.map(({ name, count }) => (
                <SelectItem key={name.toLowerCase()} value={name}>
                  <span className="flex min-w-0 items-center gap-2">
                    <bdi className="max-w-48 truncate">{name}</bdi>
                    <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        ) : null}
        <Popover>
          <PopoverTrigger
            render={
              <Button
                size="sm"
                variant={active ? "outline" : "ghost-muted"}
                className="shrink-0"
                data-graph-filters=""
                aria-label={active ? `Filters (${active} on)` : "Filters"}
              />
            }
          >
            <SlidersHorizontalIcon />
            <span className="@max-3xl/bar:hidden">Filters</span>
            {active ? <span className="text-xs font-bold tabular-nums">{active}</span> : null}
          </PopoverTrigger>
          <PopoverPopup align="start" width="sm" padding="compact" aria-label="Filters">
            <FilterRow
              label="All owners"
              hint="Show teammates' tasks too."
              checked={filter.allOwners}
              onChange={(allOwners) => onFilter({ ...filter, allOwners })}
            />
            <FilterRow
              label="Include parked"
              hint="Keep shelved tasks on the board."
              checked={filter.includeParked}
              onChange={(includeParked) => onFilter({ ...filter, includeParked })}
            />
            <FilterRow
              label="Levers and goals only"
              hint="Hide routine tasks."
              checked={filter.coreOnly}
              onChange={(coreOnly) => onFilter({ ...filter, coreOnly })}
            />
          </PopoverPopup>
        </Popover>
      </div>
      {/* The gap between the two groups stays draggable in the desktop app. */}
      <span className="min-w-2 flex-1" />
      <div className={cn("flex shrink-0 items-center gap-1", css.noDrag)}>
        {commands.busy ? (
          <LoaderCircleIcon
            aria-label="Saving…"
            className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin"
          />
        ) : null}
        {readOnly ? (
          <span className="rounded-full bg-foreground/8 px-2 py-0.5 text-xs font-medium whitespace-nowrap text-muted-foreground @max-xl/bar:hidden">
            Read only
          </span>
        ) : null}
        <Intake data={data} commands={commands} onPick={onPick} />
        <Button
          size="sm"
          variant="outline"
          data-graph-manager=""
          aria-label="Manager"
          onClick={onOpenManager}
        >
          <MessagesSquareIcon />
          <span className="@max-3xl/bar:hidden">Manager</span>
        </Button>
        {!commands.readOnly ? (
          <Button
            size="sm"
            disabled={commands.busy}
            data-graph-new-task=""
            aria-label="New task"
            onClick={onCreate}
          >
            <PlusIcon />
            <span className="@max-4xl/bar:hidden">New task</span>
          </Button>
        ) : null}
        <GraphSkinSelect skin={skin} onSelectSkin={onSelectSkin} />
        <Button variant="ghost-muted" size="icon-sm" aria-label="Close graph" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
    </WorkspacePageHeader>
  );
}
