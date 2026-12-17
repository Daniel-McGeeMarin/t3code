// oxlint-disable t3code/no-untranslated-copy -- Astra graph uses English copy.
import { landmark } from "@t3tools/client-runtime/state/task-graph";
import {
  BotIcon,
  ChevronDownIcon,
  ClockAlertIcon,
  ClockIcon,
  EllipsisIcon,
  FactoryIcon,
  HandIcon,
  InboxIcon,
  LayersIcon,
  MessagesSquareIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { isElectron } from "../../../env";
import { cn, randomUUID } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { ClusterDot } from "../GraphPrimitives";
import { GraphSearch } from "../GraphControls";
import type { AstraGraphViewProps } from "./AstraGraphView";
import { laneOrder, type Ownership } from "./factory";
import { laneName } from "./FactoryControls";
import { type AstraFilter, type Flow } from "./flow";
import s from "./timeline.module.css";

interface HeaderProps {
  graph: AstraGraphViewProps;
  flow: Flow;
  filter: AstraFilter;
  change: (next: AstraFilter) => void;
  create: () => void;
}

function Intake({ graph, flow }: Pick<HeaderProps, "graph" | "flow">) {
  const { data, commands, onPick } = graph;
  const [open, setOpen] = useState(false);
  const [started, setStarted] = useState(false);
  const [request, setRequest] = useState(() => randomUUID());
  const submit = async () => {
    const result = await commands.submit({
      environmentId: data.environmentId,
      requestId: request,
      action: "triage",
    });
    if (result?.runId) {
      setStarted(true);
      setRequest(randomUUID());
    }
  };
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setStarted(false);
      }}
    >
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Intake (${data.intakeCount})`}
            data-graph-intake={data.intakeCount ? "pending" : "clear"}
          />
        }
      >
        <InboxIcon />
        <span className="@max-4xl/bar:sr-only">Intake</span>
        {data.intakeCount > 0 && (
          <span className="text-xs text-info-foreground">{data.intakeCount}</span>
        )}
      </PopoverTrigger>
      <PopoverPopup width="md" align="end" aria-label="Intake">
        <h2 className="mb-2 text-sm font-semibold">Intake</h2>
        <div className="mb-3 max-h-[48dvh] overflow-y-auto text-sm">
          {data.intakeCount === 0 && (
            <p className="text-muted-foreground">No tasks waiting for triage.</p>
          )}
          {flow.intake.map((task) => (
            <button
              type="button"
              key={task.id}
              onClick={() => {
                setOpen(false);
                onPick(task.id);
              }}
              className="flex w-full items-baseline gap-2 rounded-md px-1 py-2 text-left hover:bg-accent"
            >
              <span className="text-xs text-muted-foreground">{task.priority.toUpperCase()}</span>
              <bdi className="line-clamp-3 wrap-anywhere">{landmark(task)}</bdi>
            </button>
          ))}
        </div>
        {started ? (
          <p role="status" className="text-sm text-success-foreground">
            Plan Triage started
          </p>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={!data.intakeCount || commands.busy || graph.readOnly}
            onClick={() => void submit()}
          >
            Run Plan Triage
          </Button>
        )}
      </PopoverPopup>
    </Popover>
  );
}

type FilterProps = Pick<HeaderProps, "flow" | "filter" | "change">;

export function FilterBar({ flow, filter, change }: FilterProps) {
  const factory = filter.domainScope === "factory";
  const { overdue, due_soon } = flow.deadlineCounts;
  const showDeadlines = overdue || due_soon || filter.deadline;
  if (!factory && !showDeadlines) return null;
  return (
    <div className="@container/filters shrink-0 space-y-1 border-b border-border/80 px-3 py-1.5 sm:px-5">
      {factory && <OwnerBar flow={flow} filter={filter} change={change} />}
      <div className="flex items-center gap-2 @max-xl/filters:flex-col @max-xl/filters:items-stretch">
        {factory && <ClusterBar flow={flow} filter={filter} change={change} />}
        {showDeadlines ? (
          <div
            role="group"
            aria-label="Deadlines"
            className="flex shrink-0 flex-wrap items-center gap-2"
          >
            {!factory && (
              <span className="mr-1 text-xs font-medium text-muted-foreground">Deadlines</span>
            )}
            {(["overdue", "due_soon"] as const).map((kind) => {
              const active = filter.deadline === kind;
              const count = flow.deadlineCounts[kind];
              if (!count && !active) return null;
              const label = kind === "overdue" ? "Overdue" : "Due 24h";
              const Icon = active ? XIcon : kind === "overdue" ? ClockAlertIcon : ClockIcon;
              return (
                <button
                  key={kind}
                  type="button"
                  className={s.deadlineFilter}
                  data-deadline={kind}
                  aria-label={`${label} ${count}`}
                  aria-pressed={active}
                  onClick={() => change({ ...filter, deadline: active ? null : kind })}
                >
                  <Icon aria-hidden size={14} />
                  {label} <strong>{count}</strong>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

const pill =
  "inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:border-info/25 aria-pressed:bg-info/10 aria-pressed:font-medium aria-pressed:text-info-foreground";

const owners = [
  ["human", "For you", HandIcon],
  ["auto", "Autonomous", BotIcon],
  ["escalated", "Escalated", TriangleAlertIcon],
] as const satisfies readonly (readonly [Ownership, string, typeof BotIcon])[];

/** Who moves next, across the whole Factory. Lanes follow, quieter, once any task has one. */
function OwnerBar({ flow, filter, change }: FilterProps) {
  const owner = filter.owner ?? null;
  const lane = filter.lane ?? null;
  // A chosen lane stays on the bar after its last task leaves, so it can still be cleared.
  const lanes = laneOrder.filter((name) => flow.lanes.has(name) || name === lane);
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <div role="group" aria-label="Owner" data-graph-owners="" className="flex items-center gap-1">
        <button
          type="button"
          className={pill}
          aria-pressed={!owner}
          onClick={() => change({ ...filter, owner: null })}
        >
          All
        </button>
        {owners.map(([kind, name, Icon]) => {
          const active = owner === kind;
          const count = flow.owners[kind];
          const raised = kind === "escalated";
          return (
            <button
              type="button"
              key={kind}
              className={cn(
                pill,
                raised &&
                  "aria-pressed:border-warning/30 aria-pressed:bg-warning/12 aria-pressed:text-warning-foreground",
                raised && count > 0 && "text-warning-foreground hover:text-warning-foreground",
              )}
              aria-pressed={active}
              data-graph-owner={kind}
              onClick={() => change({ ...filter, owner: active ? null : kind })}
            >
              <Icon aria-hidden size={14} />
              {name}
              <span className="font-normal tabular-nums">{count}</span>
            </button>
          );
        })}
      </div>
      {lanes.length > 0 && (
        <div
          role="group"
          aria-label="Lane"
          data-graph-lanes=""
          className="ml-auto flex items-center gap-0.5 @max-xl/filters:ml-0"
        >
          <button
            type="button"
            className={cn(pill, "min-h-6 px-2 text-2xs")}
            aria-pressed={!lane}
            onClick={() => change({ ...filter, lane: null })}
          >
            All lanes
          </button>
          {lanes.map((name) => {
            const active = lane === name;
            return (
              <button
                type="button"
                key={name}
                className={cn(pill, "min-h-6 px-2 text-2xs")}
                aria-pressed={active}
                data-graph-lane={name}
                onClick={() => change({ ...filter, lane: active ? null : name })}
              >
                {laneName[name]}
                <span className="font-normal tabular-nums">{flow.lanes.get(name) ?? 0}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ClusterBar({ flow, filter, change }: FilterProps) {
  const selected = filter.cluster?.trim().toLowerCase();
  const clusters = flow.clusters;
  const visible =
    filter.cluster && !clusters.some(({ name }) => name.toLowerCase() === selected)
      ? [{ name: filter.cluster, count: 0 }, ...clusters]
      : clusters;
  return (
    <div
      role="group"
      aria-label="Factory cluster"
      data-graph-clusters=""
      className="flex min-w-0 grow items-center gap-2"
    >
      <button
        type="button"
        className={pill}
        aria-pressed={!selected}
        onClick={() => change({ ...filter, cluster: null })}
      >
        <LayersIcon aria-hidden size={14} />
        All clusters
        <span className="tabular-nums">{flow.counts.factory}</span>
      </button>
      <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:thin]">
        {visible.map(({ name, count }) => {
          const active = name.toLowerCase() === selected;
          return (
            <button
              type="button"
              key={name.toLowerCase()}
              className={pill}
              aria-pressed={active}
              data-graph-cluster={name}
              onClick={() => change({ ...filter, cluster: active ? null : name })}
            >
              <ClusterDot name={name} className="size-2" />
              <bdi className="max-w-44 truncate">{name}</bdi>
              <span className="font-normal tabular-nums">{count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Filters({ filter, change }: Pick<HeaderProps, "filter" | "change">) {
  const factory = filter.domainScope === "factory";
  const active = filter.coreOnly || !filter.includeParked || filter.allOwners;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button size="sm" variant={active ? "outline" : "ghost"} aria-label="Filter tasks" />
        }
      >
        <SlidersHorizontalIcon />
        <span className="max-w-32 truncate @max-4xl/bar:sr-only">
          {active ? "Filtered" : "Filters"}
        </span>
        <ChevronDownIcon className="size-3 @max-4xl/bar:hidden" />
      </PopoverTrigger>
      <PopoverPopup align="start" width="sm" aria-label="Filter tasks">
        <div className="grid gap-3 text-sm">
          {(
            [
              ["includeParked", "Include parked"],
              ["allOwners", "All owners"],
              ["coreOnly", factory ? "Core levers only" : "Goals only"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex cursor-pointer items-center gap-2">
              <Checkbox
                checked={filter[key]}
                onCheckedChange={(value) => change({ ...filter, [key]: value })}
              />
              {label}
            </label>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function GraphHeader({ graph, flow, filter, change, create }: HeaderProps) {
  const { onClose, onOpenManager, readOnly, commands } = graph;
  const actions = (
    <>
      <Filters filter={filter} change={change} />
      <span className="min-w-1 grow self-stretch [-webkit-app-region:drag]" />
      {commands.busy && (
        <span role="status" className="text-xs text-muted-foreground">
          Saving…
        </span>
      )}
      {readOnly && (
        <span className="text-xs whitespace-nowrap text-muted-foreground">Read only</span>
      )}
      <Intake graph={graph} flow={flow} />
      <Button
        size="sm"
        variant="ghost"
        data-graph-manager=""
        aria-label="Manager"
        onClick={onOpenManager}
      >
        <MessagesSquareIcon />
        <span className="@max-5xl/bar:sr-only">Manager</span>
      </Button>
      {!readOnly && (
        <Button size="sm" aria-label="New task" onClick={create} disabled={commands.busy}>
          <PlusIcon />
          <span className="@max-3xl/bar:sr-only">New task</span>
        </Button>
      )}
    </>
  );
  return (
    <WorkspacePageHeader
      electron={isElectron}
      className="@container/bar gap-1.5 border-b border-border/80"
      data-graph-toolbar=""
    >
      <h1 className="sr-only">Task graph</h1>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [-webkit-app-region:no-drag] [scrollbar-width:none] @max-md/bar:[&_input]:text-ellipsis @max-md/bar:[&_kbd]:hidden">
        <ToggleGroup
          size="sm"
          className="shrink-0 @lg/bar:mr-1"
          aria-label="Graph view"
          value={[filter.domainScope]}
          onValueChange={([domain]) => {
            if (domain === "factory" || domain === "personal")
              change({
                ...filter,
                domainScope: domain,
                cluster: null,
                coreOnly: false,
                deadline: null,
                owner: null,
                lane: null,
              });
          }}
        >
          {(["factory", "personal"] as const).map((domain) => (
            <Toggle key={domain} value={domain} data-graph-domain={domain}>
              {domain === "factory" ? (
                <FactoryIcon className="@lg/bar:hidden" />
              ) : (
                <UserRoundIcon className="@lg/bar:hidden" />
              )}
              <span className="@max-lg/bar:sr-only">
                {domain === "factory" ? "Factory" : "Personal"}
              </span>
              <span className="text-2xs font-normal text-muted-foreground tabular-nums @max-3xl/bar:hidden">
                {flow.counts[domain]}
              </span>
            </Toggle>
          ))}
        </ToggleGroup>
        <GraphSearch
          value={filter.query ?? ""}
          onChange={(query) => change({ ...filter, query })}
        />
        <div className="contents @max-3xl/bar:hidden">{actions}</div>
        <div className="ml-auto hidden @max-3xl/bar:block">
          <Popover>
            <PopoverTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label="More graph actions" />}
            >
              <EllipsisIcon />
            </PopoverTrigger>
            <PopoverPopup align="end" width="sm" aria-label="Graph actions">
              <div className="flex flex-col items-start gap-2">{actions}</div>
            </PopoverPopup>
          </Popover>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
        <Button size="icon-sm" variant="ghost-muted" aria-label="Close graph" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
    </WorkspacePageHeader>
  );
}
