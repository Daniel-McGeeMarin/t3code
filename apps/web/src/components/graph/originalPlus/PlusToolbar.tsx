// oxlint-disable t3code/no-untranslated-copy -- Original+ graph skin uses English copy.
import {
  taskDomainLabel,
  type FactoryCluster,
  type GraphFilter,
} from "@t3tools/client-runtime/state/task-graph";
import type { FactoryGraphResponse, TaskDomain } from "@t3tools/contracts";
import { useMessages } from "gt-react";
import {
  CheckIcon,
  InboxIcon,
  LoaderCircleIcon,
  MessagesSquareIcon,
  PlusIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { isElectron } from "../../../env";
import { cn, randomUUID } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { ClusterDot } from "../GraphCanvas";
import { GraphSearch, type GraphCommands } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { GraphSkinSelect } from "../GraphSkinSelect";

const domains = ["factory", "personal"] as const satisfies readonly TaskDomain[];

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
          />
        }
      >
        <InboxIcon />
        <span className="@max-3xl/bar:sr-only">Intake ({data.intakeCount})</span>
        {data.intakeCount ? (
          <span aria-hidden className="hidden text-xs tabular-nums @max-3xl/bar:inline">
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
                  <span className="shrink-0 font-mono text-muted-foreground">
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

/** Original's one toolbar row. It is also the window's drag area in the desktop app. */
export function PlusToolbar({
  data,
  filter,
  counts,
  commands,
  readOnly,
  skin,
  onSelectSkin,
  onFilter,
  onPick,
  onOpenManager,
  onCreate,
  onClose,
}: Pick<
  GraphSkinProps,
  "data" | "commands" | "readOnly" | "skin" | "onSelectSkin" | "onOpenManager" | "onClose"
> & {
  filter: GraphFilter;
  counts: Record<TaskDomain, number>;
  onFilter: (filter: GraphFilter) => void;
  onPick: (id: string) => void;
  onCreate: () => void;
}) {
  const m = useMessages();
  return (
    <WorkspacePageHeader
      electron={isElectron}
      data-graph-toolbar=""
      className="@container/bar gap-2 border-b border-border/70"
    >
      <h1 className="sr-only">Graph</h1>
      <div className="flex min-w-0 shrink items-center gap-1.5 overflow-x-auto [-webkit-app-region:no-drag] [scrollbar-width:none]">
        <ToggleGroup
          className="mr-0.5 shrink-0"
          size="sm"
          value={[filter.domainScope]}
          aria-label="Graph view"
          onValueChange={(v) => {
            const domainScope = domains.find((d) => d === v[0]);
            if (domainScope && domainScope !== filter.domainScope)
              onFilter({ ...filter, domainScope, cluster: null });
          }}
        >
          {domains.map((domain) => (
            <Toggle key={domain} value={domain} data-graph-domain={domain}>
              {taskDomainLabel(domain, m)}
              <span aria-hidden className="text-2xs font-normal text-muted-foreground tabular-nums">
                {counts[domain]}
              </span>
              <span className="sr-only">{counts[domain]} open</span>
            </Toggle>
          ))}
        </ToggleGroup>
        <GraphSearch
          value={filter.query ?? ""}
          onChange={(query) => onFilter({ ...filter, query })}
        />
        <Toggle
          variant="pill"
          size="xs"
          className="shrink-0"
          pressed={filter.allOwners}
          onPressedChange={(allOwners) => onFilter({ ...filter, allOwners })}
        >
          {filter.allOwners ? <CheckIcon /> : null}
          All owners
        </Toggle>
        <Toggle
          variant="pill"
          size="xs"
          className="shrink-0"
          pressed={filter.includeParked}
          onPressedChange={(includeParked) => onFilter({ ...filter, includeParked })}
        >
          {filter.includeParked ? <CheckIcon /> : null}
          Include parked
        </Toggle>
      </div>
      {/* The gap between the two groups stays draggable in the desktop app. */}
      <span className="min-w-2 flex-1" />
      <div className="flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]">
        {commands.busy ? (
          <LoaderCircleIcon
            aria-label="Saving…"
            className="size-3.5 shrink-0 text-muted-foreground motion-safe:animate-spin"
          />
        ) : null}
        {readOnly ? (
          <span className="rounded-full bg-foreground/6 px-2 py-0.5 text-2xs font-medium whitespace-nowrap text-muted-foreground @max-xl/bar:hidden">
            Read only
          </span>
        ) : null}
        <Intake data={data} commands={commands} onPick={onPick} />
        <Button
          size="sm"
          variant="outline"
          data-graph-manager=""
          aria-label="Open the Factory Manager chat"
          onClick={onOpenManager}
        >
          <MessagesSquareIcon />
          <span className="@max-3xl/bar:sr-only">Manager</span>
        </Button>
        {commands.readOnly ? null : (
          <Button size="sm" disabled={commands.busy} onClick={onCreate}>
            <PlusIcon />
            {/* The first label to give way, so the filters stay whole beside a narrow sidebar. */}
            <span className="@max-5xl/bar:sr-only">New task</span>
          </Button>
        )}
        <GraphSkinSelect skin={skin} onSelectSkin={onSelectSkin} />
        <Button variant="ghost-muted" size="icon-sm" aria-label="Close graph" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
    </WorkspacePageHeader>
  );
}

const clusterPill =
  "rounded-full px-2.5 py-0.5 text-2xs text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-foreground/8 aria-pressed:font-medium aria-pressed:text-foreground motion-reduce:transition-none";

/** One chip per open Factory cluster, in the color its cards carry. */
export function ClusterChips({
  clusters,
  filter,
  onFilter,
}: {
  clusters: readonly FactoryCluster[];
  filter: GraphFilter;
  onFilter: (filter: GraphFilter) => void;
}) {
  return (
    <div
      role="group"
      aria-label="Factory cluster"
      data-graph-clusters=""
      className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/60 px-3 py-1.5 [scrollbar-width:none] sm:px-5"
    >
      <button
        type="button"
        aria-pressed={!filter.cluster}
        className={clusterPill}
        onClick={() => onFilter({ ...filter, cluster: null })}
      >
        All clusters
      </button>
      {clusters.map(({ name, count }) => {
        const active = filter.cluster?.trim().toLowerCase() === name.toLowerCase();
        return (
          <button
            key={name.toLowerCase()}
            type="button"
            aria-pressed={active}
            data-graph-cluster={name}
            className={cn(clusterPill, "inline-flex shrink-0 items-center gap-1.5")}
            onClick={() => onFilter({ ...filter, cluster: active ? null : name })}
          >
            <ClusterDot name={name} />
            <bdi className="max-w-40 truncate">{name}</bdi>
            <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
          </button>
        );
      })}
    </div>
  );
}
