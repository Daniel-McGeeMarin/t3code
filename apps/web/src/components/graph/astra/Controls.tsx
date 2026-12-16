// oxlint-disable t3code/no-untranslated-copy -- Astra graph skin uses English copy.
import { focusTime, rosterHasOpenSlot } from "@t3tools/client-runtime/state/focus";
import { landmark, taskBand, teammate, type Task } from "@t3tools/client-runtime/state/task-graph";
import {
  ChevronDownIcon,
  ClockAlertIcon,
  ClockIcon,
  EllipsisIcon,
  FactoryIcon,
  InboxIcon,
  LayersIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  ListPlusIcon,
  PlusIcon,
  SlidersHorizontalIcon,
  UserRoundIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { isElectron } from "../../../env";
import { randomUUID } from "../../../lib/utils";
import { RosterStepper } from "../../sidebar/RosterStepper";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Checkbox } from "../../ui/checkbox";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Toggle, ToggleGroup } from "../../ui/toggle-group";
import { WorkspacePageHeader } from "../../WorkspacePageHeader";
import { ClusterDot } from "../GraphCanvas";
import { GraphSearch, openTaskChat } from "../GraphControls";
import type { GraphSkinProps } from "../graphSkin";
import { lineupState, type AstraFilter, type Flow } from "./flow";
import s from "./timeline.module.css";

interface HeaderProps {
  graph: GraphSkinProps;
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
    <div className="@container/filters shrink-0 border-b border-border/80 px-3 py-1.5 sm:px-5">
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

function ClusterBar({ flow, filter, change }: FilterProps) {
  const selected = filter.cluster?.trim().toLowerCase();
  const clusters = flow.clusters;
  const visible =
    filter.cluster && !clusters.some(({ name }) => name.toLowerCase() === selected)
      ? [{ name: filter.cluster, count: 0 }, ...clusters]
      : clusters;
  const pill =
    "inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-transparent px-2.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:border-info/25 aria-pressed:bg-info/10 aria-pressed:font-medium aria-pressed:text-info-foreground";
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

function EmptySlot({
  number,
  available,
  add,
  busy,
}: {
  number: number;
  available: readonly Task[];
  add: (task: Task) => void;
  busy: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const choices = open
    ? available.filter((task) => (landmark(task) + " " + task.title).toLowerCase().includes(needle))
    : [];
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        setQuery("");
      }}
    >
      <PopoverTrigger
        render={
          <Button
            variant="ghost-muted"
            size="xs"
            disabled={busy}
            aria-label={`Fill slot ${number}`}
          />
        }
      >
        <PlusIcon />
        <span className="@max-2xl/tray:sr-only">Fill slot {number}</span>
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" aria-label="Add to lineup">
        <Input
          size="sm"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          aria-label="Find a task"
          placeholder="Find a task"
        />
        <div className="mt-2 max-h-[40dvh] overflow-y-auto text-xs">
          {choices.length === 0 && (
            <p className="py-2 text-muted-foreground">No eligible tasks found.</p>
          )}
          {choices.map((task) => (
            <button
              type="button"
              key={task.id}
              data-lineup-action="add"
              disabled={busy}
              className="flex w-full items-baseline gap-2 rounded-md p-2 text-left hover:bg-accent"
              onClick={() => {
                add(task);
                setQuery("");
                setOpen(false);
              }}
            >
              <span className="text-muted-foreground">{task.effectivePriority.toUpperCase()}</span>
              <bdi className="min-w-0 flex-1 wrap-anywhere">{landmark(task)}</bdi>
              {taskBand(task) === "parked" && (
                <span className="text-info-foreground">Unpark &amp; add</span>
              )}
            </button>
          ))}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

export function Lineup({
  graph,
  flow,
  add,
}: Pick<HeaderProps, "graph" | "flow"> & { add: (task: Task) => void }) {
  const { lineup, readOnly, index, onPick, onOpenChat } = graph;
  const { roster, members } = lineup;
  const slots = roster.size - members.length;
  const available =
    !readOnly && rosterHasOpenSlot(roster)
      ? flow.candidates.filter((task) => lineupState(task, roster) === "add")
      : [];
  return (
    <section
      data-lineup-tray=""
      aria-label="Factory lineup"
      className="@container/tray flex shrink-0 items-center gap-3 border-b border-border/80 bg-card/40 px-3 py-2 text-xs sm:px-5"
    >
      <div className="flex shrink-0 items-center gap-1.5">
        <h2 data-graph-lineup="" className="font-medium">
          <span className="@max-sm/tray:sr-only">Lineup </span>
          <span className="text-muted-foreground tabular-nums">
            {roster.filled}/{roster.size}
          </span>
        </h2>
        {!readOnly && (
          <RosterStepper size={roster.size} onResize={(delta) => lineup.resize(delta, roster)} />
        )}
      </div>
      <ol className="flex min-w-0 flex-1 gap-1 overflow-x-auto @2xl/tray:gap-2 [scrollbar-width:none]">
        {members.map(({ key, row }, i) => {
          const task = key.startsWith("node:") ? index.tasks.get(key.slice(5)) : undefined;
          const kind = task && flow.deadlines.get(task.id);
          const due =
            task?.deadlineAt && kind && kind !== "upcoming"
              ? `${kind === "overdue" ? "Overdue" : "Due soon"} · ${focusTime(task.deadlineAt, true)}`
              : null;
          const thread = row?.kind === "thread" ? row.thread : null;
          const title = task
            ? landmark(task)
            : row?.kind === "task"
              ? row.landmark || row.title
              : (thread?.title ?? "Outside this graph");
          return (
            <li
              key={key}
              data-lineup-slot="filled"
              className="flex h-8 min-w-36 flex-1 @max-2xl/tray:min-w-12 items-center rounded-lg border border-border bg-card/80 pr-1"
            >
              <button
                type="button"
                className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left hover:bg-accent disabled:cursor-default @max-2xl/tray:px-1"
                disabled={!task && !thread}
                aria-label={`Slot ${i + 1}: ${title}`}
                aria-description={due ?? undefined}
                onClick={() => {
                  if (task) onPick(task.id);
                  else if (thread)
                    onOpenChat({ environmentId: thread.environmentId, threadId: thread.id });
                }}
              >
                <span className="relative font-mono text-2xs text-info-foreground">
                  {String(i + 1).padStart(2, "0")}
                  {due && <span aria-hidden className={s.deadlineDot} data-deadline={kind} />}
                </span>
                <bdi className="truncate @max-2xl/tray:sr-only">{title}</bdi>
              </button>
              {task?.threadId && !teammate(task, index) && (
                <div className="mr-1 @max-2xl/tray:hidden">
                  <Button
                    size="icon-micro"
                    variant="ghost-muted"
                    data-task-chat=""
                    disabled={graph.commands.busy}
                    aria-label={`Open chat for ${title}`}
                    onClick={() => void openTaskChat(task, graph.commands, onOpenChat)}
                  >
                    <MessageSquareIcon />
                  </Button>
                </div>
              )}
              {!readOnly && (
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={`Remove ${title} from the lineup`}
                  data-lineup-action="remove"
                  onClick={() => lineup.remove(key)}
                >
                  <XIcon />
                </Button>
              )}
            </li>
          );
        })}
        {Array.from({ length: slots }, (_, i) => (
          <li
            key={i}
            data-lineup-slot="empty"
            className="flex h-8 min-w-32 flex-1 @max-2xl/tray:min-w-10 items-center justify-center rounded-lg border border-dashed border-foreground/20"
          >
            {readOnly ? (
              <span className="text-muted-foreground">Empty slot</span>
            ) : (
              <EmptySlot
                number={members.length + i + 1}
                available={available}
                add={add}
                busy={graph.commands.busy}
              />
            )}
          </li>
        ))}
      </ol>
      {!readOnly && roster.emptySlots > 0 && (
        <Button size="xs" variant="outline" onClick={lineup.fill} data-lineup-action="fill">
          <span className="@max-sm/tray:sr-only">Auto-fill</span>
          <ListPlusIcon className="@sm/tray:hidden" />
        </Button>
      )}
    </section>
  );
}
