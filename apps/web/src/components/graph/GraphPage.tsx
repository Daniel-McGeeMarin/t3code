import { useAtomValue } from "@effect/atom-react";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import {
  preferredGraphEnvironment,
  rosterHasOpenSlot,
  taskRosterKey,
} from "@t3tools/client-runtime/state/focus";
import { useFactoryLineup } from "../../hooks/useFactoryRoster";
import { useClientSettings } from "../../hooks/useSettings";
import { isFocusRequestError } from "@t3tools/client-runtime/state/factory";
import {
  domainCounts,
  factoryClusters,
  graphIndex,
  initialGraphFilter,
  nestedSubtasks,
  revealFilter,
  taskBand,
  taskDomainLabel,
  visibleTask,
  type GraphFilter,
  type Task,
} from "@t3tools/client-runtime/state/task-graph";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  taskDomain,
  type EnvironmentId,
  type FactoryGraphResponse,
  type ScopedThreadRef,
  type TaskDomain,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import {
  CheckIcon,
  InboxIcon,
  LoaderCircleIcon,
  PlusIcon,
  WorkflowIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { readComposerDraftPrompt, useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { cn, randomUUID } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import {
  useConnectedEnvironmentIds,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { focusEnvironment } from "../../state/focus";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { ClusterDot, GraphCanvas, type CardLineup } from "./GraphCanvas";
import { LineupTray } from "./LineupTray";
import {
  Choice,
  GraphSearch,
  TaskDialog,
  type Creation,
  type GraphCommands,
} from "./GraphControls";
import { toggleTaskGraph } from "./navigation";
import { TaskInspector } from "./TaskInspector";

function Intake({
  data,
  commands,
  onPick,
}: {
  data: FactoryGraphResponse;
  commands: GraphCommands;
  onPick: (id: string) => void;
}) {
  const gt = useGT();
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
      <PopoverTrigger render={<Button size="sm" variant="ghost-muted" />}>
        <InboxIcon />
        {gt`Intake (${{ count: data.intakeCount }})`}
      </PopoverTrigger>
      <PopoverPopup align="end" width="md" aria-label={gt`Intake`}>
        <div className="space-y-3">
          <div>
            <h2 className="text-sm font-medium">
              <T>Intake</T>
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {data.intakeCount
                ? gt`Plan Triage sorts incoming tasks and handoffs into the graph.`
                : gt`No tasks or handoffs waiting for triage.`}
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
              <T>Plan Triage started</T>
            </p>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            disabled={!data.intakeCount || commands.busy || commands.readOnly}
            onClick={() => void triage()}
          >
            <WorkflowIcon />
            <T>Run Plan Triage</T>
          </Button>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function useGraphCommands(environmentId: EnvironmentId, readOnly: boolean): GraphCommands {
  const gt = useGT();
  const action = useAtomCommand(focusEnvironment.graphAction, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const submit: GraphCommands["submit"] = async (input) => {
    if (inFlight.current || readOnly || input.environmentId !== environmentId) return null;
    inFlight.current = true;
    setBusy(true);
    const result = await action({ environmentId, input });
    inFlight.current = false;
    setBusy(false);
    if (result._tag === "Success") return result.value;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Couldn’t confirm the task update`,
        description: isFocusRequestError(failure)
          ? failure.message
          : gt`Check the latest graph before trying again.`,
      });
    }
    return null;
  };
  return { environmentId, busy, readOnly, submit };
}

export function GraphPage() {
  const search = useSearch({ from: "/_chat/graph" });
  const primary = usePrimaryEnvironmentId();
  const servers = useAtomValue(focusEnvironment.servers);
  const { environments } = useEnvironments();
  const options = servers.map((s) => ({
    value: s.environmentId,
    label: environments.find((e) => e.environmentId === s.environmentId)?.label ?? s.environmentId,
  }));
  const settings = useClientSettings((s) => ({
    loadBalancingEnabled: s.loadBalancingEnabled,
    loadBalancingWeights: s.loadBalancingWeights,
  }));
  const environmentId = search.env
    ? (servers.find((s) => s.environmentId === search.env)?.environmentId ?? null)
    : preferredGraphEnvironment(servers, primary, settings);
  return (
    <SidebarInset
      {...workspaceAreaProps("graph", 1)}
      className="isolate h-dvh min-h-0 overflow-hidden"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 -z-10 bg-cover bg-center bg-no-repeat [background-image:var(--theme-background-image,none)]"
      />
      <div className="surface-glass flex min-h-0 flex-1 flex-col">
        <GraphSession
          key={environmentId}
          environmentId={environmentId}
          options={options}
          selected={search.node ?? null}
        />
      </div>
    </SidebarInset>
  );
}

function GraphSession({
  environmentId,
  options,
  selected,
}: {
  environmentId: EnvironmentId | null;
  options: readonly { value: EnvironmentId; label: string }[];
  selected: string | null;
}) {
  const gt = useGT();
  const router = useRouter();
  const navigate = useNavigate();
  const select = (env: EnvironmentId, node?: string) =>
    void navigate({
      to: "/graph",
      search: { env, node },
      replace: true,
      state: (prev) => ({ ...prev }),
    });
  const result = useEnvironmentQuery(
    environmentId ? focusEnvironment.graph({ environmentId }) : null,
  );
  const data = result.data;
  const operate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const connected = useConnectedEnvironmentIds();
  const leave = () => void toggleTaskGraph(router);
  const machines =
    options.length > 1 || (!environmentId && options.length) ? (
      <div className="max-w-48 min-w-0">
        <Choice
          label={gt`Graph environment`}
          value={environmentId}
          placeholder={gt`Choose a server`}
          options={options}
          onChange={(env) => select(env)}
        />
      </div>
    ) : null;
  const heading = (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <WorkflowIcon aria-hidden className="size-4 shrink-0 text-muted-foreground max-sm:hidden" />
      <h1 className="truncate text-sm font-medium">
        <T>Graph</T>
      </h1>
    </div>
  );
  const close = (
    <Button variant="ghost-muted" size="icon-sm" aria-label={gt`Close graph`} onClick={leave}>
      <XIcon />
    </Button>
  );
  if (!environmentId || !data)
    return (
      <>
        <WorkspacePageHeader electron={isElectron} className="border-b border-border/70">
          {heading}
          {machines}
          {close}
        </WorkspacePageHeader>
        <div
          className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center text-sm text-muted-foreground"
          role="status"
        >
          {result.error ? (
            <>
              <p>{result.error}</p>
              <Button size="sm" variant="outline" onClick={result.refresh}>
                <T>Retry</T>
              </Button>
            </>
          ) : environmentId ? (
            <>
              <LoaderCircleIcon className="size-5 motion-safe:animate-spin" />
              <T>Loading tasks…</T>
            </>
          ) : (
            <T>Connect to a server with Check-In to view the graph.</T>
          )}
        </div>
      </>
    );
  return (
    <LoadedGraph
      data={data}
      readOnly={
        !operate || !connected.includes(environmentId) || data.sources.checkin.status !== "fresh"
      }
      selected={selected}
      onPick={(node) => select(environmentId, node)}
      heading={heading}
      machines={machines}
      close={close}
    />
  );
}

function LoadedGraph({
  data,
  selected,
  readOnly,
  onPick,
  heading,
  machines,
  close,
}: {
  data: FactoryGraphResponse;
  selected: string | null;
  readOnly: boolean;
  onPick: (node?: string) => void;
  heading: React.ReactNode;
  machines: React.ReactNode;
  close: React.ReactNode;
}) {
  const gt = useGT();
  const router = useRouter();
  const m = useMessages();
  const { environmentId } = data;
  const commands = useGraphCommands(environmentId, readOnly);
  const lineup = useFactoryLineup();
  const [filter, setFilter] = useState<GraphFilter>(initialGraphFilter);
  const [creation, setCreation] = useState<Creation | null>(null);
  // An empty lineup slot is waiting for a card. Cards that can take it say "Lock in".
  const [picking, setPicking] = useState(false);
  const index = graphIndex(data);
  const nesting = nestedSubtasks(index, filter);
  const node = selected ? index.tasks.get(selected) : undefined;
  // Selecting a task from the other world, such as a linked Factory prerequisite, switches tabs.
  const reveal = (task: Task, current: GraphFilter) => {
    const next = revealFilter(task, index, current);
    if (next !== current) setFilter(next);
  };
  // A link from Chats or a thread selects a task without going through `pick`.
  const [revealed, setRevealed] = useState<string | null>(null);
  if (revealed !== selected) {
    setRevealed(selected);
    if (node) reveal(node, filter);
  }
  const pick = (id: string) => {
    const task = index.tasks.get(id);
    if (task) reveal(task, filter);
    onPick(id);
  };
  const openChat = (ref: ScopedThreadRef, draft?: string) => {
    if (draft && !readComposerDraftPrompt(ref))
      useComposerDraftStore.getState().setPrompt(ref, draft);
    if (router.state.location.pathname !== "/graph") return;
    void router.navigate({ to: "/$environmentId/$threadId", params: ref });
  };
  const changeFilter = (next: GraphFilter) => {
    setFilter(next);
    if (node && !visibleTask(node, index, next)) onPick();
  };
  const lineupOpen = rosterHasOpenSlot(lineup.roster);
  const lineupOf = (task: Task): CardLineup | null => {
    const band = taskBand(task);
    if (
      taskDomain(task) !== "factory" ||
      band === "completed" ||
      band === "parked" ||
      task.kind === "errand" ||
      task.kind === "incident"
    )
      return null;
    const key = taskRosterKey(task.id);
    const state = lineup.roster.keys.has(key)
      ? "in"
      : lineup.roster.offKeys.has(key)
        ? "off"
        : null;
    if (!state) return null;
    return {
      state,
      open: lineupOpen,
      picking: picking && lineupOpen,
      full: gt`Lineup full (${{ filled: lineup.roster.filled }}/${{ size: lineup.roster.size }})`,
      ...(readOnly
        ? {}
        : {
            toggle: () => {
              if (state === "in") lineup.remove(key);
              else {
                lineup.add(key);
                setPicking(false);
              }
            },
          }),
    };
  };
  const domains = ["factory", "personal"] as const satisfies readonly TaskDomain[];
  const counts = domainCounts(index, filter);
  const clusters = filter.domainScope === "factory" ? factoryClusters(index, filter) : [];
  const clusterPill =
    "rounded-full px-2.5 py-0.5 text-2xs text-muted-foreground outline-none transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-foreground/8 aria-pressed:font-medium aria-pressed:text-foreground motion-reduce:transition-none";
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="gap-1.5 border-b border-border/70">
        {heading}
        <div className="flex min-w-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {machines}
          <Intake data={data} commands={commands} onPick={pick} />
          {!commands.readOnly ? (
            <Button
              size="sm"
              disabled={commands.busy}
              onClick={() => setCreation({ kind: "create", domain: filter.domainScope })}
            >
              <PlusIcon />
              <T>New task</T>
            </Button>
          ) : null}
          {close}
        </div>
      </WorkspacePageHeader>
      <div className="@container/graph relative flex min-h-0 flex-1">
        <div className={cn("flex min-w-0 flex-1 flex-col", node && "invisible @3xl/graph:visible")}>
          <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2 sm:px-5">
            <div className="flex flex-wrap items-center gap-1.5">
              <ToggleGroup
                className="mr-1"
                size="sm"
                value={[filter.domainScope]}
                aria-label={gt`Graph view`}
                onValueChange={(v) => {
                  const domainScope = domains.find((d) => d === v[0]);
                  if (domainScope && domainScope !== filter.domainScope)
                    changeFilter({ ...filter, domainScope, cluster: null });
                }}
              >
                {domains.map((domain) => (
                  <Toggle key={domain} value={domain} data-graph-domain={domain}>
                    {taskDomainLabel(domain, m)}
                    <span
                      aria-hidden
                      className="text-2xs font-normal text-muted-foreground tabular-nums"
                    >
                      {counts[domain]}
                    </span>
                    <span className="sr-only">{gt`${{ count: counts[domain] }} open`}</span>
                  </Toggle>
                ))}
              </ToggleGroup>
              <GraphSearch
                value={filter.query ?? ""}
                onChange={(query) => changeFilter({ ...filter, query })}
              />
              <ToggleGroup
                value={[filter.coreOnly ? "core" : "all"]}
                aria-label={gt`Task filter`}
                onValueChange={(v) => {
                  if (v[0]) changeFilter({ ...filter, coreOnly: v[0] === "core" });
                }}
              >
                <Toggle value="all">
                  <T>All</T>
                </Toggle>
                <Toggle value="core">
                  <T>Core & goals</T>
                </Toggle>
              </ToggleGroup>
              <Toggle
                variant="pill"
                size="xs"
                pressed={filter.allOwners}
                onPressedChange={(allOwners) => changeFilter({ ...filter, allOwners })}
              >
                {filter.allOwners ? <CheckIcon /> : null}
                <T>All owners</T>
              </Toggle>
              <Toggle
                variant="pill"
                size="xs"
                pressed={filter.includeParked}
                onPressedChange={(includeParked) => changeFilter({ ...filter, includeParked })}
              >
                {filter.includeParked ? <CheckIcon /> : null}
                <T>Include parked</T>
              </Toggle>
            </div>
            {/* The status gives up width before it wraps, so a long one never resizes the canvas. */}
            <div className="flex min-w-0 flex-1 basis-32 items-center justify-end gap-2 text-xs text-muted-foreground tabular-nums">
              {commands.busy ? (
                <LoaderCircleIcon
                  aria-label={gt`Saving…`}
                  className="size-3 shrink-0 motion-safe:animate-spin"
                />
              ) : null}
              {readOnly ? (
                <span className="truncate">
                  <T>Read only</T>
                </span>
              ) : null}
            </div>
          </div>
          {clusters.length ? (
            <div
              role="group"
              aria-label={gt`Factory cluster`}
              className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border/60 px-3 py-1.5 [scrollbar-width:none] sm:px-5"
            >
              <button
                type="button"
                aria-pressed={!filter.cluster}
                className={clusterPill}
                onClick={() => changeFilter({ ...filter, cluster: null })}
              >
                <T>All clusters</T>
              </button>
              {clusters.map(({ name, count }) => {
                const active = filter.cluster?.trim().toLowerCase() === name.toLowerCase();
                return (
                  <button
                    key={name.toLowerCase()}
                    type="button"
                    aria-pressed={active}
                    className={cn(clusterPill, "inline-flex shrink-0 items-center gap-1.5")}
                    onClick={() => changeFilter({ ...filter, cluster: active ? null : name })}
                  >
                    <ClusterDot name={name} />
                    <bdi className="max-w-40 truncate">{name}</bdi>
                    <span className="font-normal text-muted-foreground tabular-nums">{count}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          {filter.domainScope === "factory" ? (
            <LineupTray
              lineup={lineup}
              index={index}
              nesting={nesting}
              readOnly={readOnly}
              picking={picking && lineupOpen}
              onPicking={setPicking}
              onPick={pick}
            />
          ) : null}
          <GraphCanvas
            data={data}
            index={index}
            nesting={nesting}
            lineupOf={lineupOf}
            filter={filter}
            selected={selected}
            commands={commands}
            onPick={pick}
            onOpen={openChat}
            counts={counts}
            onReset={() => setFilter({ ...initialGraphFilter, domainScope: filter.domainScope })}
            onShowDomain={(domainScope) => changeFilter({ ...filter, domainScope, cluster: null })}
          />
        </div>
        {node ? (
          <TaskInspector
            key={node.id}
            node={node}
            commands={commands}
            index={index}
            nesting={nesting}
            lineup={lineup}
            onPick={pick}
            onClose={() => onPick()}
            onCreate={setCreation}
            onOpen={openChat}
          />
        ) : null}
        {selected && !node ? (
          <div
            className="surface-glass absolute right-3 bottom-4 flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs"
            role="status"
          >
            <T>Task unavailable in this graph.</T>
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={gt`Dismiss`}
              onClick={() => onPick()}
            >
              <XIcon />
            </Button>
          </div>
        ) : null}
      </div>
      {creation ? (
        <TaskDialog
          creation={creation}
          index={index}
          commands={commands}
          onClose={() => setCreation(null)}
          onCreated={(id, domainScope) => {
            setCreation(null);
            // Stay in the world of the new task.
            setFilter({ ...initialGraphFilter, domainScope });
            onPick(id);
          }}
        />
      ) : null}
    </>
  );
}
