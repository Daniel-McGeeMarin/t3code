// oxlint-disable t3code/no-untranslated-copy -- Fork-specific Factory copy stays in English.
import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import { useAtomValue } from "@effect/atom-react";
import { fleetMessReports } from "@t3tools/client-runtime/state/factory-board";
import { graphSubject, landmark, type Task } from "@t3tools/client-runtime/state/task-graph";
import {
  factoryUiVariantOption,
  factoryUiVariants,
} from "@t3tools/client-runtime/state/factory-ui-variant";
import { isFactoryUiVariant, type FactoryUiVariant } from "@t3tools/contracts/settings";
import { rankFactoryClusters } from "@t3tools/shared/factorySearch";
import {
  BotIcon,
  ChevronDownIcon,
  ClockAlertIcon,
  ClockIcon,
  EllipsisIcon,
  FunnelXIcon,
  HandIcon,
  InboxIcon,
  LayersIcon,
  LayoutDashboardIcon,
  ListIcon,
  ListOrderedIcon,
  MessagesSquareIcon,
  NewspaperIcon,
  PanelsTopLeftIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { isElectron } from "../../../env";
import { setFactoryUiVariant } from "../../../hooks/useFactoryUiVariant";
import { useStableCallback } from "../../../hooks/useStableCallback";
import { observeResize } from "../../../lib/observeResize";
import { cn, randomUUID } from "../../../lib/utils";
import { focusEnvironment } from "../../../state/focus";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSearchInput,
  MenuTrigger,
} from "../../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { ClusterDot } from "../GraphPrimitives";
import { GraphSearch } from "../GraphControls";
import { HighlightedSearchText } from "../../ThreadSearchMatch";
import { LineupTray } from "../LineupTray";
import type { AstraGraphViewProps, FactoryView } from "./AstraGraphView";
import { laneOrder, type Ownership } from "./factory";
import { laneName } from "./FactoryControls";
import { barChip, FactoryStrip } from "./FactoryStrip";
import { domainFilter, isNarrowed, unnarrowed, type AstraFilter, type Flow } from "./flow";
import { AstraDomainSwitch } from "./variants/AstraFactoryNav";

interface HeaderProps {
  variant: FactoryUiVariant;
  graph: AstraGraphViewProps;
  flow: Flow;
  filter: AstraFilter;
  change: (next: AstraFilter) => void;
  create: () => void;
  view: FactoryView;
  show: (view: FactoryView) => void;
  addToLineup: (task: Task) => void;
  /** Arrow keys in the search box walk the ranked results, and Enter opens the one they rest on. */
  onSearchMove?: (step: 1 | -1) => void;
  onSearchOpen?: () => void;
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
  if (data.intakeCount === 0) return null;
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
            data-graph-intake="pending"
          />
        }
      >
        <InboxIcon />
        <span className="@max-5xl/bar:sr-only in-data-[factory-ui=hybrid]:@max-7xl/bar:sr-only">
          Intake
        </span>
        <span className="text-xs text-info-foreground">{data.intakeCount}</span>
      </PopoverTrigger>
      <PopoverPopup width="md" align="end" aria-label="Intake">
        <h2 className="mb-2 text-sm font-semibold">Intake</h2>
        <div className="mb-3 max-h-[48dvh] overflow-y-auto text-sm">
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
            disabled={commands.busy || graph.readOnly}
            onClick={() => void submit()}
          >
            Run Plan Triage
          </Button>
        )}
      </PopoverPopup>
    </Popover>
  );
}

/** Swaps the Factory's design in place. It writes the same setting as Settings, Factory. */
function DesignSwitch({ variant }: Pick<HeaderProps, "variant">) {
  const { name, shortName } = factoryUiVariantOption(variant);
  return (
    <Menu>
      <MenuTrigger
        render={
          <button
            type="button"
            data-factory-design={variant}
            aria-label={`Factory design: ${name}`}
            className={barChip}
          />
        }
      >
        <PanelsTopLeftIcon aria-hidden className="size-3.5" />
        <span className="font-medium text-foreground @max-5xl/bar:sr-only">{shortName}</span>
        <ChevronDownIcon aria-hidden className="size-3" />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuRadioGroup
          value={variant}
          onValueChange={(next: unknown) => {
            if (isFactoryUiVariant(next)) setFactoryUiVariant(next);
          }}
        >
          {factoryUiVariants.map((option) => (
            <MenuRadioItem key={option.value} value={option.value} closeOnClick>
              <span className="flex items-center gap-4">
                <span className="flex-1">{option.name}</span>
                {option.recommended ? (
                  <span className="text-xs text-muted-foreground">Recommended</span>
                ) : null}
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

/** Every page of the Factory in one switch. Reports carry the open messes, so none has to be found. */
function FactoryNav({
  variant,
  graph,
  flow,
  filter,
  change,
  view,
  show,
}: Omit<HeaderProps, "create" | "addToLineup">) {
  const servers = useAtomValue(focusEnvironment.servers);
  const messCount = fleetMessReports(
    servers.filter((server) => server.environmentId === graph.data.environmentId),
  ).length;
  const factory = filter.domainScope === "factory";
  const hybrid = variant === "hybrid";
  const tabs = [
    { value: "overview", label: "Overview", icon: LayoutDashboardIcon },
    ...(hybrid
      ? ([
          { value: "live", label: "Live agents", icon: BotIcon },
          { value: "lineup", label: "Lineup & history", icon: ListOrderedIcon },
        ] as const)
      : []),
    {
      value: "board",
      label: hybrid ? "Task board" : "Tasks",
      icon: ListIcon,
      count: flow.counts.factory,
    },
    { value: "digest", label: "Reports", icon: NewspaperIcon, messes: messCount },
    { value: "personal", label: "Personal", icon: UserRoundIcon, count: flow.counts.personal },
  ] as const;
  return (
    <ToggleGroup
      size="sm"
      className="shrink-0 @lg/bar:mr-1"
      aria-label="Factory view"
      value={[factory ? view : "personal"]}
      onValueChange={([next]) => {
        if (next === "personal") change(domainFilter(filter, "personal"));
        else if (next === "board") {
          if (factory) show("board");
          else change(domainFilter(filter, "factory"));
        } else {
          const page = tabs.find(({ value }) => value === next)?.value;
          if (page && page !== "personal") show(page);
        }
      }}
    >
      {tabs.map((tab) => {
        const { value, label, icon: Icon } = tab;
        const messes = "messes" in tab ? tab.messes : 0;
        return (
          <Toggle
            key={value}
            value={value}
            data-graph-nav={value}
            aria-label={
              messes ? `${label} (${messes} ${messes === 1 ? "alert" : "alerts"})` : label
            }
          >
            <Icon className={hybrid ? "@[68rem]/bar:hidden" : "@3xl/bar:hidden"} />
            <span className={hybrid ? "@max-[68rem]/bar:sr-only" : "@max-3xl/bar:sr-only"}>
              {label}
            </span>
            {"count" in tab && tab.count > 0 ? (
              <span
                className={cn(
                  "font-mono text-2xs font-normal text-muted-foreground tabular-nums",
                  hybrid ? "@max-7xl/bar:hidden" : "@max-5xl/bar:hidden",
                )}
              >
                {tab.count}
              </span>
            ) : null}
            {messes ? (
              <span className="font-mono text-2xs font-semibold text-status-critical tabular-nums">
                {messes}
              </span>
            ) : null}
          </Toggle>
        );
      })}
    </ToggleGroup>
  );
}

export function TrashBin({ graph }: { graph: AstraGraphViewProps }) {
  const [open, setOpen] = useState(false);
  const trashed = graph.data.trashedNodes ?? [];
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            aria-label={`Trash (${trashed.length})`}
            data-graph-trash={trashed.length ? "has-items" : "empty"}
          />
        }
      >
        <Trash2Icon />
        <span className="@max-5xl/bar:sr-only in-data-[factory-ui=hybrid]:@max-7xl/bar:sr-only">
          Trash
        </span>
        {trashed.length > 0 ? <span className="text-xs tabular-nums">{trashed.length}</span> : null}
      </PopoverTrigger>
      <PopoverPopup width="md" align="end" aria-label="Trash">
        <h2 className="mb-2 text-sm font-semibold">Trash</h2>
        {trashed.length === 0 ? (
          <p className="text-sm text-muted-foreground">The recycle bin is empty.</p>
        ) : (
          <ul className="max-h-[48dvh] space-y-1 overflow-y-auto">
            {trashed.map((task) => (
              <li key={task.id} className="flex items-start gap-2 rounded-md px-1 py-2">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-sm wrap-anywhere">{landmark(task)}</p>
                  {task.description ? (
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                      {task.description}
                    </p>
                  ) : null}
                </div>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={graph.readOnly || graph.commands.busy}
                  onClick={() =>
                    void graph.commands
                      .submit({
                        ...graphSubject(graph.data.environmentId, task),
                        action: "restore",
                      })
                      .then((result) => {
                        if (result) setOpen(false);
                      })
                  }
                >
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        )}
      </PopoverPopup>
    </Popover>
  );
}

type FilterProps = Pick<HeaderProps, "flow" | "filter" | "change">;

const pill =
  "inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-2.5 text-xs whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:border-(--incident-line) aria-pressed:bg-(--incident-well) aria-pressed:font-medium aria-pressed:text-foreground";
/** A menu's trigger carrying a choice wears the pressed pill's look without claiming to be a toggle. */
const chosen =
  "border-(--incident-line) bg-(--incident-well) font-medium text-foreground hover:bg-(--incident-well) hover:text-foreground";
const count = "font-normal tabular-nums";

function Rule({ className }: { className?: string }) {
  return <span aria-hidden className={cn("mx-1.5 h-4 w-px shrink-0 bg-border", className)} />;
}

/**
 * The scope bar: who moves next, which lane, which cluster, and what is due. It is one
 * 40px line under the header, and Personal work, which has none of these axes, has no bar.
 */
export function FilterBar({ flow, filter, change }: FilterProps) {
  if (filter.domainScope !== "factory") return null;
  return (
    <div
      data-graph-scope=""
      className="@container/filters flex min-h-10 shrink-0 flex-col justify-center border-b border-border/80"
    >
      {/* Too narrow for one line, the bar breaks once, between the people axes and the clusters. */}
      <div className="flex items-center gap-1 pr-(--workspace-gutter-end) pl-(--workspace-gutter-start) @max-[60rem]/filters:flex-wrap @max-[60rem]/filters:gap-y-1 @max-[60rem]/filters:py-1.5">
        <div className="flex shrink-0 items-center gap-1">
          <OwnerLens flow={flow} filter={filter} change={change} />
          <LaneFilter flow={flow} filter={filter} change={change} />
        </div>
        <Rule className="@max-[60rem]/filters:hidden" />
        <div className="flex min-w-0 flex-1 items-center gap-1 @max-[60rem]/filters:basis-full">
          <ClusterBar flow={flow} filter={filter} change={change} />
          <div className="ml-2 flex shrink-0 items-center gap-1">
            <Deadlines flow={flow} filter={filter} change={change} />
            {isNarrowed(filter) && (
              <Button
                size="compact"
                variant="ghost-muted"
                data-graph-clear=""
                aria-label="Clear filters"
                onClick={() => change(unnarrowed(filter))}
              >
                <FunnelXIcon />
                <span className="@max-[90rem]/filters:sr-only">Clear</span>
              </Button>
            )}
            <Filters filter={filter} change={change} compact />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Overdue and due-soon work. Each chip shows only while it has tasks or is the filter in force. */
function Deadlines({ flow, filter, change }: FilterProps) {
  const kinds = (["overdue", "due_soon"] as const).filter(
    (kind) => flow.deadlineCounts[kind] || filter.deadline === kind,
  );
  if (!kinds.length) return null;
  return (
    <div role="group" aria-label="Deadlines" className="flex shrink-0 items-center gap-1">
      {kinds.map((kind) => {
        const active = filter.deadline === kind;
        const label = kind === "overdue" ? "Overdue" : "Due 24h";
        const Icon = active ? XIcon : kind === "overdue" ? ClockAlertIcon : ClockIcon;
        return (
          <button
            key={kind}
            type="button"
            className={cn(
              pill,
              "border-current/20 bg-current/5 font-medium tabular-nums",
              kind === "overdue" ? "text-destructive-foreground" : "text-warning-foreground",
            )}
            data-deadline={kind}
            aria-label={`${label} ${flow.deadlineCounts[kind]}`}
            aria-pressed={active}
            onClick={() => change({ ...filter, deadline: active ? null : kind })}
          >
            <Icon aria-hidden size={14} />
            <span className="@max-5xl/bar:hidden @max-[90rem]/filters:hidden">{label}</span>
            <strong>{flow.deadlineCounts[kind]}</strong>
          </button>
        );
      })}
    </div>
  );
}

const owners = [
  ["escalated", "Needs you", HandIcon],
  ["human", "Yours", UserRoundIcon],
  ["auto", "Autonomous", BotIcon],
] as const satisfies readonly (readonly [Ownership, string, typeof BotIcon])[];

/** Who moves next, across the whole Factory. */
function OwnerLens({ flow, filter, change }: FilterProps) {
  const owner = filter.owner ?? null;
  return (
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
        const tasks = flow.owners[kind];
        const raised = kind === "escalated";
        return (
          <button
            type="button"
            key={kind}
            className={cn(
              pill,
              raised &&
                tasks > 0 &&
                "text-status-attention hover:text-status-attention aria-pressed:border-status-attention/40 aria-pressed:text-status-attention",
            )}
            aria-pressed={active}
            data-graph-owner={kind}
            onClick={() => change({ ...filter, owner: active ? null : kind })}
          >
            <Icon aria-hidden size={14} />
            <span className="@max-xl/filters:sr-only">{name}</span>
            <span className={count}>{tasks}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Lanes follow the owners, quieter, once any task has one. A second click on a lane lets it go. */
function LaneFilter({ flow, filter, change }: FilterProps) {
  const lane = filter.lane ?? null;
  // A chosen lane stays on the bar after its last task leaves, so it can still be cleared.
  const lanes = laneOrder.filter((name) => flow.lanes.has(name) || name === lane);
  if (!lanes.length) return null;
  return (
    <>
      <Rule />
      <div
        role="group"
        aria-label="Lane"
        data-graph-lanes=""
        className="flex items-center gap-0.5 @max-7xl/filters:hidden"
      >
        <span
          aria-hidden
          className="mr-1 text-2xs text-muted-foreground @max-[90rem]/filters:hidden"
        >
          Lane
        </span>
        {lanes.map((name) => {
          const active = lane === name;
          return (
            <button
              type="button"
              key={name}
              className={cn(pill, "h-6 px-2 text-2xs")}
              aria-pressed={active}
              data-graph-lane={name}
              onClick={() => change({ ...filter, lane: active ? null : name })}
            >
              {laneName[name]}
              <span className={count}>{flow.lanes.get(name) ?? 0}</span>
            </button>
          );
        })}
      </div>
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              data-graph-lane-menu=""
              aria-label={lane ? `Lane: ${laneName[lane]}` : "Lane"}
              className={cn(
                pill,
                "hidden border-border @max-7xl/filters:inline-flex",
                lane && chosen,
              )}
            />
          }
        >
          {lane ? laneName[lane] : "Lane"}
          <ChevronDownIcon aria-hidden className="size-3" />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuRadioGroup
            value={lane ?? ""}
            onValueChange={(next) =>
              change({ ...filter, lane: lanes.find((name) => name === next) ?? null })
            }
          >
            <MenuRadioItem value="" closeOnClick>
              All lanes
            </MenuRadioItem>
            {lanes.map((name) => (
              <MenuRadioItem key={name} value={name} closeOnClick>
                <span className="flex items-center gap-4">
                  <span className="flex-1">{laneName[name]}</span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {flow.lanes.get(name) ?? 0}
                  </span>
                </span>
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </>
  );
}

type Cluster = Flow["clusters"][number];

/** Every cluster, found by name. The bar's chips are the head of this same list. */
function ClusterChoices({
  clusters,
  total,
  selected,
  pick,
}: {
  clusters: readonly Cluster[];
  total: number;
  selected: string;
  pick: (name: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const needle = query.trim();
  const found = rankFactoryClusters(clusters, needle);
  const tally = "shrink-0 text-xs text-muted-foreground tabular-nums";
  return (
    <>
      <MenuSearchInput
        autoFocus
        render={<MenuPrimitive.Input />}
        value={query}
        onChange={(event) => setQuery(event.currentTarget.value)}
        placeholder="Find a cluster"
        aria-label="Find a cluster"
      />
      <MenuPrimitive.List>
        <MenuRadioGroup value={selected} onValueChange={(next: string) => pick(next || null)}>
          {!needle && (
            <MenuRadioItem value="" closeOnClick>
              <span className="flex min-w-0 items-center gap-2">
                <LayersIcon aria-hidden className="size-3.5" />
                <span className="min-w-0 flex-1">All clusters</span>
                <span className={tally}>{total}</span>
              </span>
            </MenuRadioItem>
          )}
          {found.map(({ item: { name, count: tasks }, ranges }) => (
            <MenuRadioItem
              key={name.toLowerCase()}
              value={name}
              closeOnClick
              data-graph-cluster-choice={name}
            >
              <span className="flex min-w-0 items-center gap-2">
                <ClusterDot name={name} className="size-2" />
                <bdi
                  className={cn(
                    "min-w-0 flex-1 wrap-anywhere",
                    ranges.length > 0 && "text-foreground/75",
                  )}
                >
                  <HighlightedSearchText text={name} ranges={ranges} />
                </bdi>
                <span className={tally}>{tasks}</span>
              </span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {found.length === 0 && <MenuItem disabled>No clusters found</MenuItem>}
      </MenuPrimitive.List>
    </>
  );
}

/**
 * As many whole cluster chips as the bar has room for, and a menu holding all of them.
 * The chips wrap inside a strip one row tall, so the browser decides which fit and a
 * chip is never cut in half. Measuring counts the first row, and the rest leave the layout.
 */
function ClusterBar({ flow, filter, change }: FilterProps) {
  const selected = filter.cluster?.trim().toLowerCase();
  const clusters =
    filter.cluster && !flow.clusters.some(({ name }) => name.toLowerCase() === selected)
      ? [{ name: filter.cluster, count: 0 }, ...flow.clusters]
      : flow.clusters;
  const group = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(Number.POSITIVE_INFINITY);
  const measure = useStableCallback(() => {
    const row = strip.current;
    if (!row) return;
    // The chips this hid last time take part again for as long as it takes to read the layout.
    const chips = [row, ...row.children] as HTMLElement[];
    for (const chip of chips) chip.style.display = "flex";
    const box = row.getBoundingClientRect();
    let whole = 0;
    for (const chip of row.children) {
      const { top, right } = chip.getBoundingClientRect();
      if (top - box.top >= 1 || right > box.right + 0.5) break;
      whole++;
    }
    for (const chip of chips) chip.style.display = "";
    setFit(whole);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- which chips fit is the browser's layout, known only after it. New data changes a chip's width, and a new count adds or drops the menu beside them.
  useLayoutEffect(measure, [measure, flow, fit]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the room for chips changes with the pane, outside React
  useLayoutEffect(
    () => (group.current ? observeResize(group.current, measure) : undefined),
    [measure],
  );
  const hidden = Math.max(0, clusters.length - fit);
  const active = clusters.findIndex(({ name }) => name.toLowerCase() === selected);
  // A chosen cluster that did not fit shows on the menu's trigger, so the choice is never out of sight.
  const tucked = active >= fit ? clusters[active] : undefined;
  const pick = (cluster: string | null) => change({ ...filter, cluster });
  return (
    <div
      ref={group}
      role="group"
      aria-label="Factory cluster"
      data-graph-clusters=""
      className="flex min-w-0 flex-1 items-center gap-1"
    >
      <button type="button" className={pill} aria-pressed={!selected} onClick={() => pick(null)}>
        <LayersIcon aria-hidden size={14} />
        All clusters
      </button>
      <div
        ref={strip}
        className={cn(
          "flex h-7 min-w-0 flex-wrap gap-x-1 gap-y-2 overflow-hidden",
          fit === 0 && "hidden",
        )}
      >
        {clusters.map(({ name, count: tasks }, i) => {
          const on = name.toLowerCase() === selected;
          return (
            <button
              type="button"
              key={name.toLowerCase()}
              className={cn(pill, i >= fit && "hidden")}
              aria-pressed={on}
              data-graph-cluster={name}
              onClick={() => pick(on ? null : name)}
            >
              <ClusterDot name={name} className="size-2" />
              <bdi className="max-w-44 truncate">{name}</bdi>
              <span className={count}>{tasks}</span>
            </button>
          );
        })}
      </div>
      {hidden > 0 && (
        // The list filters itself, so the menu's own matching stays out of it.
        <MenuPrimitive.FilterProvider filter={null}>
          <Menu>
            <MenuTrigger
              render={
                <button
                  type="button"
                  data-graph-cluster-more=""
                  aria-label={
                    tucked
                      ? `Cluster: ${tucked.name}. ${hidden} more clusters`
                      : `${hidden} more clusters`
                  }
                  className={cn(pill, "border-border", tucked && chosen)}
                />
              }
            >
              {tucked ? (
                <>
                  <ClusterDot name={tucked.name} className="size-2" />
                  <bdi className="max-w-32 truncate">{tucked.name}</bdi>
                </>
              ) : (
                <span className="tabular-nums">{hidden} more</span>
              )}
              <ChevronDownIcon aria-hidden className="size-3" />
            </MenuTrigger>
            <MenuPopup align="end" className="w-80">
              <ClusterChoices
                clusters={clusters}
                total={flow.counts.factory}
                selected={active < 0 ? "" : clusters[active]!.name}
                pick={pick}
              />
            </MenuPopup>
          </Menu>
        </MenuPrimitive.FilterProvider>
      )}
    </div>
  );
}

function Filters({
  filter,
  change,
  compact = false,
}: Pick<HeaderProps, "filter" | "change"> & {
  /** The scope bar's icon button. The header's own spells the word out. */
  compact?: boolean;
}) {
  const factory = filter.domainScope === "factory";
  const active = filter.coreOnly || !filter.includeParked || filter.allOwners;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            size={compact ? "icon-sm" : "sm"}
            variant={active ? "outline" : "ghost"}
            aria-label="Filter tasks"
            data-graph-filters={active ? "on" : "off"}
          />
        }
      >
        <SlidersHorizontalIcon />
        {compact ? (
          active && (
            <span
              aria-hidden
              className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-info-foreground ring-2 ring-background"
            />
          )
        ) : (
          <>
            <span className="max-w-32 truncate @max-4xl/bar:sr-only">
              {active ? "Filtered" : "Filters"}
            </span>
            <ChevronDownIcon className="size-3 @max-4xl/bar:hidden" />
          </>
        )}
      </PopoverTrigger>
      <PopoverPopup align={compact ? "end" : "start"} width="sm" aria-label="Filter tasks">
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

/**
 * The command bar. In the Factory it carries the lineup and the Factory's health and sits
 * flush on the scope bar, so the two read as one surface. Personal work has no scope bar,
 * so its filters stay here and the bar keeps its own rule.
 */
export function GraphHeader({
  variant,
  graph,
  flow,
  filter,
  change,
  create,
  view,
  show,
  addToLineup,
  onSearchMove,
  onSearchOpen,
}: HeaderProps) {
  const { onClose, onOpenManager, readOnly, commands } = graph;
  const factory = filter.domainScope === "factory";
  const lineupChip =
    variant === "astra" ? view === "board" : view !== (variant === "opus" ? "overview" : "lineup");
  const actions = (
    <>
      {!factory && (
        <>
          <Filters filter={filter} change={change} />
          <Deadlines flow={flow} filter={filter} change={change} />
        </>
      )}
      <span className="min-w-1 grow self-stretch [-webkit-app-region:drag]" />
      {commands.busy && (
        <span role="status" className="text-xs whitespace-nowrap text-muted-foreground">
          Saving…
        </span>
      )}
      {readOnly && (
        <span className="text-xs whitespace-nowrap text-muted-foreground">Read only</span>
      )}
      {factory && (
        <>
          {/* The page that already holds the lineup or the counts does not repeat them here. */}
          {lineupChip ? <LineupTray graph={graph} flow={flow} add={addToLineup} /> : null}
          <FactoryStrip
            compact={variant === "hybrid" || (variant === "opus" && view === "overview")}
            stats={flow.factory}
            index={graph.index}
            onPick={graph.onPick}
            onEscalated={() => change({ ...filter, owner: "escalated" })}
          />
        </>
      )}
      <DesignSwitch variant={variant} />
      <Intake graph={graph} flow={flow} />
      {graph.data.trashedNodes?.length ? <TrashBin graph={graph} /> : null}
      <Button
        size="icon-sm"
        variant="ghost"
        data-graph-manager=""
        aria-label="Manager"
        title="Manager"
        onClick={onOpenManager}
      >
        <MessagesSquareIcon />
      </Button>
      {!readOnly && (
        <Button size="sm" aria-label="New task" onClick={create} disabled={commands.busy}>
          <PlusIcon />
          {/* The Hybrid bar also holds six pages, so its actions give up their words first. */}
          <span className="@max-4xl/bar:sr-only in-data-[factory-ui=hybrid]:@max-7xl/bar:sr-only">
            New task
          </span>
        </Button>
      )}
    </>
  );
  return (
    <WorkspacePageHeader
      electron={isElectron}
      className={cn("@container/bar gap-1.5", !factory && "border-b border-border/80")}
      data-graph-toolbar=""
    >
      <h1 className="sr-only">Factory</h1>
      <div className="flex min-w-0 flex-1 items-center gap-1.5 [-webkit-app-region:no-drag] @max-md/bar:[&_input]:text-ellipsis @max-md/bar:[&_kbd]:hidden">
        {variant === "astra" ? (
          <AstraDomainSwitch flow={flow} filter={filter} change={change} />
        ) : (
          <FactoryNav
            variant={variant}
            graph={graph}
            flow={flow}
            filter={filter}
            change={change}
            view={view}
            show={show}
          />
        )}
        <GraphSearch
          value={filter.query ?? ""}
          onChange={(query) => change({ ...filter, query })}
          loading={graph.searchState?.loading}
          onMove={onSearchMove}
          onOpen={onSearchOpen}
        />
        <div className="contents @max-3xl/bar:hidden">{actions}</div>
        <div className="ml-auto hidden @max-3xl/bar:block">
          <Popover>
            <PopoverTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label="More Factory actions" />}
            >
              <EllipsisIcon />
            </PopoverTrigger>
            <PopoverPopup align="end" width="sm" aria-label="Factory actions">
              <div className="flex flex-col items-start gap-2">{actions}</div>
            </PopoverPopup>
          </Popover>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
        <Button size="icon-sm" variant="ghost-muted" aria-label="Close Factory" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
    </WorkspacePageHeader>
  );
}
